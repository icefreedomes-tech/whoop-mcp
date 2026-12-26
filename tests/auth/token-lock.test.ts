import { mkdtemp, open, readFile, readdir, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withLock } from "../../src/auth/token-lock.js";

vi.mock("node:fs/promises", async (original) => {
  const files = await original<typeof import("node:fs/promises")>();
  return { ...files, open: vi.fn(files.open), unlink: vi.fn(files.unlink) };
});

describe("withLock", () => {
  let directory: string;
  let path: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "whoop-lock-"));
    path = join(directory, "tokens.lock");
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });

  /** Work that notes how many ran at the same time at most. */
  function counted(): { work: () => Promise<void>; most: () => number } {
    let now = 0;
    let most = 0;
    return {
      work: async () => {
        most = Math.max(most, ++now);
        await sleep(20);
        now--;
      },
      most: () => most,
    };
  }

  async function makeOld(): Promise<void> {
    const past = new Date(Date.now() - 120_000);
    await utimes(path, past, past);
  }

  /** The clock by which a wait is counted, to be put forward. */
  function clock(): { forward: (ms: number) => void } {
    const now = performance.now.bind(performance);
    let ahead = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now() + ahead);
    return { forward: (ms) => (ahead += ms) };
  }

  const NOBODY = { name: "WhoopTokenError", kind: "blocked" };

  it("lets one in at a time and leaves no file", async () => {
    const { work, most } = counted();
    await Promise.all([1, 2, 3, 4].map(() => withLock(path, work)));
    expect(most()).toBe(1);
    expect(await readdir(directory)).toEqual([]);
  });

  it("answers with the result, and lets the next in after a failure", async () => {
    await expect(withLock(path, () => Promise.reject(new Error("lost")))).rejects.toThrow("lost");
    await expect(withLock(path, async () => "next")).resolves.toBe("next");
  });

  it("takes over an old lock of a holder that cannot be asked, one at a time", async () => {
    await writeFile(path, JSON.stringify({ id: "x", pid: 1, host: "another container" }));
    await makeOld();
    const { work, most } = counted();
    await Promise.all([1, 2, 3].map(() => withLock(path, work)));
    expect(most()).toBe(1);
    expect(await readdir(directory)).toEqual([]);
  });

  it("takes over at once from a process that has ended, however new its lock is", async () => {
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    await writeFile(path, JSON.stringify({ id: "x", pid, host: hostname() }));
    const { work, most } = counted();
    const started = performance.now();
    await Promise.all([1, 2, 3].map(() => withLock(path, work)));
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(most()).toBe(1);
    expect(await readdir(directory)).toEqual([]);
  });

  // A container starts again with the process ids and the name it had.
  it("takes over from an earlier process that had its own id", async () => {
    await writeFile(path, JSON.stringify({ id: "x", pid: process.pid, host: hostname() }));
    await expect(withLock(path, async () => "done")).resolves.toBe("done");
  });

  it("never takes a lock from work that still runs, however old it is", async () => {
    let finish = (): void => {};
    const first = withLock(path, () => new Promise<void>((resolve) => (finish = resolve)));
    await vi.waitFor(() => readFile(path));
    await makeOld();
    let done = false;
    const second = withLock(path, async () => {
      done = true;
    });
    await sleep(1_500);
    expect(done).toBe(false);
    finish();
    await Promise.all([first, second]);
    expect(done).toBe(true);
  });

  it("gives up on a process that runs and never lets go, without the work", async () => {
    const { pid } = process;
    const parent = JSON.stringify({ id: "x", pid: process.ppid, host: hostname() });
    expect(process.ppid).not.toBe(pid);
    await writeFile(path, parent);
    const { forward } = clock();
    const work = vi.fn(async () => {});
    const waiting = expect(withLock(path, work)).rejects.toMatchObject({
      ...NOBODY,
      message: expect.stringContaining(`Process ${process.ppid} holds tokens.lock`),
    });
    await sleep(300);
    forward(76_000);
    await waiting;
    expect(work).not.toHaveBeenCalled();
    expect(await readFile(path, "utf-8")).toBe(parent);
  });

  // Such as a left one whose process id now belongs to another program: a client
  // waits a minute at most for the server to start, and would never see the reason.
  it("says soon that an old lock is in the way", async () => {
    await writeFile(path, JSON.stringify({ id: "x", pid: process.ppid, host: hostname() }));
    await makeOld();
    const { forward } = clock();
    const work = vi.fn(async () => {});
    const waiting = expect(withLock(path, work)).rejects.toMatchObject(NOBODY);
    await sleep(300);
    forward(6_000);
    await waiting;
    expect(work).not.toHaveBeenCalled();
  });

  // Windows refuses while a virus scanner reads the file, and nobody else may take it.
  it("lets go of its lock although the file is busy for a moment", async () => {
    const busy = Object.assign(new Error("busy"), { code: "EBUSY" });
    vi.mocked(unlink).mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    await expect(withLock(path, async () => "done")).resolves.toBe("done");
    expect(await readdir(directory)).toEqual([]);
  });

  it("waits for a lock that is held", async () => {
    await writeFile(path, "of a process at work");
    let done = false;
    const waiting = withLock(path, async () => {
      done = true;
    });
    await sleep(300);
    expect(done).toBe(false);
    await rm(path);
    await waiting;
    expect(done).toBe(true);
  });

  it("counts its wait anew for each holder", async () => {
    const { forward } = clock();
    await writeFile(path, "of the first");
    let done = false;
    const waiting = withLock(path, async () => {
      done = true;
    });
    await sleep(300);
    forward(74_000);
    await writeFile(path, "of the second, who has just begun");
    await sleep(300);
    forward(3_000);
    await sleep(1_500);
    expect(done).toBe(false);
    forward(83_000);
    await waiting;
    expect(done).toBe(true);
  });

  it("ends soon on a full disk, without the work and without an empty lock", async () => {
    const { open: openFile } =
      await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(open).mockImplementation(async (...args) => {
      const file = await openFile(...args);
      file.writeFile = () => Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" }));
      return file;
    });
    const work = vi.fn(async () => {});
    try {
      await expect(withLock(path, work)).rejects.toMatchObject({
        ...NOBODY,
        message: expect.stringContaining("(ENOSPC)"),
      });
      expect(work).not.toHaveBeenCalled();
      expect(await readdir(directory)).toEqual([]);
    } finally {
      vi.mocked(open).mockImplementation(openFile);
    }
  });

  it("leaves a lock alone that another process took over meanwhile", async () => {
    await withLock(path, () => writeFile(path, "of another process"));
    expect(await readFile(path, "utf-8")).toBe("of another process");
  });

  it("makes the directory for the first sign-in on a computer", async () => {
    const first = join(directory, "new", "tokens.lock");
    await expect(withLock(first, async () => "done")).resolves.toBe("done");
  });

  // Two that go on without a lock would both send the refresh token.
  it("does no work where no lock can be made", async () => {
    await writeFile(join(directory, "file"), "");
    const nowhere = join(directory, "file", "tokens.lock");
    const work = vi.fn(async () => {});
    const both = [1, 2].map(() => expect(withLock(nowhere, work)).rejects.toMatchObject(NOBODY));
    await Promise.all(both);
    expect(work).not.toHaveBeenCalled();
  });
});
