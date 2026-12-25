/**
 * Holds the WHOOP tokens between a refresh and the disk.
 *
 * WHOOP cancels a refresh token the moment it is used. If the new one cannot be
 * stored, the file still holds the dead one, so the new tokens stay in memory,
 * the server goes on with them, and the write is repeated, never the refresh.
 */

import type { Logger } from "../logging/logger.js";
import type { OAuthTokens } from "./token-store.js";

/** How long to wait before each new attempt to write; the last one repeats. */
const WRITE_AGAIN_MS = [1_000, 5_000, 30_000, 60_000];

export interface TokenKeeper {
  /** The newest tokens: those still waiting to be stored, or the stored ones. */
  load(): Promise<OAuthTokens | null>;
  /** Take new tokens over. Resolves after the first attempt to store them. */
  keep(tokens: OAuthTokens): Promise<void>;
  /** Store what is still waiting, at once. */
  flush(): Promise<void>;
}

export interface TokenStorage {
  load: () => Promise<OAuthTokens | null>;
  save: (tokens: OAuthTokens) => Promise<void>;
  logger?: Pick<Logger, "info" | "error">;
}

/** The name of a file error, which holds no part of the content. */
function reasonOf(error: unknown): string {
  if (error instanceof Error && "code" in error) return String(error.code);
  return error instanceof Error ? error.name : "unknown";
}

export function createTokenKeeper({ load, save, logger }: TokenStorage): TokenKeeper {
  let waiting: OAuthTokens | undefined;
  let failures = 0;
  let again: NodeJS.Timeout | undefined;
  let writing: Promise<void> = Promise.resolve();

  async function store(): Promise<void> {
    const tokens = waiting;
    if (!tokens) return;
    clearTimeout(again);
    try {
      await save(tokens);
    } catch (error: unknown) {
      const retryInMs = WRITE_AGAIN_MS[Math.min(failures, WRITE_AGAIN_MS.length - 1)]!;
      failures++;
      logger?.error("whoop tokens not stored, kept in memory until the write succeeds", {
        reason: reasonOf(error),
        failures,
        retryInMs,
      });
      again = setTimeout(() => void flush(), retryInMs);
      again.unref();
      return;
    }
    // Newer ones may have come in the meantime; their own write is next in line.
    if (waiting === tokens) waiting = undefined;
    if (failures > 0) logger?.info("whoop tokens stored", { failures });
    failures = 0;
  }

  /** One write at a time, so that older tokens never replace newer ones. */
  function flush(): Promise<void> {
    writing = writing.then(store);
    return writing;
  }

  return {
    load: async () => waiting ?? (await load()),
    keep: (tokens) => {
      waiting = tokens;
      if (!tokens.refresh_token) {
        logger?.error("whoop sent no new refresh token, a new authorization is needed", {
          accessUntil: new Date(tokens.expires_at).toISOString(),
        });
      }
      return flush();
    },
    flush,
  };
}
