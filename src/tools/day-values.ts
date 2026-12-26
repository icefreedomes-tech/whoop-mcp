/**
 * The values of one day: what WHOOP measured in a cycle, its sleep and its
 * recovery, under the names every analytical tool uses. One place turns records
 * into daily figures, so the tools cannot disagree about a day.
 */

import { z } from "zod";
import { HOUR_MS, asleepHours, type SourceQuality } from "./analytics-utils.js";
import type { CycleDay } from "./daily-rows.js";

const KJ_PER_KCAL = 4.184;
const value = z.number().finite().nullable();

/** Only there, and true, when the sleep is unknown and the date is the likely one. */
export const dateEstimatedSchema = z.literal(true).optional();

export const dayValuesSchema = z.object({
  date: z.string(),
  date_estimated: dateEstimatedSchema,
  cycle_id: z.number().int(),
  /** Null when the cycle itself could not be read. */
  cycle_complete: z.boolean().nullable(),
  recovery_score: value,
  recovery_zone: z.enum(["green", "yellow", "red"]).nullable(),
  hrv_rmssd_milli: value,
  resting_heart_rate: value,
  spo2_pct: value,
  skin_temp_celsius: value,
  user_calibrating: z.boolean().nullable(),
  sleep_start: z.string().nullable(),
  sleep_end: z.string().nullable(),
  time_in_bed_hours: value,
  asleep_hours: value,
  light_hours: value,
  deep_hours: value,
  rem_hours: value,
  awake_hours: value,
  sleep_no_data_hours: value,
  sleep_need_hours: value,
  sleep_need_baseline_hours: value,
  sleep_need_debt_hours: value,
  sleep_need_recent_strain_hours: value,
  sleep_need_recent_nap_hours: value,
  sleep_performance_pct: value,
  sleep_efficiency_pct: value,
  sleep_consistency_pct: value,
  respiratory_rate: value,
  sleep_cycles: value,
  disturbances: value,
  naps: z.number().int().nullable(),
  nap_hours: value,
  day_strain: value,
  energy_kj: value,
  energy_kcal: value,
  average_heart_rate: value,
  max_heart_rate: value,
  steps: value,
  workouts: z.number().int().nullable(),
  workout_minutes: value,
  workout_sports: z.array(z.string()).nullable(),
});

export type DayValues = z.infer<typeof dayValuesSchema>;

export function round(input: number, places = 2): number {
  const factor = 10 ** places;
  return Math.round(input * factor) / factor;
}

function hours(milli: number): number {
  return round(milli / HOUR_MS);
}

/** WHOOP's colour for a recovery score. */
export function recoveryZone(score: number): "green" | "yellow" | "red" {
  if (score >= 67) return "green";
  if (score >= 34) return "yellow";
  return "red";
}

/** Whether every sleep and workout was read, so that none of them means zero. */
export type DailyCompleteness = { sleep: boolean; workout: boolean };

export function completeSource(quality: SourceQuality): boolean {
  return (
    quality.status !== "fetch_failed" &&
    quality.status !== "invalid" &&
    !quality.truncated &&
    !(quality.exclusions.invalid ?? 0)
  );
}

/** Everything WHOOP measured for one cycle, unscored parts left null. */
export function dayValues(day: CycleDay, completeness: DailyCompleteness): DayValues {
  const recovery = day.recovery?.score_state === "SCORED" ? (day.recovery.score ?? null) : null;
  const sleep = day.sleep?.score_state === "SCORED" ? (day.sleep.score ?? null) : null;
  const cycle = day.cycle?.score_state === "SCORED" ? (day.cycle.score ?? null) : null;
  const stages = sleep?.stage_summary;
  const need = sleep?.sleep_needed;
  // Without its cycle there is no telling which workouts belong to the day.
  const workoutsKnown = completeness.workout && day.cycle !== undefined;
  const sports: string[] = [];
  for (const workout of day.workouts) {
    if (!sports.includes(workout.sport_name)) sports.push(workout.sport_name);
  }
  const span = (record: { start: string; end: string }): number =>
    Math.max(0, Date.parse(record.end) - Date.parse(record.start));

  return {
    date: day.date,
    ...(day.dateEstimated && { date_estimated: true as const }),
    cycle_id: day.cycleId,
    cycle_complete: day.cycle ? day.cycle.end != null : null,
    recovery_score: recovery?.recovery_score ?? null,
    recovery_zone: recovery ? recoveryZone(recovery.recovery_score) : null,
    hrv_rmssd_milli: recovery?.hrv_rmssd_milli ?? null,
    resting_heart_rate: recovery?.resting_heart_rate ?? null,
    spo2_pct: recovery?.spo2_percentage ?? null,
    skin_temp_celsius: recovery?.skin_temp_celsius ?? null,
    user_calibrating: recovery ? recovery.user_calibrating : null,
    sleep_start: day.sleep?.start ?? null,
    sleep_end: day.sleep?.end ?? null,
    time_in_bed_hours: stages ? hours(stages.total_in_bed_time_milli) : null,
    asleep_hours: sleep && day.sleep ? round(asleepHours(day.sleep)) : null,
    light_hours: stages ? hours(stages.total_light_sleep_time_milli) : null,
    deep_hours: stages ? hours(stages.total_slow_wave_sleep_time_milli) : null,
    rem_hours: stages ? hours(stages.total_rem_sleep_time_milli) : null,
    awake_hours: stages ? hours(stages.total_awake_time_milli) : null,
    sleep_no_data_hours: stages ? hours(stages.total_no_data_time_milli) : null,
    sleep_need_baseline_hours: need ? hours(need.baseline_milli) : null,
    sleep_need_debt_hours: need ? hours(need.need_from_sleep_debt_milli) : null,
    sleep_need_recent_strain_hours: need ? hours(need.need_from_recent_strain_milli) : null,
    sleep_need_recent_nap_hours: need ? hours(need.need_from_recent_nap_milli) : null,
    sleep_need_hours: need
      ? hours(
          need.baseline_milli +
            need.need_from_sleep_debt_milli +
            need.need_from_recent_strain_milli +
            need.need_from_recent_nap_milli
        )
      : null,
    sleep_performance_pct: sleep?.sleep_performance_percentage ?? null,
    sleep_efficiency_pct: sleep?.sleep_efficiency_percentage ?? null,
    sleep_consistency_pct: sleep?.sleep_consistency_percentage ?? null,
    respiratory_rate: sleep?.respiratory_rate ?? null,
    sleep_cycles: stages?.sleep_cycle_count ?? null,
    disturbances: stages?.disturbance_count ?? null,
    naps: completeness.sleep ? day.naps.length : null,
    nap_hours: completeness.sleep
      ? hours(day.naps.reduce((total, nap) => total + span(nap), 0))
      : null,
    day_strain: cycle?.strain ?? null,
    energy_kj: cycle?.kilojoule ?? null,
    energy_kcal: cycle ? Math.round(cycle.kilojoule / KJ_PER_KCAL) : null,
    average_heart_rate: cycle?.average_heart_rate ?? null,
    max_heart_rate: cycle?.max_heart_rate ?? null,
    steps: day.cycle?.step_count ?? null,
    workouts: workoutsKnown ? day.workouts.length : null,
    workout_minutes: workoutsKnown
      ? Math.round(day.workouts.reduce((total, workout) => total + span(workout), 0) / 60_000)
      : null,
    workout_sports: workoutsKnown ? sports : null,
  };
}

/** Measurements an average, a trend or a norm can be taken of. */
export type DayMetric = {
  [Key in keyof DayValues]-?: DayValues[Key] extends number | null ? Key : never;
}[keyof DayValues];

/**
 * A day's value for averages, trends and norms. Strain and steps still grow
 * until the next sleep, so they count only once the cycle is complete; the
 * night's sleep and recovery are final and count at once.
 */
export function settledValue(day: DayValues, metric: DayMetric): number | null {
  if ((metric === "steps" || metric === "day_strain") && !day.cycle_complete) return null;
  return day[metric];
}
