/**
 * Tool: get_today
 *
 * Today's recovery, last night's sleep, the strain of the cycle you are in and
 * the latest workout, with a one-line summary. The newest records are joined by
 * the rules of get_daily_metrics, so both tools tell the same about today.
 */

import { z } from "zod";
import { RequestLimitError } from "../api/errors.js";
import { WhoopApiError, type WhoopClient } from "../api/client.js";
import { ENDPOINT_CYCLE, ENDPOINT_RECOVERY } from "../api/endpoints.js";
import { recoveryRecordSchema } from "../api/record-schemas.js";
import { DYNAMIC_TTL_MS } from "../resources/index.js";
import {
  asleepHours,
  assessScore,
  DAY_MS,
  dataQualitySchema,
  exclude,
  HOUR_MS,
  loadNewest,
  localDay,
  newestComplete,
  observedPeriod,
  reachesBack,
  sourceQualitySchema,
  unreadHistory,
  type SourceQuality,
} from "./analytics-utils.js";
import {
  isCurrentCycle,
  joinByCycle,
  keepCurrent,
  type CycleDay,
  type CycleRecord,
  type RecordSources,
  type RecoveryRecord,
  type SleepRecord,
  type WorkoutRecord,
} from "./daily-rows.js";
import {
  DAY_RULE,
  latestOffset,
  loadNewestPages,
  loadNewestSleeps,
  RECORDS_USED,
} from "./day-history.js";
import { recoveryZone, round } from "./day-values.js";
import { isBroken, isDisputed } from "./record-versions.js";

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
  /** The latest night, unless it is the one above: an earlier one, or one not known to be of today. */
  last_recorded_night: z
    .object({
      /** Local day it ended; a day ahead of today after a journey west across the date line. */
      date: z.string(),
      /** True when the sleep could not be read, so that the day is only the likely one. */
      date_estimated: z.boolean(),
      recovery_status: sourceQualitySchema.shape.status,
      recovery: recoverySchema,
      sleep_status: sourceQualitySchema.shape.status,
      sleep: sleepSchema,
    })
    .nullable(),
  strain: z
    .object({
      /** Null while WHOOP has not scored the cycle, whose steps already count, or while none is open. */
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
  "Recovery and sleep are only of a night known to have ended today. When the latest night is another one, it stands in last_recorded_night under its own date: an earlier night, one dated a day ahead after a journey west across the date line, or one whose sleep could not be read, so that its day is an estimate (date_estimated). A source with records of such nights only is stale. Latest workout may be historical.",
  "Of two nights that ended today it shows the later one, which opened the current cycle; the tools over several days tell such a day by the longest sleep that has or can still get a score.",
  RECORDS_USED,
  "Fetch time and cache status are not available from the client.",
  "Workout recording coverage: raw values at or below 1 use the observed fraction convention; values above 1 use the documented percentage scale. A value of 1 is ambiguous in the documentation.",
];

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/**
 * Whether enough recoveries were read. They tell no time or place, so one that names its
 * cycle is enough: those of the cycles on show are asked for one by one (see cyclesToAsk).
 */
function tellsCycle({
  records,
  lost,
  quality,
}: Pick<RecordSources["recovery"], "records" | "lost" | "quality">): boolean {
  return (
    !quality.truncated || records.length > 0 || lost.some(({ cycle_id }) => cycle_id !== undefined)
  );
}

async function loadSources(client: WhoopClient, now: Date): Promise<RecordSources> {
  const [recovery, others] = await Promise.all([
    loadNewest(client, ENDPOINT_RECOVERY, DYNAMIC_TTL_MS, {
      schema: recoveryRecordSchema,
      isEnough: tellsCycle,
    }),
    loadNewestPages(client, now),
  ]);
  return { recovery, ...others };
}

// ---------------------------------------------------------------------------
// Choosing
// ---------------------------------------------------------------------------

interface RecordedDays {
  /** What day it is, by the offset of the latest record. */
  today: string;
  /** Cycles that have begun with their main sleeps and recoveries, newest first. */
  days: CycleDay[];
  /** Whether every sleep of the cycles on show was read, however many older ones were not. */
  complete: boolean;
}

function recordedDays(sources: RecordSources, now: Date): RecordedDays {
  keepCurrent(sources, now);
  const { sleep } = sources;
  const today = localDay(now.toISOString(), latestOffset([sources], now));
  const daysWhen = (truncated: boolean): CycleDay[] =>
    joinByCycle({ ...sources, sleep: { ...sleep, quality: { ...sleep.quality, truncated } } }, now);
  // Unread older pages matter only to a cycle that began before all that was read.
  const isWhole = (day: CycleDay): boolean => reachesBack(sleep, startOf(day));
  const unsure = daysWhen(true);
  const days = daysWhen(false).map((day, at) => (isWhole(day) ? day : (unsure[at] ?? day)));
  const shown = shownDays({ days, today });
  const complete = shown.some(isNight) ? shown.every(isWhole) : reachesBack(sleep, -Infinity);
  return { today, days, complete };
}

/** When a cycle began, or its night if that is all that is known of it. */
function startOf({ cycle, sleep }: CycleDay): number {
  const starts = [cycle, sleep].flatMap((record) => (record ? Date.parse(record.start) : []));
  return Math.min(...starts);
}

function isNight(day: CycleDay): boolean {
  return !!(day.sleep ?? day.recovery);
}

/**
 * The night known to have ended today, and the latest one when it is another.
 * Every night keeps the date it has in the other tools. The cycle open now may
 * have no night.
 */
function chooseNights({ days, today }: Pick<RecordedDays, "days" | "today">): {
  current?: CycleDay;
  other?: CycleDay;
} {
  const nights = days.filter(isNight);
  const current = nights.find((night) => night.date === today && !night.dateEstimated);
  return { current, other: nights[0] === current ? undefined : nights[0] };
}

/** The cycles of which something is shown: that of today, or else the newest, and the other night's. */
function shownDays(recorded: Pick<RecordedDays, "days" | "today">): CycleDay[] {
  const { current, other } = chooseNights(recorded);
  return [...new Set([current ?? recorded.days[0], other])].flatMap((day) => day ?? []);
}

/**
 * The recorded days, with older sleeps read when versions of a few of them filled the
 * first page and left out a night on show. When those cannot be read, what was read stays.
 */
async function readNights(
  client: WhoopClient,
  sources: RecordSources,
  now: Date
): Promise<RecordedDays> {
  const recorded = recordedDays(sources, now);
  if (recorded.complete || sources.sleep.error) return recorded;
  sources.sleep = await loadNewestSleeps(
    client,
    (source) => recordedDays({ ...sources, sleep: source }, now).complete
  );
  return recordedDays(sources, now);
}

/**
 * Cycles on show whose recovery was not on the first page, or may have a newer
 * version on an unread page. Because WHOOP sorts /v2/recovery by signed cycle ID
 * rather than date, any truncated page leaves shown cycles unconfirmed until
 * checked via /v2/cycle/{cycleId}/recovery. One of which versions contradict
 * each other is not asked for: the other tools could not follow that answer.
 */
function cyclesToAsk({ lost, quality }: RecordSources["recovery"], days: CycleDay[]): number[] {
  const disputed = lost.filter(isDisputed).map(({ cycle_id }) => cycle_id);
  return days
    .filter(
      ({ recovery, cycleId }) => (quality.truncated || !recovery) && !disputed.includes(cycleId)
    )
    .map(({ cycleId }) => cycleId);
}

type UnconfirmedRecoveryStatus = "fetch_failed" | "invalid";

/**
 * Ask for the recoveries of these cycles one by one and add them to the source.
 * WHOOP does not promise the order of a page, so one that is missing there is
 * not yet missing, and one on a truncated page may have a newer version elsewhere.
 */
async function addRecoveries(
  client: WhoopClient,
  { records, quality }: RecordSources["recovery"],
  cycleIds: number[]
): Promise<Map<number, UnconfirmedRecoveryStatus>> {
  const unconfirmed = new Map<number, UnconfirmedRecoveryStatus>();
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
        } else {
          quality.status = "invalid";
          unconfirmed.set(id, "invalid");
        }
      } catch (error: unknown) {
        if (error instanceof RequestLimitError) throw error;
        const none = error instanceof WhoopApiError && error.statusCode === 404;
        if (!none) {
          quality.status = "fetch_failed";
          unconfirmed.set(id, "fetch_failed");
        }
      }
    })
  );
  return unconfirmed;
}

/** The recorded days, with every recovery that is about to be shown. */
async function completeDays(
  client: WhoopClient,
  sources: RecordSources,
  now: Date
): Promise<RecordedDays & { unconfirmedRecoveries: Map<number, UnconfirmedRecoveryStatus> }> {
  const recorded = await readNights(client, sources, now);
  const empty = new Map<number, UnconfirmedRecoveryStatus>();
  // When not even the first page could be read, single ones cannot be either.
  if (sources.recovery.error && !sources.recovery.quality.truncated) {
    return { ...recorded, unconfirmedRecoveries: empty };
  }
  const missing = cyclesToAsk(sources.recovery, shownDays(recorded));
  if (!missing.length) return { ...recorded, unconfirmedRecoveries: empty };
  const unconfirmedRecoveries = await addRecoveries(client, sources.recovery, missing);
  return { ...recordedDays(sources, now), unconfirmedRecoveries };
}

function latestWorkout(workouts: WorkoutRecord[]): WorkoutRecord | undefined {
  return [...workouts].sort((left, right) => Date.parse(right.start) - Date.parse(left.start))[0];
}

interface Scorable {
  score_state: string;
  score?: unknown;
  updated_at: string;
}

/**
 * Check the record chosen from a source and write its state into the quality.
 *
 * @param passedOver - The source has records, but none is of today
 */
function settle<T extends Scorable>(
  record: T | undefined,
  quality: SourceQuality,
  passedOver = false
): T | undefined {
  if (!record) {
    // A source that failed or broke its format says so itself.
    if (passedOver && quality.status === "missing") quality.status = "stale";
    return undefined;
  }
  if (isBroken(record)) {
    exclude(quality, "invalid");
    quality.status = "invalid";
    return undefined;
  }
  quality.source_updated_at = record.updated_at;
  quality.status = assessScore(quality, record);
  quality.records_used = quality.status === "available" ? 1 : 0;
  return record;
}

function settleRecovery(
  chosen: RecoveryRecord | undefined,
  quality: SourceQuality,
  passedOver = false
): RecoveryRecord | undefined {
  const record = settle(chosen, quality, passedOver);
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

/** A night other than today's, judged like it, without a word about today's sources. */
function nightSection(
  night: CycleDay | undefined,
  sources: RecordSources,
  unconfirmed: Map<number, UnconfirmedRecoveryStatus>
): RecordedNight {
  if (!night) return null;
  const quality = structuredClone({
    recovery: sources.recovery.quality,
    sleep: sources.sleep.quality,
  });
  const unconfirmedStatus = unconfirmed.get(night.cycleId);
  if (unconfirmedStatus) quality.recovery.status = unconfirmedStatus;
  else if (!night.recovery && !sources.recovery.error) quality.recovery.status = "missing";
  const recovery = recoverySection(
    settleRecovery(unconfirmedStatus ? undefined : night.recovery, quality.recovery)
  );
  const sleep = sleepSection(settle(night.sleep, quality.sleep));
  return {
    date: night.date,
    date_estimated: night.dateEstimated,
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
  const effort = scoreOf(workout);
  if (!score && steps === null && !effort) return null;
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

function summarize(
  sections: Pick<TodaySnapshot, "recovery" | "sleep" | "strain" | "last_recorded_night">,
  sources: Record<string, SourceQuality>,
  unread: string[]
): string {
  const { strain, last_recorded_night: other } = sections;
  const parts = describeNight(sections);
  if (strain?.day_strain != null) parts.push(`strain ${strain.day_strain}`);
  else if (strain?.steps != null) parts.push(`${strain.steps} steps`);
  const sentences = [parts.length ? parts.join(", ") : "No data available yet today"];

  const recorded = other ? describeNight(other) : [];
  if (other && recorded.length) {
    const date = other.date_estimated ? `${other.date}, day estimated` : other.date;
    sentences.push(`Last recorded night (${date}): ${recorded.join(", ")}`);
  }

  const unavailable = Object.entries(sources)
    .filter(([, quality]) => quality.status !== "available")
    .map(([name, quality]) => `${name}: ${quality.status}`);
  if (unavailable.length) sentences.push(unavailable.join(", "));
  return [...sentences, ...unread].join(". ");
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
  const sources = await loadSources(client, now);
  if (
    [sources.recovery, sources.sleep, sources.cycle].every(
      ({ quality }) => quality.status === "fetch_failed"
    )
  )
    throw sources.cycle.error;

  const recorded = await completeDays(client, sources, now);
  const { recovery, sleep, cycle, workout } = sources;
  const isRead = {
    recovery: tellsCycle(recovery) && recorded.unconfirmedRecoveries.size === 0,
    sleep: recorded.complete,
    cycle: newestComplete(cycle),
    workout: newestComplete(workout),
  };
  const newest = isRead.cycle ? recorded.days[0]?.cycle : undefined;
  const open = newest && isCurrentCycle(newest, now) ? newest : undefined;
  const { current, other } = chooseNights(recorded);
  const last_recorded_night = nightSection(other, sources, recorded.unconfirmedRecoveries);

  const cycleNow = settle(open, cycle.quality, isRead.cycle && cycle.records.length > 0);
  const night = settle(
    current?.sleep,
    sleep.quality,
    sleep.records.some((record) => !record.nap)
  );
  const currentRecoveryFailure = current
    ? recorded.unconfirmedRecoveries.get(current.cycleId)
    : undefined;
  if (currentRecoveryFailure) recovery.quality.status = currentRecoveryFailure;
  const recoveryNow = settleRecovery(
    currentRecoveryFailure ? undefined : current?.recovery,
    recovery.quality,
    other?.recovery !== undefined && !recorded.unconfirmedRecoveries.has(other.cycleId)
  );
  const workoutNow = settle(
    isRead.workout ? latestWorkout(workout.records) : undefined,
    workout.quality
  );

  const sections = {
    recovery: recoverySection(recoveryNow),
    sleep: sleepSection(night),
    last_recorded_night,
    strain: strainSection(cycleNow, workoutNow),
  };
  const unread = Object.entries(isRead).flatMap(([name, whole]) =>
    whole ? [] : unreadHistory(name)
  );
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
    summary: summarize(sections, qualities, unread),
    data_quality: {
      evaluated_at: now.toISOString(),
      requested_period: {
        start: new Date(now.getTime() - DAY_MS).toISOString(),
        end: now.toISOString(),
      },
      observed_period: observedPeriod([
        ...(sections.sleep && night ? [night.end] : []),
        ...(cycleNow && (scoreOf(cycleNow) || cycleNow.step_count != null) ? [cycleNow.start] : []),
      ]),
      sources: qualities,
      method_version: "today-4",
      limitations: [...LIMITATIONS, ...unread],
    },
  };
}
