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
import { round, type DayMetric } from "./day-values.js";
import { exceeds } from "./stats-utils.js";

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

/** Null when no day of the period has the measurement. */
const value = z.number().finite().nullable();
/** Days of the period on which the metric was measured, so on how many the average rests. */
const count = z.number().int();
const period = z.object({ start: z.string(), end: z.string(), days: z.number().int() });
const health = z.enum(["improved", "declined", "unchanged"]).nullable();

const averagesSchema = z.object({
  period_a_avg: value,
  period_a_measured_days: count,
  period_b_avg: value,
  period_b_measured_days: count,
});

export const comparisonOutputSchema = z.object({
  period_a: period,
  period_b: period,
  recovery: averagesSchema.extend({
    /** Null when an average is missing, or when the first is zero and the second is not. */
    change_pct: value,
    direction: health,
  }),
  sleep: z.object({
    period_a_avg_hours: value,
    period_a_measured_days: count,
    period_b_avg_hours: value,
    period_b_measured_days: count,
    change_pct: value,
    direction: health,
  }),
  strain: averagesSchema.extend({
    /** WHOOP strain is not a linear scale, so its change is in points, never in percent. */
    change_points: value,
    direction: z.enum(["increased", "decreased", "unchanged"]).nullable(),
  }),
  warnings: z.array(z.string()).optional(),
  data_quality: dataQualitySchema,
});

export type PeriodComparison = z.infer<typeof comparisonOutputSchema>;

/** Bounds as ISO 8601 dates or date-times, both days included; see daysBetween for midnight. */
export interface ComparePeriodsParams {
  period_a_start: string;
  period_a_end: string;
  period_b_start: string;
  period_b_end: string;
}

const MAX_PERIOD_DAYS = 90;

/** A change of recovery or sleep of at most this many percent reads as none. */
const UNCHANGED_THRESHOLD = 5;

const EXTENDS_PAST_TODAY =
  "Requested period extends past today; future days have no measurements and averages use only observed days.";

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

interface Averages {
  a: number | null;
  b: number | null;
  measured: { period_a_measured_days: number; period_b_measured_days: number };
}

function averagesOf(metric: DayMetric, periods: { a: DayHistory; b: DayHistory }): Averages {
  const days = { a: daysInRange(periods.a), b: daysInRange(periods.b) };
  return {
    a: averageOf(days.a, metric),
    b: averageOf(days.b, metric),
    measured: {
      period_a_measured_days: measuredDays(days.a, metric),
      period_b_measured_days: measuredDays(days.b, metric),
    },
  };
}

function percentChange(before: number, after: number): number | null {
  if (before === 0) return after === 0 ? 0 : null;
  return ((after - before) / Math.abs(before)) * 100;
}

/** Recovery and sleep: more is better, and a small change reads as none. */
function healthChange({
  a,
  b,
}: Averages): Pick<PeriodComparison["recovery"], "change_pct" | "direction"> {
  if (a === null || b === null) return { change_pct: null, direction: null };
  const change_pct = percentChange(a, b);
  const small = change_pct !== null && !exceeds(Math.abs(change_pct), UNCHANGED_THRESHOLD);
  return { change_pct, direction: small ? "unchanged" : b > a ? "improved" : "declined" };
}

/** Strain: more is neither better nor worse, and the direction is that of the points shown. */
function strainChange({
  a,
  b,
}: Averages): Pick<PeriodComparison["strain"], "change_points" | "direction"> {
  if (a === null || b === null) return { change_points: null, direction: null };
  const change_points = round(b - a) || 0; // a tiny fall rounds to -0
  const direction = change_points > 0 ? "increased" : change_points < 0 ? "decreased" : "unchanged";
  return { change_points, direction };
}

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
  const recovery = averagesOf("recovery_score", { a, b });
  const sleep = averagesOf("asleep_hours", { a, b });
  const strain = averagesOf("day_strain", { a, b });
  const evidence = jointEvidence({ period_a: a, period_b: b }, "compare-periods-2");
  if (rangeA.end > a.today || rangeB.end > b.today) {
    evidence.data_quality.limitations.push(EXTENDS_PAST_TODAY);
  }
  return {
    period_a: { ...rangeA, days: lengthOf(rangeA) },
    period_b: { ...rangeB, days: lengthOf(rangeB) },
    recovery: {
      period_a_avg: recovery.a,
      period_b_avg: recovery.b,
      ...recovery.measured,
      ...healthChange(recovery),
    },
    sleep: {
      period_a_avg_hours: sleep.a,
      period_b_avg_hours: sleep.b,
      ...sleep.measured,
      ...healthChange(sleep),
    },
    strain: {
      period_a_avg: strain.a,
      period_b_avg: strain.b,
      ...strain.measured,
      ...strainChange(strain),
    },
    ...evidence,
  };
}
