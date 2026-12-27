/**
 * Holds the WHOOP tokens between the token endpoint and the disk.
 *
 * WHOOP cancels a refresh token the moment it is used, and several processes
 * may share one. Three rules keep the authorization:
 * - A refresh token is sent once. That it is sent is noted on the disk before,
 *   and while its outcome is unknown nobody sends it again.
 * - New tokens that cannot be stored stay in memory, the server goes on with
 *   them, and the write is repeated, never the refresh.
 * - Tokens replace only those they were made from. What another process has
 *   stored meanwhile is newer and stays.
 */

import { blockedByFiles, WhoopNetworkError, WhoopTokenError } from "../api/errors.js";
import type { Logger } from "../logging/logger.js";
import { reasonOf } from "./private-file.js";
import { isTokenExpired, type OAuthTokens, type TokenFiles } from "./token-store.js";

/** How long to wait before each new attempt to write; the last one repeats. */
const WRITE_AGAIN_MS = [1_000, 5_000, 30_000, 60_000];

export interface TokenKeeper {
  /** The newest tokens: those still waiting to be stored, or the stored ones. */
  load(): Promise<OAuthTokens | null>;
  /**
   * Exchanges the refresh token for new tokens, one process at a time.
   *
   * @param rejected - The access token that is no longer good. If the stored one
   *   is another, a process that shares them has renewed them: they are used, and
   *   its refresh token is not spent.
   */
  renew(
    rejected: string,
    exchange: (refreshToken: string) => Promise<OAuthTokens>,
    reserveRequest?: () => Promise<void>
  ): Promise<OAuthTokens>;
  /** Replaces what is stored by the tokens of a new sign-in. */
  signIn(exchange: () => Promise<OAuthTokens>): Promise<OAuthTokens>;
  /**
   * Store what is still waiting, at once, and after a renewal that is on its way.
   * False when the disk still does not take it.
   */
  flush(): Promise<boolean>;
}

/** Whether it is certain that WHOOP has not used the refresh token, or has refused it for good. */
function isSettled(error: unknown): boolean {
  if (error instanceof WhoopTokenError) return error.kind !== "unknown";
  return error instanceof WhoopNetworkError;
}

export function createTokenKeeper(
  files: TokenFiles,
  logger?: Pick<Logger, "info" | "warn" | "error">
): TokenKeeper {
  /** Tokens that are not on the disk yet, and the access token they are to replace there. */
  let waiting: { tokens: OAuthTokens; replaces: string | undefined } | undefined;
  let failures = 0;
  let again: NodeJS.Timeout | undefined;
  let exchanging: Promise<unknown> = Promise.resolve();

  /** One process at a time, and a shutdown waits for it: an answer that is lost costs the sign-in. */
  function locked<T>(work: () => Promise<T>): Promise<T> {
    const done = files.lock(work);
    exchanging = done.catch(() => {});
    return done;
  }

  function storeLater(error: unknown): void {
    const retryInMs = WRITE_AGAIN_MS[Math.min(failures, WRITE_AGAIN_MS.length - 1)]!;
    failures++;
    logger?.error("whoop tokens not stored, kept in memory until the write succeeds", {
      reason: error instanceof WhoopTokenError ? error.message : reasonOf(error),
      failures,
      retryInMs,
    });
    clearTimeout(again);
    again = setTimeout(() => void flush(), retryInMs);
    again.unref();
  }

  /** Every write goes through here, under the lock. */
  async function store(): Promise<void> {
    if (!waiting) return;
    const { tokens, replaces } = waiting;
    try {
      const stored = await files.stored();
      if (stored && stored.access_token !== replaces) {
        logger?.warn("whoop tokens of another process are newer, those of this one are dropped");
      } else {
        await files.save(tokens);
        await files.clearSent().catch(() => {}); // of a token that is gone, so it does no harm
        if (failures > 0) logger?.info("whoop tokens stored", { failures });
      }
    } catch (error: unknown) {
      storeLater(error);
      return;
    }
    clearTimeout(again);
    waiting = undefined;
    failures = 0;
  }

  async function flush(): Promise<boolean> {
    await exchanging;
    if (waiting) await files.lock(store).catch(storeLater);
    return !waiting;
  }

  /** Under the lock. Resolves after the first attempt to store the tokens. */
  async function keep(tokens: OAuthTokens, replaced: OAuthTokens | null): Promise<void> {
    waiting = { tokens, replaces: replaced?.access_token };
    if (!tokens.refresh_token) {
      logger?.error("whoop sent no new refresh token, a new authorization is needed", {
        accessUntil: new Date(tokens.expires_at).toISOString(),
      });
    }
    await store();
  }

  /** What is stored, for one that is about to replace it. */
  async function readStored(): Promise<OAuthTokens | null> {
    return files.stored().catch((error: unknown) => {
      throw blockedByFiles(`The stored tokens cannot be read (${reasonOf(error)}).`);
    });
  }

  /** Sends a refresh token, unless it was sent before. */
  async function spend(
    refreshToken: string,
    exchange: (refreshToken: string) => Promise<OAuthTokens>,
    reserveRequest?: () => Promise<void>
  ): Promise<OAuthTokens> {
    if (!refreshToken) return exchange(refreshToken); // which says that there is none
    const unavailable = (error: unknown): never => {
      throw blockedByFiles(
        `The renewal cannot be noted in the data directory (${reasonOf(error)}).`
      );
    };
    if (await files.wasSent(refreshToken).catch(unavailable)) {
      throw new WhoopTokenError(
        "The stored refresh token was sent to WHOOP before, and its answer was lost. It works only once, so a new authorization is needed.",
        "unknown"
      );
    }
    // Do not mark an unsent grant while waiting for the local budget.
    if (reserveRequest) await reserveRequest();
    await files.markSent(refreshToken).catch(unavailable);
    try {
      return await exchange(refreshToken);
    } catch (error: unknown) {
      if (isSettled(error)) await files.clearSent().catch(() => {});
      throw error;
    }
  }

  return {
    load: async () => waiting?.tokens ?? (await files.load()),
    renew: (rejected, exchange, reserveRequest) =>
      locked(async () => {
        await store();
        const newest = waiting?.tokens ?? (await readStored());
        if (!newest) {
          throw new Error(
            "Token refresh failed: no stored tokens found. Re-authentication may be required."
          );
        }
        if (newest.access_token !== rejected && !isTokenExpired(newest)) return newest;
        if (waiting) throw blockedByFiles("The last tokens could not be stored yet.");
        const renewed = await spend(newest.refresh_token, exchange, reserveRequest);
        await keep(renewed, newest);
        return renewed;
      }),
    signIn: (exchange) =>
      locked(async () => {
        const replaced = await readStored();
        const tokens = await exchange();
        await keep(tokens, replaced);
        return tokens;
      }),
    flush,
  };
}
