import { z } from "zod";
import {
  cycleRecordSchema,
  recoveryRecordSchema,
  sleepRecordSchema,
  workoutRecordSchema,
} from "../api/record-schemas.js";
import {
  AGGREGATE_RULE,
  withholdComparison,
  withholdSleepDebt,
  withholdTrend,
  withholdWeek,
} from "./aggregate-minimum.js";
import { dataQualitySchema, periodSchema } from "./analytics-utils.js";
import { comparisonOutputSchema } from "./compare-periods.js";
import { baselinesOutputSchema } from "./get-baselines.js";
import { calendarOutputSchema } from "./get-calendar.js";
import { todayOutputSchema } from "./get-today.js";
import { trendOutputSchema } from "./get-trend.js";
import { weeklySummaryOutputSchema } from "./get-weekly-summary.js";
import { sleepDebtOutputSchema } from "./get-sleep-debt.js";
import { dailyMetricsOutputSchema } from "./get-daily-metrics.js";

export { privacyModeSchema, type PrivacyMode } from "../privacy.js";
const number = z.number().finite();
const collection = <Schema extends z.ZodType>(
  record: Schema
): z.ZodObject<{
  records: z.ZodArray<Schema>;
  next_token: z.ZodOptional<z.ZodNullable<z.ZodString>>;
}> =>
  // WHOOP sends null on the last page, contrary to its docs' omitted field.
  z.object({ records: z.array(record), next_token: z.string().nullish() });
export const outputSchemas: Record<string, z.ZodObject> = {
  get_profile: z
    .object({ user_id: number, email: z.string(), first_name: z.string(), last_name: z.string() })
    .passthrough(),
  get_body_measurement: z
    .object({ height_meter: number, weight_kilogram: number, max_heart_rate: number })
    .passthrough(),
  get_recovery_collection: collection(recoveryRecordSchema).extend({
    warnings: z.array(z.string()).optional(),
  }),
  get_sleep_collection: collection(sleepRecordSchema),
  get_workout_collection: collection(workoutRecordSchema),
  get_cycle_collection: collection(cycleRecordSchema),
  get_sleep_by_id: sleepRecordSchema,
  get_workout_by_id: workoutRecordSchema,
  get_cycle_by_id: cycleRecordSchema,
  get_sleep_for_cycle: sleepRecordSchema,
  get_recovery_for_cycle: recoveryRecordSchema,
  get_activity_id_mapping: z.object({ v2_activity_id: z.uuid() }),
  get_weekly_summary: weeklySummaryOutputSchema,
  compare_periods: comparisonOutputSchema,
  get_trend: trendOutputSchema,
  get_today: todayOutputSchema,
  get_calendar: calendarOutputSchema,
  get_baselines: baselinesOutputSchema,
  get_sleep_debt: sleepDebtOutputSchema,
  get_daily_metrics: dailyMetricsOutputSchema,
};

const aggregateBand = z.object({
  sample_size: number,
  mean: number,
  median: number,
  std_dev: number,
  p10: number,
  p25: number,
  p50: number,
  p75: number,
  p90: number,
  constant_baseline: z.boolean(),
});
/** Limitations stay: they are fixed sentences about the method and tell nothing of the person. */
const aggregateQuality = dataQualitySchema.omit({ sources: true, observed_period: true }).extend({
  sources: z.record(
    z.string(),
    z.object({
      status: z.string(),
      records_fetched: number,
      records_used: number,
      exclusions: z.record(z.string(), number),
      truncated: z.boolean(),
    })
  ),
});
const aggregateWeek = weeklySummaryOutputSchema.extend({
  workouts: weeklySummaryOutputSchema.shape.workouts.omit({ sport_breakdown: true }),
  data_quality: aggregateQuality,
});
const aggregateComparison = comparisonOutputSchema.extend({ data_quality: aggregateQuality });
const aggregateTrend = trendOutputSchema
  .omit({ dates: true, values: true, anomalies: true })
  .extend({ data_quality: aggregateQuality });
const aggregateSleepDebt = sleepDebtOutputSchema
  .omit({ nights: true, standing_debt_hours: true, standing_debt_date: true, summary: true })
  .extend({ data_quality: aggregateQuality });
export const aggregateOutputSchemas: Record<string, z.ZodObject> = {
  get_weekly_summary: aggregateWeek,
  compare_periods: aggregateComparison,
  get_trend: aggregateTrend,
  get_baselines: baselinesOutputSchema.extend({
    metrics: z.record(
      z.enum(["hrv", "rhr", "respiratory_rate", "sleep_hours", "recovery_score"]),
      aggregateBand.nullable()
    ),
    data_quality: aggregateQuality,
  }),
  get_sleep_debt: aggregateSleepDebt,
};

/** What each tool holds back; get_baselines asks for fourteen days by itself. */
const WITHHOLD: Record<string, (answer: unknown) => Record<string, unknown>> = {
  get_weekly_summary: (answer) => withholdWeek(aggregateWeek.parse(answer)),
  compare_periods: (answer) => withholdComparison(aggregateComparison.parse(answer)),
  get_trend: (answer) => withholdTrend(aggregateTrend.parse(answer)),
  get_sleep_debt: (answer) => withholdSleepDebt(aggregateSleepDebt.parse(answer)),
};

/** An answer that fits its aggregate contract, cut down to what the mode may tell. */
export function projectAggregate(
  tool: string,
  data: Record<string, unknown>
): Record<string, unknown> {
  const projected = { ...(WITHHOLD[tool]?.(data) ?? data) };
  for (const key of ["period", "period_a", "period_b"]) {
    if (projected[key]) {
      const periodValue = periodSchema.passthrough().parse(projected[key]);
      projected[key] = {
        ...periodValue,
        start: periodValue.start.slice(0, 10),
        end: periodValue.end.slice(0, 10),
      };
    }
  }
  for (const key of ["week_start", "week_end"]) {
    if (typeof projected[key] === "string") projected[key] = projected[key].slice(0, 10);
  }
  if (projected.data_quality) {
    const quality = aggregateQuality.parse(projected.data_quality);
    projected.data_quality = {
      ...quality,
      limitations: [...quality.limitations, AGGREGATE_RULE],
      requested_period: {
        start: quality.requested_period.start.slice(0, 10),
        end: quality.requested_period.end.slice(0, 10),
      },
    };
  }
  return projected;
}
