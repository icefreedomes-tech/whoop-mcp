/**
 * Tool: get_today
 *
 * Today's recovery, last night's sleep, the strain of the cycle you are in and
 * the latest workout, with a one-line summary. The newest records are joined by
 * the rules of get_daily_metrics, so both tools tell the same about today.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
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
import { CYCLE_TTL_MS, DYNAMIC_TTL_MS } from "../resources/index.js";
import {
  asleepHours,
  DAY_MS,
  dataQualitySchema,
  HOUR_MS,
  localDay,
  observedPeriod,
  parseRecords,
  sourceQuality,
  type AnalyticsSource,
  type SourceQuality,
} from "./analytics-utils.js";
import {
  isCurrentCycle,
  joinByCycle,
  type CycleDay,
  type CycleRecord,
  type RecoveryRecord,
  type SleepRecord,
  type WorkoutRecord,
} from "./daily-rows.js";
import { completeSource, recoveryZone, round } from "./day-values.js";

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

const number = z.number().finite();
const nullable = number.nullable();

export const todayOutputSchema = z.object({
  timestamp: z.string(),
  recovery: z
    .object({
      score: number,
      hrv_rmssd_milli: number,
      resting_heart_rate: number,
      spo2_pct: nullable,
      skin_temp_celsius: nullable,
    })
    .nullable(),
  sleep: z
    .object({
      /** Time in bed, kept under its first name for compatibility. */
      total_hours: number,
      time_in_bed_hours: number,
      asleep_hours: number,
      rem_hours: number,
      deep_hours: number,
      light_hours: number,
      awake_hours: number,
      performance_pct: nullable,
      efficiency_pct: nullable,
      respiratory_rate: nullable,
    })
    .nullable(),
  strain: z
    .object({
      /** Null while WHOOP has not scored the cycle, whose steps already count. */
      day_strain: nullable,
      energy_burned_kj: nullable,
      /** Steps in the current cycle. Null when WHOOP reports none. */
      steps: nullable,
      last_workout: z
        .object({
          sport_name: z.string(),
          strain: number,
          occurred_at: z.string(),
          /** 0-100, normalizing the observed 0-1 legacy representation. */
          percent_recorded: number.min(0).max(100),
        })
        .nullable(),
    })
    .nullable(),
  summary: z.string(),
  data_quality: dataQualitySchema,
});

export type TodaySnapshot = z.infer<typeof todayOutputSchema>;
type TodayRecovery = TodaySnapshot["recovery"];
type TodaySleep = TodaySnapshot["sleep"];
type TodayStrain = TodaySnapshot["strain"];

const LIMITATIONS = [
  "Recorded offsets define local days; latest workout may be historical.",
  "Fetch time and cache status are not available from the client.",
  "Workout recording coverage: raw values at or below 1 use the observed fraction convention; values above 1 use the documented percentage scale. A value of 1 is ambiguous in the documentation.",
];

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

const PAGE_SIZE = 25;

/** The newest page of a collection, from the cache that the resources share. */
async function loadLatest<T>(
  client: WhoopClient,
  endpoint: string,
  ttlMs: number,
  schema: z.ZodType<T>
): Promise<AnalyticsSource<T>> {
  try {
    const page = await client.get<{ records?: unknown; next_token?: string | null } | undefined>(
      `${endpoint}?limit=${PAGE_SIZE}`,
      { cache: true, ttlMs }
    );
    const read: unknown = page?.records;
    if (!Array.isArray(read))
      return { records: [], quality: { ...sourceQuality(), status: "invalid" } };
    const truncated = Boolean(page?.next_token) || read.length > PAGE_SIZE;
    const quality = sourceQuality(read.length, truncated);
    return { records: parseRecords(read.slice(0, PAGE_SIZE), schema, quality), quality };
  } catch (error: unknown) {
    return { records: [], quality: { ...sourceQuality(), status: "fetch_failed" }, error };
  }
}

interface Sources {
  recovery: AnalyticsSource<RecoveryRecord>;
  sleep: AnalyticsSource<SleepRecord>;
  cycle: AnalyticsSource<CycleRecord>;
  workout: AnalyticsSource<WorkoutRecord>;
}

/**
 * Cycles and sleeps are read whatever their scores hold: a broken score is
 * reported when its record is chosen, and an older record never replaces it.
 */
async function loadSources(client: WhoopClient): Promise<Sources> {
  const [recovery, sleep, cycle, workout] = await Promise.all([
    loadLatest(client, ENDPOINT_RECOVERY, DYNAMIC_TTL_MS, recoveryRecordSchema),
    loadLatest(client, ENDPOINT_SLEEP, DYNAMIC_TTL_MS, sleepRecordSchema.omit({ score: true })),
    loadLatest(client, ENDPOINT_CYCLE, CYCLE_TTL_MS, cycleRecordSchema.omit({ score: true })),
    loadLatest(client, ENDPOINT_WORKOUT, DYNAMIC_TTL_MS, workoutRecordSchema),
  ]);
  return { recovery, sleep, cycle, workout };
}

// ---------------------------------------------------------------------------
// Choosing
// ---------------------------------------------------------------------------

function hasEnded(record: { start: string; end: string }, now: Date): boolean {
  const end = Date.parse(record.end);
  return end <= now.getTime() && end > Date.parse(record.start);
}

/** The newest cycle that has begun, with its main sleep and recovery. */
function latestDay({ recovery, sleep, cycle }: Sources, now: Date): CycleDay | undefined {
  const records = {
    cycles: cycle.records.filter(({ start }) => Date.parse(start) <= now.getTime()),
    sleeps: sleep.records.filter((record) => !record.nap && hasEnded(record, now)),
    recoveries: recovery.records,
    workouts: [],
  };
  // The latest night is on the first page, so unread older pages do not matter.
  const sleepsComplete = completeSource({ ...sleep.quality, truncated: false });
  return joinByCycle(records, now, sleepsComplete)[0];
}

function isToday(day: CycleDay, now: Date): boolean {
  const offset = (day.sleep ?? day.cycle)?.timezone_offset ?? "Z";
  return day.date === localDay(now.toISOString(), offset);
}

function latestWorkout(workouts: WorkoutRecord[], now: Date): WorkoutRecord | undefined {
  return workouts
    .filter((record) => hasEnded(record, now))
    .sort((left, right) => Date.parse(right.start) - Date.parse(left.start))[0];
}

interface Scorable {
  score_state: string;
  score?: unknown;
  updated_at: string;
}

function stateOf(record: Scorable): SourceQuality["status"] {
  if (record.score_state === "PENDING_SCORE") return "pending";
  if (record.score_state !== "SCORED") return "unscored";
  return record.score ? "available" : "invalid";
}

/**
 * Check the record chosen from a source and write its state into the quality.
 *
 * @param passedOver - The source has records, but none is of today
 */
function settle<T extends Scorable>(
  chosen: unknown,
  schema: z.ZodType<T>,
  quality: SourceQuality,
  passedOver = false
): T | undefined {
  if (!chosen) {
    if (passedOver) quality.status = "stale";
    return undefined;
  }
  const [record] = parseRecords([chosen], schema, quality);
  if (!record) return undefined;
  quality.source_updated_at = record.updated_at;
  quality.status = stateOf(record);
  quality.records_used = quality.status === "available" ? 1 : 0;
  return record;
}

function scoreOf<S>(record: { score_state: string; score?: S | null } | undefined): S | undefined {
  return record?.score_state === "SCORED" ? (record.score ?? undefined) : undefined;
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function recoverySection(record: RecoveryRecord | undefined): TodayRecovery {
  const score = scoreOf(record);
  if (!score) return null;
  return {
    score: score.recovery_score,
    hrv_rmssd_milli: score.hrv_rmssd_milli,
    resting_heart_rate: score.resting_heart_rate,
    spo2_pct: score.spo2_percentage ?? null,
    skin_temp_celsius: score.skin_temp_celsius ?? null,
  };
}

function sleepSection(record: SleepRecord | undefined): TodaySleep {
  const score = scoreOf(record);
  if (!record || !score) return null;
  const hours = (milli: number): number => round(milli / HOUR_MS, 1);
  const stages = score.stage_summary;
  return {
    total_hours: hours(stages.total_in_bed_time_milli),
    time_in_bed_hours: hours(stages.total_in_bed_time_milli),
    asleep_hours: round(asleepHours(record), 1),
    rem_hours: hours(stages.total_rem_sleep_time_milli),
    deep_hours: hours(stages.total_slow_wave_sleep_time_milli),
    light_hours: hours(stages.total_light_sleep_time_milli),
    awake_hours: hours(stages.total_awake_time_milli),
    performance_pct: score.sleep_performance_percentage ?? null,
    efficiency_pct: score.sleep_efficiency_percentage ?? null,
    respiratory_rate: score.respiratory_rate ?? null,
  };
}

function strainSection(
  cycle: CycleRecord | undefined,
  workout: WorkoutRecord | undefined
): TodayStrain {
  const score = scoreOf(cycle);
  const steps = cycle?.step_count ?? null;
  if (!score && steps === null) return null;
  const effort = scoreOf(workout);
  return {
    day_strain: score?.strain ?? null,
    energy_burned_kj: score?.kilojoule ?? null,
    steps,
    last_workout:
      workout && effort
        ? {
            sport_name: workout.sport_name,
            strain: effort.strain,
            occurred_at: workout.start,
            percent_recorded:
              effort.percent_recorded <= 1
                ? effort.percent_recorded * 100
                : effort.percent_recorded,
          }
        : null,
  };
}

function summarize(
  { recovery, sleep, strain }: Pick<TodaySnapshot, "recovery" | "sleep" | "strain">,
  sources: Record<string, SourceQuality>
): string {
  const parts: string[] = [];
  if (recovery) parts.push(`Recovery ${recovery.score}% (${recoveryZone(recovery.score)})`);
  if (sleep) parts.push(`${sleep.asleep_hours}h sleep`);
  if (strain?.day_strain != null) parts.push(`strain ${strain.day_strain}`);
  else if (strain) parts.push(`${strain.steps} steps`);
  const known = parts.length ? parts.join(", ") : "No data available yet today";

  const unavailable = Object.entries(sources)
    .filter(([, quality]) => quality.status !== "available")
    .map(([name, quality]) => `${name}: ${quality.status}`);
  return unavailable.length ? `${known}. ${unavailable.join(", ")}` : known;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Get today's complete health snapshot. A source that fails leaves its section
 * null and is named in the summary.
 *
 * @throws WHOOP's error when recovery, sleep and cycles all cannot be read
 */
export async function getToday(
  client: WhoopClient,
  now: Date = new Date()
): Promise<TodaySnapshot> {
  const sources = await loadSources(client);
  const { recovery, sleep, cycle, workout } = sources;
  if ([recovery, sleep, cycle].every(({ quality }) => quality.status === "fetch_failed"))
    throw cycle.error;

  const day = latestDay(sources, now);
  const open = day?.cycle && isCurrentCycle(day.cycle, now) ? day.cycle : undefined;
  const today = day && isToday(day, now) ? day : undefined;
  // Without its cycle record a day still stands on its sleep.
  const recovered = today && (open || !today.cycle) ? today.recovery : undefined;

  const cycleNow = settle(open, cycleRecordSchema, cycle.quality, cycle.records.length > 0);
  const night = settle(
    today?.sleep,
    sleepRecordSchema,
    sleep.quality,
    sleep.records.some((record) => !record.nap)
  );
  const recoveryNow = settle(
    recovered,
    recoveryRecordSchema,
    recovery.quality,
    day?.recovery !== undefined
  );
  const workoutNow = settle(
    latestWorkout(workout.records, now),
    workoutRecordSchema,
    workout.quality
  );
  if (recoveryNow?.score?.user_calibrating) recovery.quality.status = "calibrating";
  // A recovery rests on its sleep: while that one has no score, neither is shown.
  const unsettledNight = today?.sleep !== undefined && !scoreOf(night);
  if (unsettledNight && scoreOf(recoveryNow))
    Object.assign(recovery.quality, { status: sleep.quality.status, records_used: 0 });

  const sections = {
    recovery: unsettledNight ? null : recoverySection(recoveryNow),
    sleep: sleepSection(night),
    strain: strainSection(cycleNow, workoutNow),
  };
  const qualities = {
    recovery: recovery.quality,
    sleep: sleep.quality,
    cycle: cycle.quality,
    workout: workout.quality,
  };
  return {
    timestamp: now.toISOString(),
    ...sections,
    summary: summarize(sections, qualities),
    data_quality: {
      evaluated_at: now.toISOString(),
      requested_period: {
        start: new Date(now.getTime() - DAY_MS).toISOString(),
        end: now.toISOString(),
      },
      observed_period: observedPeriod([
        ...(sections.sleep && night ? [night.end] : []),
        ...(sections.strain && cycleNow ? [cycleNow.start] : []),
      ]),
      sources: qualities,
      method_version: "today-3",
      limitations: LIMITATIONS,
    },
  };
}
