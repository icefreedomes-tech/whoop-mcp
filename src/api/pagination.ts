/**
 * Auto-pagination utility for WHOOP API collection endpoints.
 *
 * Follows `next_token` across multiple pages with rate-limit safety guards:
 * - Hard cap on total records (ABSOLUTE_MAX_RECORDS = 500)
 * - Configurable max pages (default 20)
 * - Inter-page delay to respect rate limits (default 200ms)
 * - AbortSignal support for cancellation
 * - A cursor WHOOP has already handed out ends the reading, marked as truncated
 * - A caller that needs only the newest records says when it has enough
 */

import { canonicalJson } from "./canonical-json.js";
import type { WhoopClient, WhoopGetOptions } from "./client.js";
import { z } from "zod";
import type { PaginatedResponse } from "./types.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const pageSchema = z.object({
  records: z.array(z.unknown()),
  // WHOOP sends null on the last page, contrary to its docs' omitted field.
  next_token: z.string().max(4096).nullish(),
});

/** Keep the same page contract and cache settings on every cursor hop. */
export function pageReader(client: WhoopClient, options?: WhoopGetOptions): WhoopClient {
  return {
    get: async <Result>(page: string): Promise<Result> =>
      pageSchema.parse(await client.get<unknown>(page, options)) as Result,
  };
}

/** Absolute maximum records — cannot be overridden by caller */
export const ABSOLUTE_MAX_RECORDS = 500;

/** Default maximum records per fetchAllPages call */
const DEFAULT_MAX_RECORDS = 100;

/** Default maximum pages to fetch */
const DEFAULT_MAX_PAGES = 20;

/** Default inter-page delay in milliseconds */
const DEFAULT_INTER_PAGE_DELAY_MS = 200;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Options for fetchAllPages */
export interface FetchAllPagesOptions {
  /** Maximum number of records to return (capped at ABSOLUTE_MAX_RECORDS). Default: 100 */
  maxRecords?: number;
  /** Maximum number of pages to fetch. Default: 20 */
  maxPages?: number;
  /** Delay between page fetches in milliseconds. Default: 200 */
  interPageDelayMs?: number;
  /** AbortSignal for cancellation */
  signal?: AbortSignal;
  /** Whether the records read so far are enough, asked after every page that has a next one */
  isEnough?: (records: unknown[]) => boolean;
}

/** Result from fetchAllPages */
export interface FetchAllPagesResult<T> {
  /** Collected records from all pages */
  records: T[];
  /** True if pagination was stopped before exhausting all pages */
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Append nextToken to a path, handling existing query parameters.
 */
function appendNextToken(path: string, nextToken: string): string {
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}nextToken=${encodeURIComponent(nextToken)}`;
}

/** Add a key to the set, telling whether it was new. */
function firstSeen(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Fetch all pages from a paginated WHOOP API endpoint.
 *
 * Follows `next_token` until exhausted, repeated or a safety cap is hit.
 * Returns each record once and whether pagination was truncated.
 *
 * @param client - WHOOP API client
 * @param path - Endpoint path (may include query params)
 * @param options - Pagination options
 */
export async function fetchAllPages<T>(
  client: WhoopClient,
  path: string,
  options: FetchAllPagesOptions = {}
): Promise<FetchAllPagesResult<T>> {
  const maxRecords = Math.min(options.maxRecords ?? DEFAULT_MAX_RECORDS, ABSOLUTE_MAX_RECORDS);
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  const interPageDelayMs = options.interPageDelayMs ?? DEFAULT_INTER_PAGE_DELAY_MS;
  const signal = options.signal;

  const allRecords: T[] = [];
  const seenRecords = new Set<string>();
  const seenTokens = new Set<string>();
  let currentPath = path;
  let pagesFetched = 0;

  while (pagesFetched < maxPages) {
    // Check abort signal before fetching (except first page)
    if (pagesFetched > 0 && signal?.aborted) {
      return { records: allRecords, truncated: true };
    }

    // Inter-page delay (not before the first page)
    if (pagesFetched > 0 && interPageDelayMs > 0) {
      await delay(interPageDelayMs);
    }

    const response = await client.get<PaginatedResponse<T>>(currentPath);
    pagesFetched++;

    // Append new records up to maxRecords. A record that arrives between two
    // requests shifts the pages, so one can be served twice. Another version of a
    // record is another record here; the same one with its keys in another order is not.
    const fresh = response.records.filter((record) =>
      firstSeen(seenRecords, canonicalJson(record))
    );
    const remaining = maxRecords - allRecords.length;
    if (fresh.length <= remaining) {
      allRecords.push(...fresh);
    } else {
      allRecords.push(...fresh.slice(0, remaining));
      return { records: allRecords, truncated: true };
    }

    // Check if we've hit maxRecords exactly
    if (allRecords.length >= maxRecords) {
      const truncated = Boolean(response.next_token);
      return { records: allRecords, truncated };
    }

    // No more pages
    if (!response.next_token) {
      return { records: allRecords, truncated: false };
    }

    if (options.isEnough?.(allRecords)) {
      return { records: allRecords, truncated: true };
    }

    // A repeated cursor would serve the same pages until a cap: stop and say so
    if (!firstSeen(seenTokens, response.next_token)) {
      return { records: allRecords, truncated: true };
    }

    // Check abort signal after fetch (before continuing to next page)
    if (signal?.aborted) {
      return { records: allRecords, truncated: true };
    }

    // Prepare next page
    currentPath = appendNextToken(path, response.next_token);
  }

  // Hit maxPages cap
  return { records: allRecords, truncated: true };
}
