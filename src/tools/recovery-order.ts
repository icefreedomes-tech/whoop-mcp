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
import { RequestLimitError, WhoopApiError } from "../api/errors.js";
import { sleepRecordSchema } from "../api/record-schemas.js";
import type { Recovery } from "../api/types.js";
import { DAY_MS, loadAnalyticsSource } from "./analytics-utils.js";

/** WHOOP scores a night within hours of its end; what was synced later is asked for by id. */
const SCORING_DAYS = 2;

/** Sleeps asked for by id at the same time. */
const PARALLEL_READS = 4;

/**
 * Sleeps asked for by id for one page at most, half of a full one. WHOOP allows
 * a hundred requests a minute in all; what is left stands last, and is counted.
 */
const MAX_SINGLE_READS = 12;

/**
 * Says nothing of when a sleep was written, so that two versions of it contradict
 * each other. Neither is used then, and WHOOP is asked by id for the one that holds.
 */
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

/** When this sleep ended; undefined if WHOOP has it no more or it cannot be read. */
async function endOfSleep(client: WhoopClient, id: string): Promise<number | undefined> {
  try {
    const sleep = await client.get<unknown>(`${ENDPOINT_SLEEP}/${encodeURIComponent(id)}`);
    const night = nightSchema.safeParse(sleep);
    return night.success ? Date.parse(night.data.end) : undefined;
  } catch (error: unknown) {
    if (error instanceof WhoopApiError && error.statusCode === 404) return undefined;
    throw error;
  }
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
  const missing = sleepIds.filter((id) => !ends.has(id)).slice(0, MAX_SINGLE_READS);
  async function askInTurn(): Promise<void> {
    for (let id = missing.shift(); id !== undefined; id = missing.shift()) {
      const end = await endOfSleep(client, id);
      if (end !== undefined) ends.set(id, end);
    }
  }
  // When WHOOP fails, the others stop as well: each more could take a minute to fail.
  const stop = (error: unknown): void => {
    missing.splice(0);
    if (error instanceof RequestLimitError) throw error;
  };
  await Promise.all(Array.from({ length: PARALLEL_READS }, () => askInTurn().catch(stop)));
  return ends;
}

/**
 * The same recoveries, newest night first, and how many could not be dated.
 * Those come last, in WHOOP's order. This orders one page, not the pages among
 * themselves.
 */
export async function newestNightFirst(
  client: WhoopClient,
  recoveries: Recovery[]
): Promise<{ records: Recovery[]; undated: number }> {
  const period = recoveries.length > 1 ? searchPeriod(recoveries) : undefined;
  if (!period) return { records: recoveries, undated: 0 };
  const ends = await endsOfSleeps(
    client,
    period,
    recoveries.map((record) => record.sleep_id)
  );
  const endOf = (record: Recovery): number => ends.get(record.sleep_id) ?? -Infinity;
  const records = [...recoveries].sort((left, right) =>
    endOf(left) === endOf(right) ? 0 : endOf(right) - endOf(left)
  );
  return { records, undated: records.filter((record) => !ends.has(record.sleep_id)).length };
}
