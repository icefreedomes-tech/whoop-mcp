/**
 * Tool: compare_periods
 *
 * Average recovery, sleep and strain of two ranges of local days, and what
 * changed from the first to the second. The days are those get_daily_metrics
 * shows, so periods of different length compare day for day.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
import { addDays, dataQualitySchema, daysFrom } from "./analytics-utils.js";
import { InvalidDateExpression, resolveDateExpression, validateDateRange } from "./date-utils.js";
import {
  averageOf,
  daysInRange,
  jointEvidence,
  loadDayHistory,
  measuredDays,
  type DayHistory,
  type DayRange,
} from "./day-history.js";
import type { DayMetric } from "./day-values.js";

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

/** Null when no day of the period has the measurement. */
const value = z.number().finite().nullable();
/** Days of the period on which the metric was measured, so on how many the average rests. */
const count = z.number().int();
const period = z.object({ start: z.string(), end: z.string(), days: z.number().int() });
const health = z.enum(["improved", "declined", "unchanged"]).nullable();

const changeSchema = z.object({
  period_a_avg: value,
  period_a_measured_days: count,
  period_b_avg: value,
  period_b_measured_days: count,
  /** Null when an average is missing, or when the first is zero and the second is not. */
  change_pct: value,
  direction: health,
});

export const comparisonOutputSchema = z.object({
  period_a: period,
  period_b: period,
  recovery: changeSchema,
  sleep: z.object({
    period_a_avg_hours: value,
    period_a_measured_days: count,
    period_b_avg_hours: value,
    period_b_measured_days: count,
    change_pct: value,
    direction: health,
  }),
  strain: changeSchema.extend({
    direction: z.enum(["increased", "decreased", "unchanged"]).nullable(),
  }),
  warnings: z.array(z.string()).optional(),
  data_quality: dataQualitySchema,
});

export type PeriodComparison = z.infer<typeof comparisonOutputSchema>;

/** Bounds as ISO 8601 dates or date-times, both days included. */
export interface ComparePeriodsParams {
  period_a_start: string;
  period_a_end: string;
  period_b_start: string;
  period_b_end: string;
}

const MAX_PERIOD_DAYS = 90;

/** A change of at most this many percent reads as none. */
const UNCHANGED_THRESHOLD = 5;

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

/**
 * The days a pair of bounds means. A time counts for its date as written, and
 * an end at exactly midnight closes the day before.
 *
 * @throws InvalidDateExpression if the end precedes the start or the period is too long
 */
function daysBetween(startBound: string, endBound: string, now: Date): DayRange {
  const start = resolveDateExpression(startBound, now).start.slice(0, 10);
  const until = resolveDateExpression(endBound, now).end;
  const atMidnight = /T00:00:00(\.0+)?(Z|[+-])/.test(until);
  const end = addDays(until.slice(0, 10), atMidnight ? -1 : 0);
  validateDateRange(`${start}T00:00:00.000Z`, `${end}T23:59:59.999Z`, MAX_PERIOD_DAYS);
  return { start, end };
}

// ---------------------------------------------------------------------------
// Change
// ---------------------------------------------------------------------------

type Move = "up" | "down" | "none";

interface Change {
  a: number | null;
  b: number | null;
  measured: { period_a_measured_days: number; period_b_measured_days: number };
  percent: number | null;
  move: Move | null;
}

function percentChange(before: number, after: number): number | null {
  if (before === 0) return after === 0 ? 0 : null;
  return ((after - before) / Math.abs(before)) * 100;
}

function changeOf(metric: DayMetric, periods: { a: DayHistory; b: DayHistory }): Change {
  const days = { a: daysInRange(periods.a), b: daysInRange(periods.b) };
  const a = averageOf(days.a, metric);
  const b = averageOf(days.b, metric);
  const measured = {
    period_a_measured_days: measuredDays(days.a, metric),
    period_b_measured_days: measuredDays(days.b, metric),
  };
  if (a === null || b === null) return { a, b, measured, percent: null, move: null };
  const percent = percentChange(a, b);
  const small = percent !== null && Math.abs(percent) <= UNCHANGED_THRESHOLD;
  return { a, b, measured, percent, move: small ? "none" : b > a ? "up" : "down" };
}

const HEALTH = { up: "improved", down: "declined", none: "unchanged" } as const;
/** More strain is neither better nor worse. */
const LOAD = { up: "increased", down: "decreased", none: "unchanged" } as const;

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Compare two periods of up to 90 days.
 *
 * @throws InvalidDateExpression if a period is invalid or the two overlap
 */
export async function comparePeriods(
  client: WhoopClient,
  params: ComparePeriodsParams,
  now: Date = new Date()
): Promise<PeriodComparison> {
  const rangeA = daysBetween(params.period_a_start, params.period_a_end, now);
  const rangeB = daysBetween(params.period_b_start, params.period_b_end, now);
  if (rangeA.start <= rangeB.end && rangeB.start <= rangeA.end) {
    throw new InvalidDateExpression(
      "Periods overlap. Provide two non-overlapping time ranges for comparison."
    );
  }

  const load = (range: DayRange): Promise<DayHistory> =>
    loadDayHistory(client, { rangeFor: () => range, sources: ["recovery"] }, now);
  const [a, b] = await Promise.all([load(rangeA), load(rangeB)]);

  const lengthOf = ({ start, end }: DayRange): number => daysFrom(start, end) + 1;
  const recovery = changeOf("recovery_score", { a, b });
  const sleep = changeOf("asleep_hours", { a, b });
  const strain = changeOf("day_strain", { a, b });
  return {
    period_a: { ...rangeA, days: lengthOf(rangeA) },
    period_b: { ...rangeB, days: lengthOf(rangeB) },
    recovery: {
      period_a_avg: recovery.a,
      period_b_avg: recovery.b,
      ...recovery.measured,
      change_pct: recovery.percent,
      direction: recovery.move && HEALTH[recovery.move],
    },
    sleep: {
      period_a_avg_hours: sleep.a,
      period_b_avg_hours: sleep.b,
      ...sleep.measured,
      change_pct: sleep.percent,
      direction: sleep.move && HEALTH[sleep.move],
    },
    strain: {
      period_a_avg: strain.a,
      period_b_avg: strain.b,
      ...strain.measured,
      change_pct: strain.percent,
      direction: strain.move && LOAD[strain.move],
    },
    ...jointEvidence({ period_a: a, period_b: b }, "compare-periods-2"),
  };
}
