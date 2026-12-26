/**
 * Tool: get_today
 *
 * Today's recovery, last night's sleep, the strain of the cycle you are in and
 * the latest workout, with a one-line summary. The newest records are joined by
 * the rules of get_daily_metrics, so both tools tell the same about today.
 */

import { z } from "zod";
import { WhoopApiError, type WhoopClient } from "../api/client.js";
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
  sourceQualitySchema,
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
import { DAY_RULE, latestOffset } from "./day-history.js";
import { completeSource, recoveryZone, round } from "./day-values.js";

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

const number = z.number().finite();
const nullable = number.nullable();

const recoverySchema = z
  .object({
    score: number,
    hrv_rmssd_milli: number,
    resting_heart_rate: number,
    spo2_pct: nullable,
    skin_temp_celsius: nullable,
  })
  .nullable();

const sleepSchema = z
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
  .nullable();

export const todayOutputSchema = z.object({
  timestamp: z.string(),
  /** Local day of the timestamp; recovery and sleep below are of the night that ended on it. */
  date: z.string(),
  recovery: recoverySchema,
  sleep: sleepSchema,
  /** The latest night, by the day it ended, while none has ended today; otherwise null. */
  last_recorded_night: z
    .object({
      date: z.string(),
      recovery_status: sourceQualitySchema.shape.status,
      recovery: recoverySchema,
      sleep_status: sourceQualitySchema.shape.status,
      sleep: sleepSchema,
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
type RecordedNight = TodaySnapshot["last_recorded_night"];

const LIMITATIONS = [
  DAY_RULE,
  "Recovery and sleep are of the night that ended today. An earlier one stands only in last_recorded_night, under its own date. Latest workout may be historical.",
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

interface RecordedDays {
  /** What day it is, by the offset of the latest record. */
  today: string;
  /** Cycles that have begun with their main sleeps and recoveries, newest first. */
  days: CycleDay[];
}

function recordedDays({ recovery, sleep, cycle, workout }: Sources, now: Date): RecordedDays {
  const records = {
    cycles: cycle.records.filter(({ start }) => Date.parse(start) <= now.getTime()),
    sleeps: sleep.records.filter((record) => hasEnded(record, now)),
    recoveries: recovery.records,
    workouts: workout.records.filter((record) => hasEnded(record, now)),
  };
  // The latest night is on the first page, so unread older pages do not matter.
  const sleepsComplete = completeSource({ ...sleep.quality, truncated: false });
  return {
    today: localDay(now.toISOString(), latestOffset(records)),
    days: joinByCycle(records, now, sleepsComplete),
  };
}

/** The night that ended today, or else the latest one before. The cycle open now may have none. */
function chooseNight({ days, today }: RecordedDays): { current?: CycleDay; earlier?: CycleDay } {
  const nights = days.filter((day) => day.sleep ?? day.recovery);
  // A night that is over cannot be of a later day, whatever the offset of its record says.
  const current = nights.find((night) => night.date >= today);
  return current ? { current } : { earlier: nights[0] };
}

/** Cycles on show whose recovery was not on the first page. */
function cyclesWithoutRecovery(recorded: RecordedDays): number[] {
  const { current, earlier } = chooseNight(recorded);
  const shown = current ? [current] : [recorded.days[0], earlier];
  const ids = shown.flatMap((day) => (day && !day.recovery ? [day.cycleId] : []));
  return [...new Set(ids)];
}

/**
 * Ask for the recoveries of these cycles one by one and add them to the source.
 * WHOOP does not promise the order of a page, so one that is missing there is
 * not yet missing.
 */
async function addRecoveries(
  client: WhoopClient,
  { records, quality }: Sources["recovery"],
  cycleIds: number[]
): Promise<void> {
  await Promise.all(
    cycleIds.map(async (id) => {
      try {
        const record = await client.get<unknown>(`${ENDPOINT_CYCLE}/${id}/recovery`, {
          cache: true,
          ttlMs: DYNAMIC_TTL_MS,
        });
        const recovery = recoveryRecordSchema.safeParse(record);
        if (recovery.success) {
          quality.records_fetched++;
          records.push(recovery.data);
          // Not counted as excluded: the page may have held the same broken record.
        } else quality.status = "invalid";
      } catch (error: unknown) {
        const none = error instanceof WhoopApiError && error.statusCode === 404;
        if (!none) quality.status = "fetch_failed";
      }
    })
  );
}

/** The recorded days, with every recovery that is about to be shown. */
async function completeDays(
  client: WhoopClient,
  sources: Sources,
  now: Date
): Promise<RecordedDays> {
  const recorded = recordedDays(sources, now);
  if (sources.recovery.error) return recorded;
  const missing = cyclesWithoutRecovery(recorded);
  if (!missing.length) return recorded;
  await addRecoveries(client, sources.recovery, missing);
  return recordedDays(sources, now);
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
    // A source that failed or broke its format says so itself.
    if (passedOver && quality.status === "missing") quality.status = "stale";
    return undefined;
  }
  const [record] = parseRecords([chosen], schema, quality);
  if (!record) return undefined;
  quality.source_updated_at = record.updated_at;
  quality.status = stateOf(record);
  quality.records_used = quality.status === "available" ? 1 : 0;
  return record;
}

function settleRecovery(
  chosen: unknown,
  quality: SourceQuality,
  passedOver = false
): RecoveryRecord | undefined {
  const record = settle(chosen, recoveryRecordSchema, quality, passedOver);
  if (record?.score?.user_calibrating) quality.status = "calibrating";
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

/** A night before today, judged like today's, without a word about today's sources. */
function nightSection(night: CycleDay | undefined, sources: Sources): RecordedNight {
  if (!night) return null;
  const quality = structuredClone({
    recovery: sources.recovery.quality,
    sleep: sources.sleep.quality,
  });
  const recovery = recoverySection(settleRecovery(night.recovery, quality.recovery));
  const sleep = sleepSection(settle(night.sleep, sleepRecordSchema, quality.sleep));
  return {
    date: night.date,
    recovery_status: quality.recovery.status,
    recovery,
    sleep_status: quality.sleep.status,
    sleep,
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

function describeNight({ recovery, sleep }: Pick<TodaySnapshot, "recovery" | "sleep">): string[] {
  const parts: string[] = [];
  if (recovery) parts.push(`Recovery ${recovery.score}% (${recoveryZone(recovery.score)})`);
  if (sleep) parts.push(`${sleep.asleep_hours}h sleep`);
  return parts;
}

/** @param estimated - The sleep of the night on show could not be read, only its recovery */
function summarize(
  sections: Pick<TodaySnapshot, "recovery" | "sleep" | "strain" | "last_recorded_night">,
  sources: Record<string, SourceQuality>,
  estimated: boolean
): string {
  const { strain, last_recorded_night: earlier } = sections;
  const parts = describeNight(sections);
  if (strain?.day_strain != null) parts.push(`strain ${strain.day_strain}`);
  else if (strain) parts.push(`${strain.steps} steps`);
  const sentences = [parts.length ? parts.join(", ") : "No data available yet today"];
  if (sections.recovery && estimated)
    sentences.push("Its sleep could not be read, so the day of this recovery is estimated");

  const before = earlier ? describeNight(earlier) : [];
  if (earlier && before.length) {
    const date = estimated ? `${earlier.date}, day estimated` : earlier.date;
    sentences.push(`Last recorded night (${date}): ${before.join(", ")}`);
  }

  const unavailable = Object.entries(sources)
    .filter(([, quality]) => quality.status !== "available")
    .map(([name, quality]) => `${name}: ${quality.status}`);
  if (unavailable.length) sentences.push(unavailable.join(", "));
  return sentences.join(". ");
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

  const recorded = await completeDays(client, sources, now);
  const newest = recorded.days[0]?.cycle;
  const open = newest && isCurrentCycle(newest, now) ? newest : undefined;
  const { current, earlier } = chooseNight(recorded);
  const last_recorded_night = nightSection(earlier, sources);

  const cycleNow = settle(open, cycleRecordSchema, cycle.quality, cycle.records.length > 0);
  const night = settle(
    current?.sleep,
    sleepRecordSchema,
    sleep.quality,
    sleep.records.some((record) => !record.nap)
  );
  const recoveryNow = settleRecovery(
    current?.recovery,
    recovery.quality,
    earlier?.recovery !== undefined
  );
  const workoutNow = settle(
    latestWorkout(workout.records, now),
    workoutRecordSchema,
    workout.quality
  );

  const sections = {
    recovery: recoverySection(recoveryNow),
    sleep: sleepSection(night),
    last_recorded_night,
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
    date: recorded.today,
    ...sections,
    summary: summarize(sections, qualities, !(current ?? earlier)?.sleep),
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
