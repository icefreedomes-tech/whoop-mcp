/**
 * Figures that each fit WHOOP's format can still contradict each other. Nothing tells
 * which of them is wrong, so none of them is told, and nothing is corrected by a guess.
 * These are rules of arithmetic, not of health: every tool asks for them here.
 */

import type { SleepNeeded, SleepStageSummary } from "./types.js";

/** WHOOP's parts of a night add up to its time in bed to the millisecond; no rounding takes a minute. */
const ROUNDING_MS = 60_000;

/**
 * Whether the parts of a night fit into its time in bed. They may leave some of it open:
 * in the example of WHOOP's documentation it is 24 minutes longer than they are together.
 */
export function fitsInBed(stages: SleepStageSummary): boolean {
  const parts =
    stages.total_light_sleep_time_milli +
    stages.total_slow_wave_sleep_time_milli +
    stages.total_rem_sleep_time_milli +
    stages.total_awake_time_milli +
    stages.total_no_data_time_milli;
  return parts <= stages.total_in_bed_time_milli + ROUNDING_MS;
}

/** How much sleep was needed, in milliseconds. */
export interface SleepNeed {
  total: number;
  /** Without what earlier nights left owing. */
  ofTheDay: number;
  /** What earlier nights left owing. */
  owing: number;
}

/**
 * The need for sleep that its parts add up to. Naps lower it, which WHOOP gives as a
 * negative part. Nothing when they lower it below zero: then the parts contradict each other.
 */
export function sleepNeed(need: SleepNeeded): SleepNeed | undefined {
  const ofTheDay =
    need.baseline_milli + need.need_from_recent_strain_milli + need.need_from_recent_nap_milli;
  const owing = need.need_from_sleep_debt_milli;
  const total = ofTheDay + owing;
  return ofTheDay >= 0 && total >= 0 ? { total, ofTheDay, owing } : undefined;
}

interface HeartRates {
  average_heart_rate: number;
  max_heart_rate: number;
}

/** The average and the highest heart rate, or nothing when the average is above the highest. */
export function heartRates<Score extends HeartRates>(score: Score): HeartRates | undefined {
  return score.average_heart_rate <= score.max_heart_rate ? score : undefined;
}
