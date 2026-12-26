/**
 * Tool: get_recovery_collection
 *
 * Fetches paginated recovery scores for a date range.
 * Returns HRV, resting heart rate, SpO2, and skin temp for each day,
 * the newest night of the page first.
 */

import type { WhoopClient } from "../api/client.js";
import type { RecoveryCollection } from "../api/types.js";
import { ENDPOINT_RECOVERY } from "../api/endpoints.js";
import { buildCollectionQuery } from "./collection-utils.js";
import type { CollectionParams } from "./collection-utils.js";
import { newestNightFirst } from "./recovery-order.js";

/** A page of recoveries, with a warning when its order is not complete. */
export type OrderedRecoveries = RecoveryCollection & { warnings?: string[] };

/**
 * Get recovery scores for a date range.
 *
 * @param client - Authenticated WHOOP API client
 * @param params - Optional filtering: start, end, limit, nextToken
 * @returns Paginated recovery collection
 */
export async function getRecoveryCollection(
  client: WhoopClient,
  params: CollectionParams
): Promise<OrderedRecoveries> {
  const query = buildCollectionQuery(params);
  const page = await client.get<RecoveryCollection>(`${ENDPOINT_RECOVERY}${query}`);
  if (!Array.isArray(page?.records)) return page;
  const { records, undated } = await newestNightFirst(client, page.records);
  if (!undated) return { ...page, records };
  const warning = `The nights of ${undated} of ${records.length} records are unknown, because their sleeps could not be read or were too many to ask for one by one. Those records stand last, in WHOOP's own order, which is not by night.`;
  return { ...page, records, warnings: [warning] };
}
