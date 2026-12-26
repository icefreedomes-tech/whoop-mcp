/**
 * File-based OAuth token storage.
 *
 * Stores tokens at ~/.whoop-mcp/tokens.json with secure file permissions.
 * Pure I/O module — no dependencies on API client or OAuth flow.
 */

import { createHash } from "node:crypto";
import { readFile, rm, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DATA_DIRECTORY, reasonOf, writeServerFile } from "./private-file.js";
import { withLock } from "./token-lock.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Stored OAuth token set with absolute expiry time */
export interface OAuthTokens {
  access_token: string;
  /** Empty when WHOOP gave no new one; the old one is spent by then. */
  refresh_token: string;
  /** Unix epoch milliseconds — computed at save time: Date.now() + expires_in * 1000 */
  expires_at: number;
  /** Typically "Bearer" */
  token_type: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Token filename */
const TOKEN_FILENAME = "tokens.json";

/** Beside it while a process renews or replaces the tokens */
const LOCK_FILENAME = "tokens.lock";

/** Beside it from the sending of a refresh token until its outcome is known: a digest of that token */
const SENT_FILENAME = "tokens.sent";

/** Buffer in milliseconds before actual expiry to consider token expired */
const EXPIRY_BUFFER_MS = 60_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Replace the home directory prefix with ~ for safe logging (avoids disclosing usernames). */
function redactHomePath(filePath: string): string {
  const home = homedir();
  if (filePath.startsWith(home)) {
    return "~" + filePath.slice(home.length);
  }
  return filePath;
}

// ---------------------------------------------------------------------------
// Pure functions
// ---------------------------------------------------------------------------

/**
 * Check whether the given tokens are expired (or within the 60s safety buffer).
 *
 * Returns `true` if `expires_at <= Date.now() + EXPIRY_BUFFER_MS`.
 */
export function isTokenExpired(tokens: OAuthTokens): boolean {
  return !Number.isFinite(tokens.expires_at) || tokens.expires_at <= Date.now() + EXPIRY_BUFFER_MS;
}

// ---------------------------------------------------------------------------
// File I/O helpers
// ---------------------------------------------------------------------------

/** Resolve the full path to the tokens file */
export function tokenFilePath(tokenDir?: string): string {
  return join(tokenDir ?? DATA_DIRECTORY, TOKEN_FILENAME);
}

/**
 * Save tokens to disk.
 *
 * Creates the token directory (0700), writes a private temporary file (0600),
 * then atomically replaces the token file without changing the storage format.
 */
export async function saveTokens(tokens: OAuthTokens, tokenDir?: string): Promise<void> {
  await writeServerFile(tokenFilePath(tokenDir), JSON.stringify(tokens, null, 2));
}

/**
 * Validate that parsed JSON has the required OAuthTokens shape.
 * Prevents confusing runtime errors from corrupted/tampered tokens.json.
 */
function isValidTokenShape(data: unknown): data is OAuthTokens {
  if (typeof data !== "object" || data === null) return false;

  const record = data as Record<string, unknown>;
  return (
    typeof record.access_token === "string" &&
    record.access_token.length > 0 &&
    typeof record.refresh_token === "string" &&
    typeof record.expires_at === "number" &&
    Number.isFinite(record.expires_at)
  );
}

/**
 * Load tokens from disk.
 *
 * Returns the parsed `OAuthTokens` if the file exists and contains valid JSON
 * with the correct shape. Returns `null` if the file is missing, contains
 * malformed JSON, or has an invalid shape. Logs the reason to stderr for
 * diagnostics.
 */
export async function loadTokens(tokenDir?: string): Promise<OAuthTokens | null> {
  const filePath = tokenFilePath(tokenDir);
  const safePath = redactHomePath(filePath);
  try {
    const raw = await readFile(filePath, { encoding: "utf-8" });
    const parsed: unknown = JSON.parse(raw);
    if (!isValidTokenShape(parsed)) {
      console.error(`Token file ${safePath} exists but has invalid shape — ignoring.`);
      return null;
    }
    return parsed;
  } catch (error: unknown) {
    // Differentiate "file not found" (expected on first run) from real errors
    if (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      console.error(`No token file found at ${safePath}.`);
    } else {
      console.error(`Failed to read token file at ${safePath}: ${reasonOf(error)}`);
    }
    return null;
  }
}

/** The token file as it stands; null when it holds no tokens. */
async function readStored(filePath: string): Promise<OAuthTokens | null> {
  const raw = await readFile(filePath, "utf-8").catch((error: unknown) => {
    if (reasonOf(error) === "ENOENT") return "null";
    throw error;
  });
  try {
    const parsed: unknown = JSON.parse(raw);
    return isValidTokenShape(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The files of one WHOOP sign-in, which every process on this computer shares. */
export interface TokenFiles {
  /** The stored tokens, or null; says on stderr why there are none. */
  load(): Promise<OAuthTokens | null>;
  /** The same for one that holds the lock. Fails when it cannot be told what is stored. */
  stored(): Promise<OAuthTokens | null>;
  save(tokens: OAuthTokens): Promise<void>;
  /** Do the work while no other process renews or replaces the tokens; see `token-lock.ts`. */
  lock<T>(work: () => Promise<T>): Promise<T>;
  /** Note on the disk that this refresh token is about to be sent. */
  markSent(refreshToken: string): Promise<void>;
  /** Whether it was sent, by whatever process, and no answer has told what became of it. */
  wasSent(refreshToken: string): Promise<boolean>;
  clearSent(): Promise<void>;
}

export function openTokenFiles(tokenDir: string = DATA_DIRECTORY): TokenFiles {
  const sentPath = join(tokenDir, SENT_FILENAME);
  const digest = (text: string): string => createHash("sha256").update(text).digest("hex");
  return {
    load: () => loadTokens(tokenDir),
    stored: () => readStored(tokenFilePath(tokenDir)),
    save: (tokens) => saveTokens(tokens, tokenDir),
    lock: (work) => withLock(join(tokenDir, LOCK_FILENAME), work),
    markSent: (refreshToken) => writeServerFile(sentPath, digest(refreshToken)),
    wasSent: async (refreshToken) => {
      const sent = await readFile(sentPath, "utf-8").catch((error: unknown) => {
        if (reasonOf(error) === "ENOENT") return "";
        throw error;
      });
      return sent === digest(refreshToken);
    },
    // `recursive` only makes it try again where Windows refuses for a moment
    clearSent: () => rm(sentPath, { force: true, recursive: true, maxRetries: 5 }),
  };
}

/**
 * Delete the token file from disk.
 *
 * No-op if the file does not exist.
 */
export async function deleteTokens(tokenDir?: string): Promise<void> {
  try {
    await unlink(tokenFilePath(tokenDir));
  } catch (error: unknown) {
    // Ignore "file not found" — it's the expected no-op case
    if (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return;
    }
    throw error;
  }
}
