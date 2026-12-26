/**
 * Lets one process at a time renew the WHOOP tokens.
 *
 * Every client on a computer starts a server of its own, and all of them share
 * one token file. WHOOP takes a refresh token once: of two processes that send
 * the same one, the second is refused and would ask for a new sign-in. Where no
 * lock can be had there is therefore no renewal.
 */

import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, stat, unlink, type FileHandle } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { blockedByFiles, WhoopTokenError } from "../api/errors.js";
import { onceFree, reasonOf, writePrivateFile } from "./private-file.js";

/**
 * How long to wait for the token endpoint. Longer than for data: when WHOOP has
 * done the refresh and its answer is given up on, the authorization is lost.
 */
export const TOKEN_TIMEOUT_MS = 60_000;

/** A lock is held for one request and one write, so no work lasts longer than this. */
const LONGEST_WORK_MS = TOKEN_TIMEOUT_MS + 15_000;

/**
 * How long to wait for a process that runs when its lock is older than that.
 * It may be at work, on a computer that slept meanwhile. More likely it is not:
 * its id belongs to another program now, and the reason should be told before
 * the client stops waiting for this server.
 */
const LAST_CHANCE_MS = 5_000;

const LOOK_AGAIN_MS = 100;

/** How often to try where no file can be made. Windows refuses for a moment after a removal. */
const MOST_FAILURES = 10;

/** The locks this process holds, as they stand in their files. */
const held = new Set<string>();

/** False when another holds it already. */
async function create(path: string, lock: string): Promise<boolean> {
  // Before the first sign-in on a computer there is no directory yet
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  let file: FileHandle;
  try {
    file = await open(path, "wx", 0o600);
  } catch (error: unknown) {
    if (reasonOf(error) === "EEXIST") return false;
    throw error;
  }
  try {
    await file.writeFile(lock).finally(() => file.close());
    return true;
  } catch (error: unknown) {
    // On a full disk the empty file stays, and everybody would wait for nobody
    await unlink(path).catch(() => {});
    throw error;
  }
}

/** Empty when there is none. One that cannot be read may be anybody's, so that is an error. */
async function readLock(path: string): Promise<string> {
  try {
    return await onceFree(() => readFile(path, "utf-8"));
  } catch (error: unknown) {
    if (reasonOf(error) === "ENOENT") return "";
    throw error;
  }
}

async function ageOf(path: string): Promise<number> {
  return stat(path).then(
    ({ mtimeMs }) => Date.now() - mtimeMs,
    () => 0
  );
}

/** Whether its process still runs. That of another computer or container cannot be asked. */
function holderOf(lock: string): "running" | "gone" | "unknown" {
  let holder: { pid?: unknown; host?: unknown };
  try {
    holder = Object(JSON.parse(lock)) as typeof holder;
  } catch {
    return "unknown";
  }
  const { pid, host } = holder;
  if (host !== hostname() || typeof pid !== "number" || pid <= 0) return "unknown";
  if (pid === process.pid) return held.has(lock) ? "running" : "gone";
  try {
    process.kill(pid, 0);
    return "running";
  } catch (error: unknown) {
    return reasonOf(error) === "ESRCH" ? "gone" : "running";
  }
}

/**
 * A left lock is replaced only under a second one, its guard. A process that was
 * held up after it had judged a lock would otherwise replace that of the next
 * one, which is at work by then. A guard that is left itself has its own guard.
 */
const guardOf = (path: string): string => `${path}.takeover`;

/** Whether somebody may be replacing the lock that stood here. A later one sees the present lock. */
async function isGuarded(path: string): Promise<boolean> {
  return stat(guardOf(path)).then(
    () => true,
    (error: unknown) => reasonOf(error) !== "ENOENT"
  );
}

/** Replaces the lock that was judged as left, and no other. */
async function takeOver(path: string, lock: string, left: string): Promise<boolean> {
  return withLock(guardOf(path), async () => {
    if ((await readLock(path)) !== left) return false;
    await writePrivateFile(path, lock);
    return true;
  });
}

/**
 * Whether a lock that was just made stays. Another process may be replacing the
 * one that stood here before, and not know that it has gone. It is waited for.
 */
async function isKept(path: string, lock: string): Promise<boolean> {
  if (await isGuarded(path)) await withLock(guardOf(path), async () => {});
  return (await readLock(path)) === lock;
}

/** The lock that stands in the way, and since when it was seen here. */
interface Sighting {
  lock?: string;
  since: number;
}

/**
 * Takes a lock over that nobody holds any more. Age alone tells that only where
 * the holder cannot be asked; a process that runs keeps its lock.
 */
async function takeOverIfLeft(path: string, lock: string, seen: Sighting): Promise<boolean> {
  const current = await readLock(path);
  if (current === lock) return isKept(path, lock);
  // The wait counts for one lock: after a long one the next has only begun
  if (current !== seen.lock) Object.assign(seen, { lock: current, since: performance.now() });
  const waited = performance.now() - seen.since;
  const isOld = (await ageOf(path)) > LONGEST_WORK_MS;
  const holder = holderOf(current);
  if (holder === "running") {
    if (waited <= (isOld ? LAST_CHANCE_MS : LONGEST_WORK_MS)) return false;
    const { pid } = JSON.parse(current) as { pid: number };
    throw blockedByFiles(
      `Process ${pid} holds ${basename(path)} in the data directory for longer than any renewal takes. ` +
        "End it if it is a WHOOP server; if it is another program, delete that file."
    );
  }
  const left = holder === "gone" || isOld || waited > LONGEST_WORK_MS;
  return left && takeOver(path, lock, current);
}

/** @throws WhoopTokenError of the kind `blocked` when the lock cannot be had */
async function acquire(path: string, lock: string): Promise<void> {
  const seen: Sighting = { since: 0 };
  for (let failures = 0; ; ) {
    try {
      const isMine = (await create(path, lock))
        ? await isKept(path, lock)
        : await takeOverIfLeft(path, lock, seen);
      if (isMine) return;
    } catch (error: unknown) {
      if (error instanceof WhoopTokenError) throw error;
      if (++failures >= MOST_FAILURES)
        throw blockedByFiles(
          `No ${basename(path)} can be made in the data directory (${reasonOf(error)}).`
        );
    }
    await sleep(LOOK_AGAIN_MS);
  }
}

/** A lock that stays would keep everybody else out for as long as this process runs. */
async function release(path: string, lock: string): Promise<void> {
  await onceFree(async () => {
    if ((await readFile(path, "utf-8")) === lock) await unlink(path);
  }).catch(() => {});
}

/**
 * Do the work while no other process does the same under this path.
 *
 * @throws WhoopTokenError of the kind `blocked`, before any work, when the lock cannot be had
 */
export async function withLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  const lock = JSON.stringify({ id: randomUUID(), pid: process.pid, host: hostname() });
  held.add(lock);
  let isMine = false;
  try {
    await acquire(path, lock);
    isMine = true;
    return await work();
  } finally {
    // During a takeover the file may become the lock of another between a look and its removal
    if (isMine || !(await isGuarded(path))) await release(path, lock);
    held.delete(lock);
  }
}
