/**
 * Tool: get_daily_metrics
 *
 * One row per day with every daily metric WHOOP exposes (recovery, sleep, day
 * strain, energy, heart rate, steps, naps and workouts), each judged against
 * your own previous 30 days.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
import { WhoopNetworkError } from "../api/client.js";
import {
  ENDPOINT_CYCLE,
  ENDPOINT_RECOVERY,
  ENDPOINT_SLEEP,
  ENDPOINT_WORKOUT,
} from "../api/endpoints.js";
import {
  cycleRecordSchema,
  recoveryRecordSchema,
  sleepRecordSchema,
  workoutRecordSchema,
} from "../api/record-schemas.js";
import {
  DAY_MS,
  DISCLAIMER,
  loadAnalyticsSource,
  localDay,
  dataQualitySchema,
  finishQuality,
  observedPeriod,
} from "./analytics-utils.js";
import { resolveDateExpression } from "./date-utils.js";
import { joinByCycle } from "./daily-rows.js";
import { completeSource, dayValues, dayValuesSchema, round, type DayValues } from "./day-values.js";
import { mean, standardDeviation } from "./stats-utils.js";

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

export const dailyMetricsInputSchema = z.object({
  days: z
    .number()
    .int()
    .min(1)
    .max(90)
    .optional()
    .describe("Number of days to return. Default: 14. Max: 90."),
  start: z
    .string()
    .max(100)
    .optional()
    .describe(
      'First day to return (ISO date or expression such as "last month"). Without it, the table ends today.'
    ),
});

/** Metrics judged against the personal 30-day norm. */
export const NORM_METRICS = [
  "recovery_score",
  "hrv_rmssd_milli",
  "resting_heart_rate",
  "spo2_pct",
  "skin_temp_celsius",
  "respiratory_rate",
  "asleep_hours",
  "day_strain",
  "steps",
] as const;
const normMetricSchema = z.enum(NORM_METRICS);
type NormMetric = z.infer<typeof normMetricSchema>;

const normSchema = z.object({
  mean: z.number().finite(),
  sd: z.number().finite(),
  low: z.number().finite(),
  high: z.number().finite(),
  samples: z.number().int(),
});

export const dailyRowSchema = dayValuesSchema.extend({
  out_of_norm: z.partialRecord(normMetricSchema, z.enum(["high", "low"])),
});

export const dailyMetricsOutputSchema = z.object({
  period: z.object({ start: z.string(), end: z.string(), days: z.number().int() }),
  days: z.array(dailyRowSchema),
  current_cycle: dailyRowSchema.nullable(),
  norms: z.record(normMetricSchema, normSchema.nullable()),
  method: z.string(),
  truncated: z.boolean(),
  disclaimer: z.string(),
  data_quality: dataQualitySchema,
});

export type DailyRow = z.infer<typeof dailyRowSchema>;
export type DailyMetrics = z.infer<typeof dailyMetricsOutputSchema>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DEFAULT_DAYS = 14;
const NORM_WINDOW_DAYS = 30;
const NORM_MIN_SAMPLES = 14;
const NORM_SD_MULTIPLE = 2;

const METHOD =
  `Rows are WHOOP cycles labelled with the local day you woke up. A metric is "high" or ` +
  `"low" when it falls outside mean \u00B1 ${NORM_SD_MULTIPLE} SD of the previous ` +
  `${NORM_WINDOW_DAYS} days, given at least ${NORM_MIN_SAMPLES} of them; calibrating ` +
  `recoveries are left out of norms. This is the server's rule, not WHOOP's Health Monitor.`;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Value used for norms; calibrating recoveries are excluded. */
function normValue(row: DayValues, metric: NormMetric): number | null {
  const isRecoveryMetric =
    metric === "recovery_score" ||
    metric === "hrv_rmssd_milli" ||
    metric === "resting_heart_rate" ||
    metric === "spo2_pct" ||
    metric === "skin_temp_celsius";
  if (isRecoveryMetric && row.user_calibrating) return null;
  if (!row.cycle_complete && (metric === "steps" || metric === "day_strain")) return null;
  return row[metric];
}

function normFor(
  rows: DayValues[],
  date: string,
  metric: NormMetric
): z.infer<typeof normSchema> | null {
  const from = addDays(date, -NORM_WINDOW_DAYS);
  const values = rows
    .filter((row) => row.date >= from && row.date < date)
    .map((row) => normValue(row, metric))
    .filter((entry): entry is number => entry !== null);
  if (values.length < NORM_MIN_SAMPLES) return null;
  const average = mean(values);
  const sd = standardDeviation(values);
  return {
    mean: round(average),
    sd: round(sd),
    low: round(average - NORM_SD_MULTIPLE * sd),
    high: round(average + NORM_SD_MULTIPLE * sd),
    samples: values.length,
  };
}

function flagRow(row: DayValues, allRows: DayValues[]): DailyRow {
  const outOfNorm: DailyRow["out_of_norm"] = {};
  for (const metric of NORM_METRICS) {
    const current = normValue(row, metric);
    const norm = current === null ? null : normFor(allRows, row.date, metric);
    if (current === null || !norm) continue;
    if (current < norm.low) outOfNorm[metric] = "low";
    else if (current > norm.high) outOfNorm[metric] = "high";
  }
  return { ...row, out_of_norm: outOfNorm };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Every daily WHOOP metric for a date range, with personal-norm flags.
 */
export async function getDailyMetrics(
  client: WhoopClient,
  params: z.infer<typeof dailyMetricsInputSchema> = {},
  now: Date = new Date()
): Promise<DailyMetrics> {
  const { days = DEFAULT_DAYS, start } = dailyMetricsInputSchema.parse(params);
  const requestedStart = start ? resolveDateExpression(start, now).start.slice(0, 10) : undefined;

  // Fetch the norm window and two days of padding for timezones and evening
  // bedtimes, in addition to the rows themselves.
  const firstDay =
    requestedStart ?? new Date(now.getTime() - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  const period = {
    start: new Date(
      Date.parse(`${firstDay}T00:00:00Z`) - (NORM_WINDOW_DAYS + 2) * DAY_MS
    ).toISOString(),
    end: new Date(
      Math.min(now.getTime(), Date.parse(`${addDays(firstDay, days + 2)}T00:00:00Z`))
    ).toISOString(),
  };
  const [cycles, sleeps, recoveries, workouts] = await Promise.all([
    loadAnalyticsSource(client, ENDPOINT_CYCLE, period, cycleRecordSchema),
    loadAnalyticsSource(client, ENDPOINT_SLEEP, period, sleepRecordSchema),
    loadAnalyticsSource(client, ENDPOINT_RECOVERY, period, recoveryRecordSchema),
    loadAnalyticsSource(client, ENDPOINT_WORKOUT, period, workoutRecordSchema),
  ]);
  if (cycles.quality.status === "fetch_failed")
    throw new WhoopNetworkError("Cycle source unavailable");

  const sources = {
    cycle: cycles.quality,
    sleep: sleeps.quality,
    recovery: recoveries.quality,
    workout: workouts.quality,
  };
  finishQuality(sources.cycle, cycles.records);
  finishQuality(sources.sleep, sleeps.records);
  finishQuality(sources.recovery, recoveries.records);
  finishQuality(sources.workout, workouts.records);
  const completeness = {
    sleep: completeSource(sources.sleep),
    workout: completeSource(sources.workout),
  };

  const allRows = joinByCycle(
    cycles.records,
    sleeps.records,
    recoveries.records,
    workouts.records,
    now
  ).map((day) => dayValues(day, completeness));

  const latestCycle = [...cycles.records].sort(
    (a, b) => Date.parse(b.start) - Date.parse(a.start)
  )[0];
  const today = localDay(now.toISOString(), latestCycle?.timezone_offset ?? "Z");
  const rangeStart = requestedStart ?? addDays(today, -(days - 1));
  const rangeEnd = requestedStart ? [addDays(requestedStart, days - 1), today].sort()[0]! : today;
  // An open physiological cycle can cross midnight before WHOOP records another sleep.
  // Treat old, never-closed records as stale rather than assuming permanent freshness.
  const activeCycle =
    !requestedStart &&
    latestCycle &&
    latestCycle.end == null &&
    now.getTime() >= Date.parse(latestCycle.start) &&
    now.getTime() - Date.parse(latestCycle.start) <= 2 * DAY_MS
      ? allRows.find((row) => row.cycle_id === latestCycle.id)
      : undefined;
  if (
    !requestedStart &&
    !activeCycle &&
    allRows.length &&
    !allRows.some((row) => row.date === today) &&
    sources.cycle.status === "available"
  ) {
    sources.cycle.status = "stale";
  }

  const rows = allRows
    .filter((row) => row.date >= rangeStart && row.date <= rangeEnd)
    .map((row) => flagRow(row, allRows));
  const currentCycle =
    activeCycle && !rows.some((row) => row.cycle_id === activeCycle.cycle_id)
      ? flagRow(activeCycle, allRows)
      : null;

  const normDate = rows[0] ? addDays(rows[0].date, 1) : addDays(rangeEnd, 1);
  const norms = Object.fromEntries(
    NORM_METRICS.map((metric) => [metric, normFor(allRows, normDate, metric)])
  ) as DailyMetrics["norms"];

  return {
    period: { start: rangeStart, end: rangeEnd, days: rows.length },
    days: rows,
    current_cycle: currentCycle,
    norms,
    method: METHOD,
    truncated: [cycles, sleeps, recoveries, workouts].some((source) => source.quality.truncated),
    disclaimer: DISCLAIMER,
    data_quality: {
      evaluated_at: now.toISOString(),
      requested_period: { start: rangeStart, end: rangeEnd },
      observed_period: observedPeriod(rows.map((row) => row.date)),
      sources,
      method_version: "daily-metrics-3",
      limitations: [
        "Null activity counts mean the corresponding source was incomplete or unavailable, not zero.",
        "Open cycles report observed totals so far; step and strain comparisons use completed cycles only.",
        "The returned row count is the observed count, not the number of requested calendar days.",
        "For a default date range, current_cycle contains a recent open cycle (started within 48 hours) only when it falls outside the days table. Its date is not shifted or counted twice.",
        "Source counts include baseline and boundary padding; latest recorded cycle offset defines today (UTC if absent).",
      ],
    },
  };
}
