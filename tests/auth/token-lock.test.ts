import {
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withLock } from "../../src/auth/token-lock.js";

vi.mock("node:fs/promises", async (original) => {
  const files = await original<typeof import("node:fs/promises")>();
  return {
    ...files,
    open: vi.fn(files.open),
    readFile: vi.fn(files.readFile),
    rename: vi.fn(files.rename),
    unlink: vi.fn(files.unlink),
  };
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
    const files = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(readFile).mockImplementation(files.readFile);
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

  /** Holds the first replacement of the lock up, after everything has been read and judged. */
  async function holdReplacement(): Promise<{ reached: Promise<void>; go: () => void }> {
    const files = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    let go = (): void => {};
    let arrive = (): void => {};
    const reached = new Promise<void>((resolve) => (arrive = resolve));
    const gate = new Promise<void>((resolve) => (go = resolve));
    vi.mocked(rename).mockImplementationOnce(async (...args) => {
      arrive();
      await gate;
      return files.rename(...args);
    });
    return { reached, go };
  }

  /** Work of one of several, and who was in it at the same time. */
  function watched(): { work: () => Promise<void>; together: () => number; ran: () => number } {
    let now = 0;
    let most = 0;
    let ran = 0;
    return {
      work: async () => {
        most = Math.max(most, ++now);
        ran++;
        await sleep(2_000);
        now--;
      },
      together: () => most,
      ran: () => ran,
    };
  }

  // A judges the lock as left and is held up before it replaces it. B comes, judges
  // the same and has all the time to replace it and to begin its work. Then A goes on.
  it("lets one in although a takeover is held up at its last step", async () => {
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    await writeFile(path, JSON.stringify({ id: "x", pid, host: hostname() }));
    const { reached, go } = await holdReplacement();
    const { work, together, ran } = watched();

    const a = withLock(path, work);
    await reached;
    const b = withLock(path, work);
    await sleep(1_600);
    go();
    await Promise.all([a, b]);

    expect(together()).toBe(1);
    expect(ran()).toBe(2);
    expect(await readdir(directory)).toEqual([]);
  }, 20_000);

  // The holder of an old lock on another computer was not gone after all: it lets
  // go in that very moment, and somebody else finds the place free.
  it("lets one in although the old lock goes away during a takeover", async () => {
    await writeFile(path, JSON.stringify({ id: "x", pid: 1, host: "another container" }));
    await makeOld();
    const { reached, go } = await holdReplacement();
    const { work, together, ran } = watched();

    const a = withLock(path, work);
    await reached;
    await rm(path);
    const b = withLock(path, work);
    await sleep(300);
    go();
    await Promise.all([a, b]);

    expect(together()).toBe(1);
    expect(ran()).toBe(2);
    expect(await readdir(directory)).toEqual([]);
  }, 20_000);

  /** Lets the next reads of the lock fail, by default for as long as a busy file is tried again. */
  async function failReads(code = "EBUSY", times = 6): Promise<void> {
    const files = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    let left = times;
    vi.mocked(readFile).mockImplementation(((file: string, ...rest: []) =>
      file === path && left-- > 0
        ? Promise.reject(Object.assign(new Error("no"), { code }))
        : files.readFile(file, ...rest)) as typeof readFile);
  }

  it("does not wait for its own lock after this could not be read", async () => {
    await failReads();
    await expect(withLock(path, async () => "done")).resolves.toBe("done");
    expect(await readdir(directory)).toEqual([]);
  }, 10_000);

  // An empty lock is all that a crash between its creation and its content leaves.
  it("does not take a lock for the one it has judged when it cannot read it", async () => {
    const files = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    await writeFile(path, "");
    await makeOld();
    let go = (): void => {};
    let arrive = (): void => {};
    const reached = new Promise<void>((resolve) => (arrive = resolve));
    const gate = new Promise<void>((resolve) => (go = resolve));
    const isGuard = (file: unknown): boolean => file === `${path}.takeover`;
    let isHeldUp = false;
    vi.mocked(open).mockImplementation(async (...args) => {
      if (isGuard(args[0]) && !isHeldUp) {
        isHeldUp = true;
        arrive();
        await gate;
      }
      return files.open(...args);
    });
    try {
      const { work, together, ran } = watched();
      const a = withLock(path, work);
      await reached;
      const b = withLock(path, work);
      await vi.waitFor(() => expect(ran()).toBe(1), 5_000);
      await failReads();
      go();
      await Promise.all([a, b]);
      expect(together()).toBe(1);
      expect(ran()).toBe(2);
    } finally {
      vi.mocked(open).mockImplementation(files.open);
    }
  }, 20_000);

  it("does no work beside a lock that cannot be read, and says why", async () => {
    await writeFile(path, "of somebody");
    await failReads("EIO", Infinity);
    const work = vi.fn(async () => {});
    await expect(withLock(path, work)).rejects.toMatchObject({
      ...NOBODY,
      message: expect.stringContaining("(EIO)"),
    });
    expect(work).not.toHaveBeenCalled();
  });

  it("leaves no lock of its own behind when it gives up", async () => {
    await failReads("EIO", 10);
    await expect(withLock(path, async () => {})).rejects.toMatchObject(NOBODY);
    expect(await readdir(directory)).toEqual([]);
  });

  // C finds the place free, waits in vain for the takeover of A and gives up. The
  // file may have become the lock of A by then, and must not be removed.
  it("does not remove the lock of a takeover that it gave up waiting for", async () => {
    const files = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    await writeFile(path, JSON.stringify({ id: "x", pid, host: hostname() }));
    const { reached, go } = await holdReplacement();
    const { forward } = clock();
    const { work, together, ran } = watched();

    const a = withLock(path, work);
    await reached;
    await rm(path);
    vi.mocked(unlink).mockImplementation(async (file) => {
      if (file === path && ran() === 0) {
        go();
        await vi.waitFor(() => expect(ran()).toBe(1), 5_000);
      }
      return files.unlink(file);
    });
    try {
      const c = expect(withLock(path, work)).rejects.toMatchObject({
        ...NOBODY,
        message: expect.stringContaining(`Process ${process.pid} holds tokens.lock.takeover`),
      });
      await sleep(300);
      forward(76_000);
      await c;
      go();
      await vi.waitFor(() => expect(ran()).toBe(1), 5_000);
      await Promise.all([a, withLock(path, work)]);
      expect(together()).toBe(1);
      expect(ran()).toBe(2);
      expect(await readdir(directory)).toEqual([]);
    } finally {
      vi.mocked(unlink).mockImplementation(files.unlink);
    }
  }, 20_000);

  // It ended while it took a left lock over, so that two files stay behind.
  it("goes on after a process that ended during a takeover", async () => {
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    for (const [file, id] of [
      [path, "x"],
      [`${path}.takeover`, "y"],
    ] as const) {
      await writeFile(file, JSON.stringify({ id, pid, host: hostname() }));
    }
    const { work, most } = counted();
    await Promise.all([1, 2, 3].map(() => withLock(path, work)));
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
