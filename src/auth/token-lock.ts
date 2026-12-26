/**
 * Lets one process at a time renew the WHOOP tokens.
 *
 * Every client on a computer starts a server of its own, and all of them share
 * one token file. WHOOP takes a refresh token once: of two processes that send
 * the same one, the second is refused and would ask for a new sign-in.
 */

import { randomUUID } from "node:crypto";
import { open, readFile, stat, unlink } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { reasonOf, writePrivateFile } from "./private-file.js";

/**
 * How long to wait for the token endpoint. Longer than for data: when WHOOP has
 * done the refresh and its answer is given up on, the authorization is lost.
 */
export const TOKEN_TIMEOUT_MS = 60_000;

/** A lock is held for one request and one write; an older one is of a process that died. */
const ABANDONED_MS = TOKEN_TIMEOUT_MS + 15_000;

const LOOK_AGAIN_MS = 100;

/** Two may take an abandoned lock over at once. After this time it is clear whose it is. */
const TAKEOVER_MS = 1_000;

/** How often to try where no file can be made. Windows refuses for a moment after a removal. */
const MOST_FAILURES = 10;

type Attempt = "taken" | "held" | "failed";

async function create(path: string, id: string): Promise<Attempt> {
  try {
    const file = await open(path, "wx", 0o600);
    try {
      await file.writeFile(id);
    } finally {
      await file.close();
    }
    return "taken";
  } catch (error: unknown) {
    return reasonOf(error) === "EEXIST" ? "held" : "failed";
  }
}

async function isHeldBy(path: string, id: string): Promise<boolean> {
  return (await readFile(path, "utf-8").catch(() => "")) === id;
}

async function ageOf(path: string): Promise<number> {
  return stat(path).then(
    ({ mtimeMs }) => Date.now() - mtimeMs,
    () => 0
  );
}

async function takeOver(path: string, id: string): Promise<Attempt> {
  try {
    await writePrivateFile(path, id);
  } catch {
    return "failed";
  }
  await sleep(TAKEOVER_MS);
  return (await isHeldBy(path, id)) ? "taken" : "held";
}

/** Waits for the lock. Where none can be had the work goes on all the same, as before. */
async function acquire(path: string, id: string): Promise<void> {
  const since = performance.now();
  for (let failures = 0; failures < MOST_FAILURES; ) {
    let attempt = await create(path, id);
    const waited = performance.now() - since;
    if (attempt === "held" && Math.max(waited, await ageOf(path)) > ABANDONED_MS) {
      attempt = await takeOver(path, id);
    }
    if (attempt === "taken") return;
    if (attempt === "failed") failures++;
    await sleep(LOOK_AGAIN_MS);
  }
}

/** Do the work while no other process does the same under this path. */
export async function withLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  const id = randomUUID();
  await acquire(path, id);
  try {
    return await work();
  } finally {
    if (await isHeldBy(path, id)) await unlink(path).catch(() => {});
  }
}
