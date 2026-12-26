/**
 * Tool: get_trend
 *
 * One metric over the last local days: its values, how it varies, which way it
 * moves (linear regression) and which days stand out. The values are those
 * get_daily_metrics shows for the same days.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
import { dataQualitySchema, daysFrom } from "./analytics-utils.js";
import {
  daysInRange,
  lastDays,
  loadDayHistory,
  MIN_TREND_DAYS,
  pointsOf,
  regressionOf,
  trendEvidence,
  type DayPoint,
  type DaySource,
} from "./day-history.js";
import type { DayMetric } from "./day-values.js";
import {
  detectAnomalies,
  exceeds,
  mean,
  median,
  standardDeviation,
  trendDirection,
} from "./stats-utils.js";

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

const number = z.number().finite();

export const trendOutputSchema = z.object({
  metric: z.string(),
  period: z.object({ start: z.string(), end: z.string(), days: z.number().int() }),
  status: z.enum(["available", "insufficient_data"]),
  /** On how many days the metric was measured, so on how many the statistics rest. */
  measured_days: z.number().int(),
  dates: z.array(z.string()),
  values: z.array(number),
  statistics: z
    .object({ mean: number, median: number, std_dev: number, min: number, max: number })
    .nullable(),
  trend: z
    .object({
      direction: z.enum(["improving", "declining", "stable", "rising", "falling"]),
      /** Change per day. */
      slope: number,
      confidence: z.enum(["high", "medium", "low"]),
    })
    .nullable(),
  anomalies: z.array(z.object({ date: z.string(), value: number, deviation_from_mean: number })),
  warnings: z.array(z.string()).optional(),
  data_quality: dataQualitySchema,
});

export type TrendAnalysis = z.infer<typeof trendOutputSchema>;
type Trend = NonNullable<TrendAnalysis["trend"]>;

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export type TrendMetric =
  | "recovery"
  | "hrv"
  | "rhr"
  | "spo2"
  | "skin_temp"
  | "respiratory_rate"
  | "sleep_duration"
  | "sleep_performance"
  | "strain"
  | "steps";

interface MetricRule {
  value: DayMetric;
  /** The collection that measures it. */
  source: DaySource;
  /** Whether a rise is good, bad, or neither. */
  polarity: "higher_better" | "lower_better" | "neutral";
}

const METRICS: Record<TrendMetric, MetricRule> = {
  recovery: { value: "recovery_score", source: "recovery", polarity: "higher_better" },
  hrv: { value: "hrv_rmssd_milli", source: "recovery", polarity: "higher_better" },
  rhr: { value: "resting_heart_rate", source: "recovery", polarity: "lower_better" },
  spo2: { value: "spo2_pct", source: "recovery", polarity: "higher_better" },
  // A shift either way from your usual skin temperature is the signal.
  skin_temp: { value: "skin_temp_celsius", source: "recovery", polarity: "neutral" },
  respiratory_rate: { value: "respiratory_rate", source: "sleep", polarity: "lower_better" },
  sleep_duration: { value: "asleep_hours", source: "sleep", polarity: "higher_better" },
  sleep_performance: {
    value: "sleep_performance_pct",
    source: "sleep",
    polarity: "higher_better",
  },
  strain: { value: "day_strain", source: "cycle", polarity: "neutral" },
  steps: { value: "steps", source: "cycle", polarity: "higher_better" },
};

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

function directionFor(
  polarity: MetricRule["polarity"],
  slope: number,
  r2: number
): Trend["direction"] {
  const raw = trendDirection(slope, r2);
  if (raw === "stable") return raw;
  const rising = raw === "improving";
  switch (polarity) {
    case "higher_better":
      return rising ? "improving" : "declining";
    case "lower_better":
      return rising ? "declining" : "improving";
    case "neutral":
      return rising ? "rising" : "falling";
  }
}

function confidenceFor(r2: number): Trend["confidence"] {
  if (exceeds(r2, 0.7)) return "high";
  if (exceeds(r2, 0.4)) return "medium";
  return "low";
}

/** What the points say; a trend only from as many days as the shared rule asks for. */
function analyze(
  points: DayPoint[],
  polarity: MetricRule["polarity"]
): Pick<TrendAnalysis, "status" | "statistics" | "trend" | "anomalies"> {
  // One value has no spread, and a deviation of zero would say that it never varies.
  if (points.length < 2)
    return { status: "insufficient_data", statistics: null, trend: null, anomalies: [] };
  const values = points.map((point) => point.value);
  const statistics = {
    mean: mean(values),
    median: median(values),
    std_dev: standardDeviation(values),
    min: Math.min(...values),
    max: Math.max(...values),
  };
  if (points.length < MIN_TREND_DAYS)
    return { status: "insufficient_data", statistics, trend: null, anomalies: [] };
  const { slope, r2 } = regressionOf(points);
  return {
    status: "available",
    statistics,
    trend: {
      direction: directionFor(polarity, slope, r2),
      slope,
      confidence: confidenceFor(r2),
    },
    anomalies: detectAnomalies(values).map(({ index, value, deviation }) => ({
      date: points[index]!.date,
      value,
      deviation_from_mean: deviation,
    })),
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export interface GetTrendParams {
  metric: TrendMetric;
  days?: number;
}

const DEFAULT_DAYS = 30;

const STATISTICS_RULE = "Statistics need two measured days: one value has no spread.";

/**
 * Analyze one metric over the last days, today included.
 *
 * @throws WHOOP's error when the collection that measures the metric cannot be read
 */
export async function getTrend(
  client: WhoopClient,
  { metric, days = DEFAULT_DAYS }: GetTrendParams,
  now: Date = new Date()
): Promise<TrendAnalysis> {
  const { value, source, polarity } = METRICS[metric];
  const history = await loadDayHistory(
    client,
    {
      rangeFor: (localNow) => lastDays(localNow, days),
      sources: [source],
      essential: source,
    },
    now
  );
  const points = pointsOf(daysInRange(history), value);
  const { data_quality, ...rest } = trendEvidence(history, "trend-3");

  return {
    metric,
    period: { ...history.range, days: daysFrom(history.range.start, history.range.end) + 1 },
    measured_days: points.length,
    dates: points.map((point) => point.date),
    values: points.map((point) => point.value),
    ...analyze(points, polarity),
    ...rest,
    data_quality: {
      ...data_quality,
      limitations: [...data_quality.limitations, STATISTICS_RULE],
    },
  };
}
