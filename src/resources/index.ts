/**
 * MCP Resources — ambient health context backed by the shared API client cache.
 *
 * Exposes 4 resources:
 * - whoop://v2/user/recovery/latest — most recent recovery score
 * - whoop://v2/user/sleep/latest — most recent sleep record
 * - whoop://v2/user/cycle/latest — most recent cycle
 * - whoop://v2/user/profile — user profile (cached 1hr)
 *
 * Caching, in-flight deduplication, and invalidation are handled by the
 * `MemoryCache` injected into the WHOOP client (opt-in per request via the
 * `cache` option). Because resources and tools share that one cache keyed by
 * request path, a warm `get_today` can be served entirely from cache.
 */

import type { WhoopClient } from "../api/client.js";
import type { z } from "zod";
import { ENDPOINT_CYCLE, ENDPOINT_RECOVERY, ENDPOINT_SLEEP } from "../api/endpoints.js";
import { fetchAllPages, pageReader } from "../api/pagination.js";
import {
  cycleRecordSchema,
  recoveryRecordSchema,
  sleepRecordSchema,
} from "../api/record-schemas.js";
import { RequestLimitError } from "../api/errors.js";
import type { Logger } from "../logging/logger.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** TTL for recovery and sleep resources — 5 minutes */
export const DYNAMIC_TTL_MS = 5 * 60 * 1000;

/** TTL for the cycle resource — 2 minutes (strain updates more frequently) */
export const CYCLE_TTL_MS = 2 * 60 * 1000;

/** TTL for the profile resource — 1 hour */
export const PROFILE_TTL_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Resource definitions
// ---------------------------------------------------------------------------

export interface ResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  ttlMs: number;
  fetch: (client: WhoopClient) => Promise<unknown>;
}

/** A single record per page preserves the provider's recovery order across signed IDs. */
function latest(
  endpoint: string,
  ttlMs: number,
  schema: z.ZodType,
  name: string
): ResourceDefinition["fetch"] {
  const valid = (record: unknown): boolean => schema.safeParse(record).success;
  return async (client) => {
    const reader = pageReader(client, { cache: true, ttlMs });
    const { records, truncated } = await fetchAllPages<unknown>(reader, `${endpoint}?limit=1`, {
      isEnough: (page) => page.some(valid),
      interPageDelayMs: 0,
    });
    const first = records.find(valid);
    if (first) return first;
    if (truncated || records.length)
      throw new Error("No usable latest record was found in the pages read.");
    return { message: `No ${name} data available.` };
  };
}

export const RESOURCE_DEFINITIONS: ResourceDefinition[] = [
  {
    uri: "whoop://v2/user/recovery/latest",
    name: "Latest Recovery",
    description:
      "First valid recovery in WHOOP order, including HRV, resting heart rate and SpO2 when scored.",
    mimeType: "application/json",
    ttlMs: DYNAMIC_TTL_MS,
    fetch: latest(ENDPOINT_RECOVERY, DYNAMIC_TTL_MS, recoveryRecordSchema, "recovery"),
  },
  {
    uri: "whoop://v2/user/sleep/latest",
    name: "Latest Sleep",
    description:
      "First valid sleep in WHOOP order, including stages, duration and performance when scored.",
    mimeType: "application/json",
    ttlMs: DYNAMIC_TTL_MS,
    fetch: latest(ENDPOINT_SLEEP, DYNAMIC_TTL_MS, sleepRecordSchema, "sleep"),
  },
  {
    uri: "whoop://v2/user/cycle/latest",
    name: "Latest Cycle",
    description: "First valid cycle in WHOOP order, including strain and energy when scored.",
    mimeType: "application/json",
    ttlMs: CYCLE_TTL_MS,
    fetch: latest(ENDPOINT_CYCLE, CYCLE_TTL_MS, cycleRecordSchema, "cycle"),
  },
  {
    uri: "whoop://v2/user/profile",
    name: "User Profile",
    description: "Authenticated user's basic profile — name and email.",
    mimeType: "application/json",
    ttlMs: PROFILE_TTL_MS,
    fetch: async (client) => {
      return client.get("/v2/user/profile/basic", { cache: true, ttlMs: PROFILE_TTL_MS });
    },
  },
];

// ---------------------------------------------------------------------------
// Resource registration
// ---------------------------------------------------------------------------

/**
 * Register all WHOOP resources on the given MCP server.
 *
 * Caching is delegated to the client's shared `MemoryCache`; this function is
 * stateless and registers read handlers only.
 */
export function registerResources(
  server: Pick<McpServer, "registerResource">,
  client: WhoopClient,
  logger?: Pick<Logger, "warn">
): void {
  for (const def of RESOURCE_DEFINITIONS) {
    server.registerResource(
      def.name,
      def.uri,
      { description: def.description, mimeType: def.mimeType },
      async (uri: URL) => {
        try {
          const data = await def.fetch(client);
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: def.mimeType,
                text: JSON.stringify(data, null, 2),
              },
            ],
          };
        } catch (error: unknown) {
          const message =
            error instanceof RequestLimitError
              ? error.message
              : "Resource unavailable. Retry later or verify authorization.";
          logger?.warn("resource read failed", { resource: def.uri });
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: "application/json",
                text: JSON.stringify({ error: message }),
              },
            ],
          };
        }
      }
    );
  }
}
