/**
 * Tool: get_baselines
 *
 * Personal distributions of five metrics over the days before today, the days
 * and values being those of get_daily_metrics, and where the latest value lies.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
import {
  addDays,
  dataQualitySchema,
  DISCLAIMER,
  exclude,
  periodSchema,
} from "./analytics-utils.js";
import {
  daysInRange,
  evidence,
  lastDays,
  loadDayHistory,
  pointsOf,
  type DayHistory,
  type DayPoint,
} from "./day-history.js";
import type { DayMetric } from "./day-values.js";
import { mean, median, percentile, standardDeviation } from "./stats-utils.js";

export const baselinesInputSchema = z.strictObject({
  baseline_days: z.number().int().min(14).max(180).optional(),
});
const metricNameSchema = z.enum([
  "hrv",
  "rhr",
  "respiratory_rate",
  "sleep_hours",
  "recovery_score",
]);
const bandSchema = z.object({
  sample_size: z.number().int(),
  mean: z.number(),
  median: z.number(),
  std_dev: z.number(),
  p10: z.number(),
  p25: z.number(),
  p50: z.number(),
  p75: z.number(),
  p90: z.number(),
  /** The newest measurement, today's or an earlier one: see its date. */
  latest: z.number().nullable(),
  latest_date: z.string().nullable(),
  /** Its place among the other days of the baseline. */
  latest_percentile: z.number().nullable(),
  constant_baseline: z.boolean(),
});
export const baselinesOutputSchema = z.object({
  /** The days the baselines were asked for, measured or not. */
  period: periodSchema,
  metrics: z.record(metricNameSchema, bandSchema.nullable()),
  metric_status: z.record(
    metricNameSchema,
    z.object({
      status: z.enum(["available", "insufficient_data"]),
      sample_size: z.number().int(),
      unit: z.string(),
    })
  ),
  data_quality: dataQualitySchema,
  truncated: z.boolean(),
  warnings: z.array(z.string()).optional(),
  disclaimer: z.string(),
});
export type BaselineReport = z.infer<typeof baselinesOutputSchema>;
type Metric = z.infer<typeof metricNameSchema>;
type Band = z.infer<typeof bandSchema>;

const DEFAULT_BASELINE_DAYS = 30;
const MIN_SAMPLES = 14;

/** The daily figure behind each metric; WHOOP still learns while it calibrates recovery. */
const METRICS: Record<Metric, { value: DayMetric; unit: string; calibrated: boolean }> = {
  hrv: { value: "hrv_rmssd_milli", unit: "ms", calibrated: true },
  rhr: { value: "resting_heart_rate", unit: "bpm", calibrated: true },
  respiratory_rate: { value: "respiratory_rate", unit: "breaths/min", calibrated: false },
  sleep_hours: { value: "asleep_hours", unit: "hours", calibrated: false },
  recovery_score: { value: "recovery_score", unit: "%", calibrated: true },
};

interface Observations {
  latest: DayPoint | undefined;
  /** The days before today, the same as in the norms of get_daily_metrics. */
  baseline: DayPoint[];
}

function observationsOf(metric: Metric, history: DayHistory): Observations {
  const { value, calibrated } = METRICS[metric];
  const days = daysInRange(history).filter((day) => !(calibrated && day.values.user_calibrating));
  const points = pointsOf(days, value);
  return {
    latest: points.at(-1),
    baseline: points.filter((point) => point.date < history.today),
  };
}

/** Share of the values below this one, equal values counted half; null among none. */
function midrankPercentile(values: number[], value: number): number | null {
  if (!values.length) return null;
  const below = values.filter((other) => other < value).length;
  const equal = values.filter((other) => other === value).length;
  return (100 * (below + 0.5 * equal)) / values.length;
}

function bandOf({ latest, baseline }: Observations): Band | null {
  if (baseline.length < MIN_SAMPLES) return null;
  const values = baseline.map((point) => point.value);
  const others = baseline.filter((point) => point.date !== latest?.date);
  return {
    sample_size: values.length,
    mean: mean(values),
    median: median(values),
    std_dev: standardDeviation(values),
    p10: percentile(values, 10),
    p25: percentile(values, 25),
    p50: percentile(values, 50),
    p75: percentile(values, 75),
    p90: percentile(values, 90),
    latest: latest?.value ?? null,
    latest_date: latest?.date ?? null,
    latest_percentile: latest
      ? midrankPercentile(
          others.map((point) => point.value),
          latest.value
        )
      : null,
    constant_baseline: standardDeviation(values) === 0,
  };
}

/** What the bands rest on, calibrating recoveries left out. */
function baselineEvidence(history: DayHistory, truncated: boolean): ReturnType<typeof evidence> {
  const { data_quality, ...rest } = evidence(history, "baselines-3");
  const calibrating = daysInRange(history).filter((day) => day.values.user_calibrating).length;
  const recovery = data_quality.sources.recovery;
  if (recovery && calibrating) {
    exclude(recovery, "calibrating", calibrating);
    recovery.records_used -= calibrating;
    if (!recovery.records_used) recovery.status = "calibrating";
  }
  const limitations = [
    ...data_quality.limitations,
    "Descriptive personal distributions, not population norms or diagnosis.",
    "Each baseline covers the days before today, like the norms of get_daily_metrics. While today has no value, the newest observation is one of those days and is compared with the others.",
    ...(truncated ? ["Partial history: upstream pagination limit reached."] : []),
  ];
  return { ...rest, data_quality: { ...data_quality, limitations } };
}

function byMetric<T>(build: (metric: Metric) => T): Record<Metric, T> {
  return Object.fromEntries(
    metricNameSchema.options.map((metric) => [metric, build(metric)])
  ) as Record<Metric, T>;
}

/**
 * Distributions over the given number of days before today.
 *
 * @throws WHOOP's error when neither cycles nor sleeps can be read
 */
export async function getBaselines(
  client: WhoopClient,
  params: z.infer<typeof baselinesInputSchema> = {},
  now: Date = new Date()
): Promise<BaselineReport> {
  const { baseline_days = DEFAULT_BASELINE_DAYS } = baselinesInputSchema.parse(params);
  const history = await loadDayHistory(
    client,
    // Today brings the latest observation and is not part of its own baseline.
    { rangeFor: (localNow) => lastDays(localNow, baseline_days + 1), sources: ["recovery"] },
    now
  );
  const observations = byMetric((metric) => observationsOf(metric, history));
  const truncated = Object.values(history.sources).some((quality) => quality.truncated);
  return {
    // The days asked about: the first and the last measured one would be dates of single values.
    period: { start: history.range.start, end: addDays(history.today, -1) },
    metrics: byMetric((metric) => bandOf(observations[metric])),
    metric_status: byMetric((metric) => ({
      status:
        observations[metric].baseline.length >= MIN_SAMPLES ? "available" : "insufficient_data",
      sample_size: observations[metric].baseline.length,
      unit: METRICS[metric].unit,
    })),
    truncated,
    disclaimer: DISCLAIMER,
    ...baselineEvidence(history, truncated),
  };
}
