/**
 * Tool: get_weekly_summary
 *
 * Averages, totals and the recovery trend of seven local days. Every figure is
 * taken from the days get_daily_metrics shows, so the two cannot disagree.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
import { addDays, dataQualitySchema, type SourceQuality } from "./analytics-utils.js";
import type { WorkoutRecord } from "./daily-rows.js";
import { resolveDateExpression } from "./date-utils.js";
import {
  averageOf,
  daysInRange,
  loadDayHistory,
  measuredDays,
  MIN_TREND_DAYS,
  pointsOf,
  regressionOf,
  trendEvidence,
  workoutsInRange,
  type DayRange,
  type HistoryDay,
} from "./day-history.js";
import { mean, trendDirection } from "./stats-utils.js";

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

/** Null when no day of the week has the measurement. */
const value = z.number().finite().nullable();
const count = z.number().int();

export const weeklySummaryOutputSchema = z.object({
  week_start: z.string(),
  week_end: z.string(),
  recovery: z.object({
    average_score: value,
    min_score: value,
    max_score: value,
    average_hrv: value,
    average_rhr: value,
    trend: z.enum(["improving", "declining", "stable"]).nullable(),
  }),
  sleep: z.object({
    average_duration_hours: value,
    average_time_in_bed_hours: value,
    average_performance_pct: value,
    average_efficiency_pct: value,
  }),
  workouts: z.object({
    count: z.number().int().nullable(),
    /** Workouts with a score, the only ones the figures below rest on. */
    scored_count: z.number().int().nullable(),
    /** Strain is not a linear scale, so strains are never added up. */
    average_strain: value,
    max_strain: value,
    /** Null when there were workouts and none has a score. */
    total_calories_kj: value,
    /** False while any workout has no score. */
    totals_complete: z.boolean().nullable(),
    sport_breakdown: z.record(z.string(), z.number().int()).nullable(),
  }),
  strain: z.object({ average_daily_strain: value, max_daily_strain: value }),
  /** On how many days each average rests. */
  measured_days: z.object({
    recovery: count,
    hrv: count,
    rhr: count,
    sleep_duration: count,
    time_in_bed: count,
    sleep_performance: count,
    sleep_efficiency: count,
    strain: count,
  }),
  warnings: z.array(z.string()).optional(),
  data_quality: dataQualitySchema,
});

export type WeeklySummary = z.infer<typeof weeklySummaryOutputSchema>;

export interface WeeklySummaryParams {
  /** First of the seven days, a date or an expression. Defaults to this week's Monday. */
  week_start?: string;
}

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

function weekFrom(expression: string, localNow: Date): DayRange {
  const start = resolveDateExpression(expression, localNow).start.slice(0, 10);
  return { start, end: addDays(start, 6) };
}

function summarizeRecovery(days: HistoryDay[]): WeeklySummary["recovery"] {
  const points = pointsOf(days, "recovery_score");
  const scores = points.map((point) => point.value);
  const { slope, r2 } = regressionOf(points);
  return {
    average_score: averageOf(days, "recovery_score"),
    min_score: scores.length ? Math.min(...scores) : null,
    max_score: scores.length ? Math.max(...scores) : null,
    average_hrv: averageOf(days, "hrv_rmssd_milli"),
    average_rhr: averageOf(days, "resting_heart_rate"),
    trend: scores.length >= MIN_TREND_DAYS ? trendDirection(slope, r2) : null,
  };
}

/** Every workout counts; the figures rest on those with a score and say if any is missing. */
function summarizeWorkouts(workouts: WorkoutRecord[]): WeeklySummary["workouts"] {
  const sports: Record<string, number> = {};
  for (const { sport_name } of workouts) sports[sport_name] = (sports[sport_name] ?? 0) + 1;
  const scores = workouts.flatMap(({ score_state, score }) =>
    score_state === "SCORED" && score ? [score] : []
  );
  const strains = scores.map((score) => score.strain);
  const unmeasured = workouts.length > 0 && scores.length === 0;
  return {
    count: workouts.length,
    scored_count: scores.length,
    average_strain: strains.length ? mean(strains) : null,
    max_strain: strains.length ? Math.max(...strains) : null,
    total_calories_kj: unmeasured
      ? null
      : scores.reduce((total, score) => total + score.kilojoule, 0),
    totals_complete: scores.length === workouts.length,
    sport_breakdown: sports,
  };
}

function countMeasured(days: HistoryDay[]): WeeklySummary["measured_days"] {
  return {
    recovery: measuredDays(days, "recovery_score"),
    hrv: measuredDays(days, "hrv_rmssd_milli"),
    rhr: measuredDays(days, "resting_heart_rate"),
    sleep_duration: measuredDays(days, "asleep_hours"),
    time_in_bed: measuredDays(days, "time_in_bed_hours"),
    sleep_performance: measuredDays(days, "sleep_performance_pct"),
    sleep_efficiency: measuredDays(days, "sleep_efficiency_pct"),
    strain: measuredDays(days, "day_strain"),
  };
}

/** Whether every record of the week was read, so that none means zero. */
function readWhole(quality: SourceQuality | undefined): boolean {
  if (!quality) return false;
  const onlyMissingScore =
    quality.status === "invalid" &&
    quality.records_fetched > 0 &&
    (quality.exclusions["invalid_score"] ?? 0) > 0;
  return (
    quality.status !== "fetch_failed" &&
    (quality.status !== "invalid" || onlyMissingScore) &&
    !quality.truncated &&
    !quality.exclusions["invalid"]
  );
}

const UNKNOWN_WORKOUTS: WeeklySummary["workouts"] = {
  count: null,
  scored_count: null,
  average_strain: null,
  max_strain: null,
  total_calories_kj: null,
  totals_complete: null,
  sport_breakdown: null,
};

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/** Summarize the seven days from `week_start` on. */
export async function getWeeklySummary(
  client: WhoopClient,
  { week_start = "this week" }: WeeklySummaryParams,
  now: Date = new Date()
): Promise<WeeklySummary> {
  const history = await loadDayHistory(
    client,
    {
      rangeFor: (localNow) => weekFrom(week_start, localNow),
      sources: ["recovery", "workout"],
    },
    now
  );
  const days = daysInRange(history);
  const strains = pointsOf(days, "day_strain").map((point) => point.value);
  const support = trendEvidence(history, "weekly-summary-3");
  const workoutsRead = readWhole(support.data_quality.sources["workout"]);

  return {
    week_start: history.range.start,
    week_end: history.range.end,
    recovery: summarizeRecovery(days),
    sleep: {
      average_duration_hours: averageOf(days, "asleep_hours"),
      average_time_in_bed_hours: averageOf(days, "time_in_bed_hours"),
      average_performance_pct: averageOf(days, "sleep_performance_pct"),
      average_efficiency_pct: averageOf(days, "sleep_efficiency_pct"),
    },
    workouts: workoutsRead ? summarizeWorkouts(workoutsInRange(history)) : UNKNOWN_WORKOUTS,
    strain: {
      average_daily_strain: averageOf(days, "day_strain"),
      max_daily_strain: strains.length ? Math.max(...strains) : null,
    },
    measured_days: countMeasured(days),
    ...support,
  };
}
