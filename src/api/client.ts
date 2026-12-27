/**
 * WHOOP API HTTP client.
 *
 * Thin wrapper around native `fetch` that injects the OAuth Bearer token,
 * prepends the WHOOP API base URL, parses JSON responses, and throws
 * typed errors for non-2xx status codes.
 */

import * as endpoints from "./endpoints.js";
import { RequestLimitError, WhoopApiError, WhoopAuthError, WhoopNetworkError } from "./errors.js";
export { WhoopApiError, WhoopAuthError, WhoopNetworkError } from "./errors.js";
import { reasonOf } from "../auth/private-file.js";
import type { Logger } from "../logging/logger.js";
import { MemoryCache, DEFAULT_TTL_MS } from "../cache/memory-cache.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Options for creating a WHOOP API client */
export interface WhoopClientOptions {
  accessToken: string;
  /** Reserve one actual outbound attempt, including retries, after cache lookup. */
  reserveRequest?: () => Promise<void>;
  /** Override base URL — useful for testing. Defaults to WHOOP_API_BASE_URL. */
  baseUrl?: string;
  /** Gets the access token that WHOOP refused with 401 and returns a good one. */
  onTokenRefresh?: (rejected: string) => Promise<string>;
  /**
   * Optional structured logger for API call observability.
   * Successful calls log at `debug` with `durationMs`; 429 responses log at
   * `warn`; timeouts/network errors log at `error`.
   */
  logger?: Logger;
  /** Optional request ID propagated to all log entries for this client. */
  requestId?: string;
  /**
   * Optional shared cache. When provided, callers can opt individual GETs into
   * caching via the `cache` option on {@link WhoopClient.get}. Without it,
   * caching is a no-op and every GET hits the network.
   */
  cache?: MemoryCache;
}

/** Per-request options for {@link WhoopClient.get}. */
export interface WhoopGetOptions {
  /** When true (and a cache is configured), serve from / store in the cache. */
  cache?: boolean;
  /** TTL override in milliseconds for this cached entry. Defaults to the cache default. */
  ttlMs?: number;
}

/** WHOOP API client returned by createWhoopClient */
export interface WhoopClient {
  /** Send a GET request and parse the JSON response as T */
  get<T>(path: string, options?: WhoopGetOptions): Promise<T>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Maximum number of retries for 429 rate limit responses */
const MAX_RETRIES = 3;

/** Base delay in milliseconds for exponential backoff (1s, 2s, 4s) */
const BASE_RETRY_DELAY_MS = 1000;

/** Pause before the one repeat of a read that WHOOP answered with 5xx */
const SERVER_ERROR_RETRY_MS = 1000;

/** Default request timeout in milliseconds (30 seconds) */
const REQUEST_TIMEOUT_MS = 30_000;

/** Maximum Retry-After delay in milliseconds (1 minute) — caps server-controlled header */
const MAX_RETRY_AFTER_MS = 60_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Wait for a given number of milliseconds.
 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** WHOOP documents the reset time as seconds until the active rate window clears. */
function parseWhoopRateReset(response: Response): number | null {
  const header = response.headers.get("X-RateLimit-Reset");
  if (!header?.trim()) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

/**
 * Parse the Retry-After header as seconds.
 * Returns the delay in milliseconds (capped at MAX_RETRY_AFTER_MS),
 * or null if the header is missing/unparseable.
 */
function parseRetryAfter(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (header === null) {
    return null;
  }
  const seconds = Number(header);
  if (Number.isNaN(seconds) || seconds < 0) {
    return null;
  }
  return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
}

/** The words that WHOOP's paths are made of. Any other part of a path is an id. */
const PATH_WORDS = new Set(
  Object.entries(endpoints).flatMap(([name, path]) =>
    name.startsWith("ENDPOINT_") ? path.split("/") : []
  )
);

/** What was asked, for the log: without the dates and the ids, which tell of the person. */
function endpointOf(path: string): string {
  const [route = ""] = path.split("?");
  return route
    .split("/")
    .map((part) => (PATH_WORDS.has(part) ? part : "{id}"))
    .join("/");
}

/**
 * Build a deterministic cache key for a GET request.
 * Query parameters are sorted so that semantically identical paths collapse to
 * the same key (e.g. `?a=1&b=2` and `?b=2&a=1`). No auth data is included.
 */
export function cacheKey(path: string): string {
  const qIndex = path.indexOf("?");
  if (qIndex === -1) {
    return `GET:${path}`;
  }
  const base = path.slice(0, qIndex);
  const params = new URLSearchParams(path.slice(qIndex + 1));
  params.sort();
  const query = params.toString();
  return query.length > 0 ? `GET:${base}?${query}` : `GET:${base}`;
}

// ---------------------------------------------------------------------------
// Client factory
// ---------------------------------------------------------------------------

/**
 * Create a WHOOP API client.
 *
 * The client prepends the base URL to all paths, injects the Bearer token,
 * parses JSON responses, retries 429 rate limit responses with backoff and
 * 5xx responses once, and throws typed errors for non-2xx status codes.
 */
export function createWhoopClient(options: WhoopClientOptions): WhoopClient {
  const baseUrl = options.baseUrl ?? endpoints.WHOOP_API_BASE_URL;
  const logger = options.logger;
  const requestId = options.requestId;
  const cache = options.cache;
  let accessToken = options.accessToken;

  function logExtras(extra: Record<string, unknown>): Record<string, unknown> {
    return requestId !== undefined ? { requestId, ...extra } : extra;
  }

  // WHOOP refresh tokens are single use: of two simultaneous refreshes only the
  // first succeeds, and every refresh invalidates the access token before it.
  // All requests that hit 401 together therefore wait on one shared refresh.
  let refreshInFlight: Promise<string> | undefined;
  function refreshOnce(
    refresh: (rejected: string) => Promise<string>,
    endpoint: string
  ): Promise<string> {
    refreshInFlight ??= refresh(accessToken)
      .then((token) => {
        accessToken = token;
        logger?.info("whoop token refreshed", logExtras({ endpoint }));
        return token;
      })
      .catch((error: unknown) => {
        logger?.error(
          "whoop token refresh failed",
          logExtras({ endpoint, error: error instanceof Error ? error.message : String(error) })
        );
        throw error;
      })
      .finally(() => {
        refreshInFlight = undefined;
      });
    return refreshInFlight;
  }

  async function doFetch(path: string, accessToken: string): Promise<Response> {
    const endpoint = endpointOf(path);
    if (options.reserveRequest) await options.reserveRequest();
    const startedAt = Date.now();
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "GET",
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      logger?.debug(
        "whoop api request",
        logExtras({ endpoint, status: res.status, durationMs: Date.now() - startedAt })
      );
      return res;
    } catch (error: unknown) {
      const durationMs = Date.now() - startedAt;
      if (error instanceof WhoopApiError) {
        throw error;
      }
      // AbortError from AbortSignal.timeout → request timed out
      const isTimeout =
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      if (isTimeout) {
        logger?.error("whoop api timeout", logExtras({ endpoint, durationMs }));
      } else {
        // The message of an error may quote the address
        const reason = reasonOf(error instanceof Error ? (error.cause ?? error) : error);
        logger?.error("whoop api network error", logExtras({ endpoint, durationMs, reason }));
      }
      throw new WhoopNetworkError(error);
    }
  }

  async function parseErrorBody(response: Response): Promise<unknown> {
    try {
      const rawBody = await response.text();
      try {
        return JSON.parse(rawBody) as unknown;
      } catch {
        return rawBody;
      }
    } catch {
      return null;
    }
  }

  return {
    async get<T>(path: string, getOptions?: WhoopGetOptions): Promise<T> {
      if (getOptions?.cache && cache) {
        return cache.getOrFetch<T>(cacheKey(path), getOptions.ttlMs ?? DEFAULT_TTL_MS, () =>
          doGet<T>(path)
        );
      }
      return doGet<T>(path);
    },
  };

  async function doGet<T>(path: string): Promise<T> {
    const endpoint = endpointOf(path);
    let attempt = 0;
    let refreshed = false;
    let repeated = false;
    for (;;) {
      const currentToken = accessToken;
      const response = await doFetch(path, currentToken);

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch (error: unknown) {
          // Cut off on its way, or a page of some gateway instead of data.
          throw new WhoopNetworkError(error);
        }
      }

      const body = await parseErrorBody(response);
      const apiError = new WhoopApiError(response.status, response.statusText, body);

      if (response.status >= 500 && !repeated) {
        repeated = true;
        logger?.warn(
          "whoop api failed, reading once more",
          logExtras({ endpoint, status: response.status })
        );
        await delay(SERVER_ERROR_RETRY_MS);
        continue;
      }

      // 429: wait as long as WHOOP says
      if (response.status === 429 && attempt < MAX_RETRIES) {
        const resetMs = parseWhoopRateReset(response);
        if (resetMs !== null && resetMs > MAX_RETRY_AFTER_MS) {
          logger?.warn("whoop rate reset exceeds retry budget", logExtras({ endpoint, resetMs }));
          throw apiError;
        }
        const retryAfterMs = resetMs ?? parseRetryAfter(response);
        logger?.warn(
          "whoop api rate limited",
          logExtras({ endpoint, attempt, retryAfterMs: retryAfterMs ?? undefined })
        );
        await delay(retryAfterMs ?? BASE_RETRY_DELAY_MS * Math.pow(2, attempt));
        attempt++;
        continue;
      }

      // 401: attempt token refresh once
      if (response.status === 401 && options.onTokenRefresh && !refreshed) {
        refreshed = true;
        // A delayed 401 may belong to a token another request already replaced.
        if (accessToken === currentToken) {
          try {
            await refreshOnce(options.onTokenRefresh, endpoint);
          } catch (refreshError: unknown) {
            if (refreshError instanceof RequestLimitError) throw refreshError;
            throw new WhoopAuthError(refreshError);
          }
        }

        continue;
      }

      // All other errors: throw immediately
      throw apiError;
    }
  }
}
