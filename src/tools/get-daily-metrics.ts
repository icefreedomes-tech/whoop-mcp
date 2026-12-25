/**
 * Tool: get_daily_metrics
 *
 * One row per day with every daily metric WHOOP exposes (recovery, sleep, day
 * strain, energy, heart rate, steps, naps and workouts), each judged against
 * your own previous 30 days.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
import {
  addDays,
  dataQualitySchema,
  DISCLAIMER,
  observedPeriod,
  warningsOf,
} from "./analytics-utils.js";
import { isCurrentCycle } from "./daily-rows.js";
import {
  DAY_RULE,
  daysSince,
  lastDays,
  loadDayHistory,
  onePerDate,
  OWN_STATISTICS,
} from "./day-history.js";
import { dayValuesSchema, round, settledValue, type DayValues } from "./day-values.js";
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
  warnings: z.array(z.string()).optional(),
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

/** Value used for norms; calibrating recoveries are excluded. */
function normValue(row: DayValues, metric: NormMetric): number | null {
  const isRecoveryMetric =
    metric === "recovery_score" ||
    metric === "hrv_rmssd_milli" ||
    metric === "resting_heart_rate" ||
    metric === "spo2_pct" ||
    metric === "skin_temp_celsius";
  if (isRecoveryMetric && row.user_calibrating) return null;
  return settledValue(row, metric);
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
  const history = await loadDayHistory(
    client,
    {
      rangeFor: (localNow) => (start ? daysSince(start, days, localNow) : lastDays(localNow, days)),
      sources: ["recovery", "workout"],
      daysBefore: NORM_WINDOW_DAYS,
    },
    now
  );
  const { range, today, sources } = history;
  const allRows = history.days.map((day) => day.values);
  const normRows = onePerDate(history.days).map((day) => day.values);
  const rows = allRows
    .filter((row) => row.date >= range.start && row.date <= range.end)
    .map((row) => flagRow(row, normRows));

  // An open physiological cycle can cross midnight before WHOOP records another sleep.
  // Treat old, never-closed records as stale rather than assuming permanent freshness.
  const latest = history.days[0];
  const active =
    !start && latest?.cycle && latest.cycle.end == null && isCurrentCycle(latest.cycle, now)
      ? latest.values
      : undefined;
  if (
    !start &&
    !active &&
    allRows.length &&
    !allRows.some((row) => row.date === today) &&
    sources.cycle?.status === "available"
  ) {
    sources.cycle.status = "stale";
  }

  return {
    period: { ...range, days: rows.length },
    days: rows,
    current_cycle:
      active && !rows.some((row) => row.cycle_id === active.cycle_id)
        ? flagRow(active, normRows)
        : null,
    norms: Object.fromEntries(
      NORM_METRICS.map((metric) => [metric, normFor(normRows, range.end, metric)])
    ) as DailyMetrics["norms"],
    method: METHOD,
    truncated: Object.values(sources).some((quality) => quality.truncated),
    ...warningsOf(sources),
    disclaimer: DISCLAIMER,
    data_quality: {
      evaluated_at: now.toISOString(),
      requested_period: range,
      observed_period: observedPeriod(rows.map((row) => row.date)),
      sources,
      method_version: "daily-metrics-4",
      limitations: [
        "Null activity counts mean the corresponding source was incomplete or unavailable, not zero.",
        "Open cycles report observed totals so far; step and strain comparisons use completed cycles only.",
        "The returned row count is the observed count, not the number of requested calendar days.",
        "For a default date range, current_cycle contains a recent open cycle (started within 48 hours) only when it falls outside the days table. Its date is not shifted or counted twice.",
        "Norms cover the 30 days before the last day of the period, which is never part of its own norm. A day with two WHOOP cycles counts once, by the longer sleep.",
        "Source counts include baseline and boundary padding.",
        DAY_RULE,
        OWN_STATISTICS,
      ],
    },
  };
}
