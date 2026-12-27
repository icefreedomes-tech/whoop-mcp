import { z } from "zod";
import { fitsInBed } from "./contradictions.js";

const nonnegative = z.number().finite().nonnegative();
const percentage = nonnegative.max(100);
export const timestampSchema = z.string().datetime({ offset: true });
export const offsetSchema = z.string().regex(/^(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/);
const common = {
  user_id: z.number().int(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  score_state: z.enum(["SCORED", "PENDING_SCORE", "UNSCORABLE"]),
};
const activity = {
  ...common,
  start: timestampSchema,
  end: timestampSchema,
  timezone_offset: offsetSchema,
};

// Measurements WHOOP may leave out of a scored record are nullish, not optional:
// the live API sends null, and one rejected field fails the whole collection.
export const recoveryRecordSchema = z
  .object({
    ...common,
    cycle_id: z.number().int(),
    sleep_id: z.string().min(1),
    score: z
      .object({
        user_calibrating: z.boolean(),
        recovery_score: percentage,
        resting_heart_rate: nonnegative,
        hrv_rmssd_milli: nonnegative,
        spo2_percentage: percentage.nullish(),
        skin_temp_celsius: z.number().finite().nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();

export const sleepRecordSchema = z
  .object({
    ...activity,
    id: z.string().min(1),
    cycle_id: z.number().int(),
    nap: z.boolean(),
    score: z
      .object({
        stage_summary: z
          .object({
            total_in_bed_time_milli: nonnegative,
            total_awake_time_milli: nonnegative,
            total_no_data_time_milli: nonnegative,
            total_light_sleep_time_milli: nonnegative,
            total_slow_wave_sleep_time_milli: nonnegative,
            total_rem_sleep_time_milli: nonnegative,
            sleep_cycle_count: nonnegative,
            disturbance_count: nonnegative,
          })
          .passthrough(),
        sleep_needed: z
          .object({
            baseline_milli: nonnegative,
            need_from_sleep_debt_milli: z.number().finite(),
            need_from_recent_strain_milli: z.number().finite(),
            need_from_recent_nap_milli: z.number().finite(),
          })
          .passthrough(),
        respiratory_rate: nonnegative.nullish(),
        sleep_performance_percentage: percentage.nullish(),
        sleep_efficiency_percentage: percentage.nullish(),
        sleep_consistency_percentage: percentage.nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();

/**
 * A sleep whose figures can be used. Of one in the daytime nothing but its times is told,
 * so its stages do not matter. The tools that hand on WHOOP's records as they are check
 * the format alone.
 */
export const consistentSleepSchema = sleepRecordSchema.refine(
  ({ nap, score }) => nap || !score || fitsInBed(score.stage_summary)
);

export const cycleRecordSchema = z
  .object({
    ...activity,
    id: z.number().int(),
    end: timestampSchema.nullish(),
    score: z
      .object({
        strain: nonnegative.max(21),
        kilojoule: nonnegative,
        average_heart_rate: nonnegative,
        max_heart_rate: nonnegative,
      })
      .passthrough()
      .nullish(),
    // Added by WHOOP on 2026-09-23 under the existing read:cycles scope.
    step_count: z.number().int().nonnegative().nullish(),
  })
  .passthrough();

export const workoutRecordSchema = z
  .object({
    ...activity,
    id: z.string().min(1),
    sport_name: z.string().max(200),
    score: z
      .object({
        strain: nonnegative.max(21),
        average_heart_rate: nonnegative,
        max_heart_rate: nonnegative,
        kilojoule: nonnegative,
        // The live API has returned 0–1; current OpenAPI documents 0–100. Keep raw values.
        percent_recorded: percentage,
        zone_durations: z
          .object({
            zone_zero_milli: nonnegative,
            zone_one_milli: nonnegative,
            zone_two_milli: nonnegative,
            zone_three_milli: nonnegative,
            zone_four_milli: nonnegative,
            zone_five_milli: nonnegative,
          })
          .passthrough(),
        // Null, not omitted, for workouts without movement (e.g. strength).
        distance_meter: z.number().finite().nullish(),
        altitude_gain_meter: z.number().finite().nullish(),
        altitude_change_meter: z.number().finite().nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();
