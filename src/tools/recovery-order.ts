/**
 * Puts the recoveries of one page in the order of their nights.
 *
 * A recovery carries no date of its own, and WHOOP hands a page out by signed
 * cycle id: once ids turned negative, the oldest night of a page could come
 * first. When a recovery was written or rescored says nothing about its night
 * either, so the end of the sleep it was scored from decides.
 */

import type { WhoopClient } from "../api/client.js";
import { ENDPOINT_SLEEP } from "../api/endpoints.js";
import { sleepRecordSchema } from "../api/record-schemas.js";
import type { Recovery, Sleep } from "../api/types.js";
import { DAY_MS, loadAnalyticsSource } from "./analytics-utils.js";

/** WHOOP scores a night within hours of its end; what was synced later is asked for by id. */
const SCORING_DAYS = 2;

const nightSchema = sleepRecordSchema.pick({ id: true, end: true });

/** The time in which the sleeps behind these recoveries most likely lie. */
function searchPeriod(recoveries: Recovery[]): { start: string; end: string } | undefined {
  const written = recoveries.map((record) => Date.parse(record?.created_at));
  if (!written.length || !written.every(Number.isFinite)) return undefined;
  return {
    start: new Date(Math.min(...written) - SCORING_DAYS * DAY_MS).toISOString(),
    end: new Date(Math.max(...written)).toISOString(),
  };
}

/** When each sleep ended, as far as it can be read. */
async function endsOfSleeps(
  client: WhoopClient,
  period: { start: string; end: string },
  sleepIds: string[]
): Promise<Map<string, number>> {
  const { records, error } = await loadAnalyticsSource(client, ENDPOINT_SLEEP, period, nightSchema);
  const ends = new Map(records.map((sleep) => [sleep.id, Date.parse(sleep.end)]));
  // Sleeps that cannot be read together cannot be read one by one either.
  if (error) return ends;
  await Promise.allSettled(
    sleepIds
      .filter((id) => !ends.has(id))
      .map(async (id) => {
        const sleep = await client.get<Sleep>(`${ENDPOINT_SLEEP}/${encodeURIComponent(id)}`);
        ends.set(id, Date.parse(nightSchema.parse(sleep).end));
      })
  );
  return ends;
}

/**
 * The same recoveries, newest night first. Those whose sleep cannot be read
 * come last, in WHOOP's order. This orders one page, not the pages among
 * themselves.
 */
export async function newestNightFirst(
  client: WhoopClient,
  recoveries: Recovery[]
): Promise<Recovery[]> {
  const period = recoveries.length > 1 ? searchPeriod(recoveries) : undefined;
  if (!period) return recoveries;
  const ends = await endsOfSleeps(
    client,
    period,
    recoveries.map((record) => record.sleep_id)
  );
  const endOf = (record: Recovery): number => ends.get(record.sleep_id) ?? -Infinity;
  return [...recoveries].sort((left, right) =>
    endOf(left) === endOf(right) ? 0 : endOf(right) - endOf(left)
  );
}
