/**
 * Holds the WHOOP tokens between a refresh and the disk.
 *
 * WHOOP cancels a refresh token the moment it is used. If the new one cannot be
 * stored, the file still holds the dead one, so the new tokens stay in memory,
 * the server goes on with them, and the write is repeated, never the refresh.
 */

import type { Logger } from "../logging/logger.js";
import { reasonOf } from "./private-file.js";
import { isTokenExpired, type OAuthTokens } from "./token-store.js";

/** How long to wait before each new attempt to write; the last one repeats. */
const WRITE_AGAIN_MS = [1_000, 5_000, 30_000, 60_000];

/** Runs work while no other process that shares the tokens runs the same. */
type Lock = <T>(work: () => Promise<T>) => Promise<T>;

/** What a renewal reads and writes. */
export interface RenewableTokens {
  load(): Promise<OAuthTokens | null>;
  keep(tokens: OAuthTokens): Promise<void>;
  /** Without one, no other process may share the tokens. */
  lock?: Lock;
}

/**
 * Exchanges the refresh token for new tokens, one process at a time.
 *
 * @param rejected - The access token that is no longer good. If the stored one
 *   is another, a process that shares them has renewed them: they are used, and
 *   its refresh token is not spent.
 */
export async function renewTokens(
  tokens: RenewableTokens,
  rejected: string,
  exchange: (refreshToken: string) => Promise<OAuthTokens>
): Promise<OAuthTokens> {
  const renew = async (): Promise<OAuthTokens> => {
    const stored = await tokens.load();
    if (!stored) {
      throw new Error(
        "Token refresh failed: no stored tokens found. Re-authentication may be required."
      );
    }
    if (stored.access_token !== rejected && !isTokenExpired(stored)) return stored;
    const renewed = await exchange(stored.refresh_token);
    await tokens.keep(renewed);
    return renewed;
  };
  return tokens.lock ? tokens.lock(renew) : renew();
}

export interface TokenKeeper extends RenewableTokens {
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
  lock?: Lock;
  logger?: Pick<Logger, "info" | "error">;
}

export function createTokenKeeper({ load, save, lock, logger }: TokenStorage): TokenKeeper {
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
    lock,
    flush,
  };
}
