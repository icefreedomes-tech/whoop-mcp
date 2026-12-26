import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Where the server keeps its private files. In a container this is the volume. */
export const DATA_DIRECTORY = join(homedir(), ".whoop-mcp");

/** The name of a file error, which holds no part of the content. */
export function reasonOf(error: unknown): string {
  if (error instanceof Error && "code" in error) return String(error.code);
  return error instanceof Error ? error.name : "unknown";
}

const BUSY = new Set(["EBUSY", "EPERM", "EACCES"]);
const TRY_AGAIN_MS = [50, 100, 200, 400, 800];

/**
 * Replace or remove a file, again if need be: Windows refuses for a moment while
 * another program, such as a virus scanner, reads it.
 */
export async function onceFree<T>(change: () => Promise<T>): Promise<T> {
  for (const wait of TRY_AGAIN_MS) {
    try {
      return await change();
    } catch (error: unknown) {
      if (!BUSY.has(reasonOf(error))) throw error;
    }
    await sleep(wait);
  }
  return change();
}

/** Make a rename survive a power cut, where the system allows it (Windows does not). */
async function flushDirectory(directory: string): Promise<void> {
  try {
    const handle = await open(directory, "r");
    await handle.sync().finally(() => handle.close());
  } catch {
    // The file itself is already complete on the disk.
  }
}

/**
 * Replace a file only its owner may read (0600, in a 0700 directory) in one
 * step: whoever opens it, at any moment, finds the old content or the new.
 */
export async function writePrivateFile(target: string, content: string): Promise<void> {
  const directory = dirname(target);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, {
      encoding: "utf-8",
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    await onceFree(() => rename(temporary, target));
  } finally {
    await unlink(temporary).catch(() => {});
  }
  await flushDirectory(directory);
}

/**
 * Replace a file in the directory of the server itself, which nobody else may
 * enter. One that was there before, such as a mounted volume, has rights of its
 * own. The files stay private where these cannot be changed.
 */
export async function writeServerFile(target: string, content: string): Promise<void> {
  const directory = dirname(target);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700).catch(() => {});
  await writePrivateFile(target, content);
}
