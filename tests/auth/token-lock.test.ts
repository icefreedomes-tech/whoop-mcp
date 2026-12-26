import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withLock } from "../../src/auth/token-lock.js";

describe("withLock", () => {
  let directory: string;
  let path: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "whoop-lock-"));
    path = join(directory, "tokens.lock");
  });
  afterEach(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));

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

  async function abandon(): Promise<void> {
    await writeFile(path, "of a process that died");
    const past = new Date(Date.now() - 120_000);
    await utimes(path, past, past);
  }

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

  it("takes over a lock that is older than any refresh, one at a time", async () => {
    await abandon();
    const { work, most } = counted();
    await Promise.all([1, 2, 3].map(() => withLock(path, work)));
    expect(most()).toBe(1);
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

  it("leaves a lock alone that another process took over meanwhile", async () => {
    await withLock(path, () => writeFile(path, "of another process"));
    expect(await readFile(path, "utf-8")).toBe("of another process");
  });

  // Where no file can be made no tokens can be stored either, and the keeper says so.
  it("goes on without a lock where none can be made", async () => {
    await writeFile(join(directory, "file"), "");
    const nowhere = join(directory, "file", "tokens.lock");
    await expect(withLock(nowhere, async () => "done")).resolves.toBe("done");
  });
});
