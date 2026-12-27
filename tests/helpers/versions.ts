/** An invented account in which WHOOP serves several versions of one record, and all that the tools say of it. */

import { comparePeriods } from "../../src/tools/compare-periods.js";
import { getBaselines } from "../../src/tools/get-baselines.js";
import { getCalendar } from "../../src/tools/get-calendar.js";
import { getDailyMetrics } from "../../src/tools/get-daily-metrics.js";
import { getSleepDebt } from "../../src/tools/get-sleep-debt.js";
import { getToday } from "../../src/tools/get-today.js";
import { getTrend } from "../../src/tools/get-trend.js";
import { getWeeklySummary } from "../../src/tools/get-weekly-summary.js";
import { createFakeWhoop, type WhoopWorld } from "./fake-whoop.js";

export type Loose = Record<string, unknown>;
export type Collection = "cycles" | "sleeps" | "recoveries" | "workouts";

export const HOUR = 3_600_000;
/** Late enough that one hour of offset is another date. */
export const NEAR_MIDNIGHT = "2026-04-15T22:30:00.000Z";

export const scoreOf = (record: Loose): Loose => record["score"] as Loose;
export const listOf = (world: WhoopWorld, collection: Collection): Loose[] =>
  world[collection] as unknown as Loose[];

/** What every tool answers, but for the number of records read, which has to differ. */
export async function answersOf(world: WhoopWorld): Promise<Loose> {
  const client = createFakeWhoop(world);
  const answers = {
    today: await getToday(client),
    daily: await getDailyMetrics(client, { days: 7 }),
    calendar: await getCalendar(client, { days: 7 }),
    week: await getWeeklySummary(client, { week_start: "2026-04-09" }),
    recovery: await getTrend(client, { metric: "recovery", days: 7 }),
    strain: await getTrend(client, { metric: "strain", days: 7 }),
    asleep: await getTrend(client, { metric: "sleep_duration", days: 7 }),
    debt: await getSleepDebt(client, { days: 7 }),
    baselines: await getBaselines(client, { baseline_days: 14 }),
    periods: await comparePeriods(client, {
      period_a_start: "2026-04-02",
      period_a_end: "2026-04-08",
      period_b_start: "2026-04-09",
      period_b_end: "2026-04-15",
    }),
  };
  return JSON.parse(
    JSON.stringify(answers, (key, value: unknown) => (key === "records_fetched" ? 0 : value))
  ) as Loose;
}

/** An hour before the version that the world holds. */
export function anEarlier(record: Loose): Loose {
  const version = structuredClone(record);
  version["updated_at"] = new Date(Date.parse(String(record["updated_at"])) - HOUR).toISOString();
  return version;
}

/** The world with these versions of one record, in this order. */
export function withVersions(
  world: WhoopWorld,
  collection: Collection,
  index: number,
  versions: Loose[]
): WhoopWorld {
  const all = structuredClone(world);
  listOf(all, collection).splice(index, 1, ...structuredClone(versions));
  return all;
}

/** The same versions in every order. */
export function ordersOf<T>(versions: T[]): T[][] {
  if (versions.length < 2) return [versions];
  return versions.flatMap((first, index) =>
    ordersOf(versions.filter((_, other) => other !== index)).map((rest) => [first, ...rest])
  );
}

/** The same record with the keys of every object in it written backwards. */
export function backwards<T>(value: T): T {
  if (Array.isArray(value)) return value.map(backwards) as T;
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value).map(([key, part]) => [key, backwards(part)] as const);
  return Object.fromEntries(entries.reverse()) as T;
}

/** Each way in which a version can break the format. */
export const DAMAGES: Array<[Collection, string, (record: Loose) => void]> = [
  ["cycles", "strain", (record) => (scoreOf(record)["strain"] = 22)],
  ["cycles", "end", (record) => (record["end"] = record["start"])],
  ["cycles", "user", (record) => (record["user_id"] = "nobody")],
  ["sleeps", "breathing rate", (record) => (scoreOf(record)["respiratory_rate"] = -1)],
  ["sleeps", "state", (record) => (record["score_state"] = "LOST")],
  ["recoveries", "score", (record) => (scoreOf(record)["recovery_score"] = 101)],
  ["recoveries", "state", (record) => (record["score_state"] = "LOST")],
  ["workouts", "strain", (record) => (scoreOf(record)["strain"] = 22)],
  ["workouts", "sport", (record) => (record["sport_name"] = null)],
  ["workouts", "end", (record) => (record["end"] = record["start"])],
];
