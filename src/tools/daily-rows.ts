/**
 * Joins WHOOP cycles with their sleeps, recoveries and workouts, one entry per
 * cycle.
 *
 * A cycle opens when you fall asleep and runs until the next sleep, and WHOOP
 * links that night's sleep and recovery to it by cycle_id. Grouping by calendar
 * date instead splits them: with a bedtime before midnight the cycle starts on
 * one date while its sleep and recovery land on the next. A cycle is labelled
 * with the local day you woke up in it, which is how WHOOP labels a day.
 */

import type { z } from "zod";
import type {
  cycleRecordSchema,
  recoveryRecordSchema,
  sleepRecordSchema,
  workoutRecordSchema,
} from "../api/record-schemas.js";
import {
  DAY_MS,
  discount,
  exclude,
  HOUR_MS,
  isBroken,
  localDay,
  nothingRead,
  whereaboutsOf,
  withoutScore,
  type AnalyticsSource,
  type Place,
  type Whereabouts,
} from "./analytics-utils.js";

export type CycleRecord = z.infer<typeof cycleRecordSchema>;
export type SleepRecord = z.infer<typeof sleepRecordSchema>;
export type RecoveryRecord = z.infer<typeof recoveryRecordSchema>;
export type WorkoutRecord = z.infer<typeof workoutRecordSchema>;

/** The four collections as they were read, each with its quality. */
export interface RecordSources {
  cycle: AnalyticsSource<CycleRecord>;
  sleep: AnalyticsSource<SleepRecord>;
  recovery: AnalyticsSource<RecoveryRecord>;
  workout: AnalyticsSource<WorkoutRecord>;
}

export interface CycleDay {
  /** Local YYYY-MM-DD you woke up in this cycle. */
  date: string;
  /** Whether that day is only the likely one, because the sleep is unknown. */
  dateEstimated: boolean;
  cycleId: number;
  /** Undefined when only the cycle's sleep could be read. */
  cycle: CycleRecord | undefined;
  /** The cycle's main (non-nap) sleep; of several, the first by byMainSleep. */
  sleep: SleepRecord | undefined;
  naps: SleepRecord[];
  /** Recovery WHOOP scored from this cycle's main sleep. */
  recovery: RecoveryRecord | undefined;
  /** Workouts that started while this cycle was open. */
  workouts: WorkoutRecord[];
  /** Whether no sleep of this cycle is broken or missing, so that no nap means none. */
  sleepsKnown: boolean;
  /** The same of its workouts. */
  workoutsKnown: boolean;
}

/** WHOOP will never score it, unlike a sleep whose score is still to come. */
function isUnscorable(record: { score_state: string }): boolean {
  return record.score_state === "UNSCORABLE";
}

function duration(record: { start: string; end: string }): number {
  return Date.parse(record.end) - Date.parse(record.start);
}

/**
 * Order of the sleeps that could tell one night, of one cycle or of two, the main
 * one first: the longest that has a score or is waiting for one. The shorter part
 * of a night must not pass for all of it while WHOOP is still scoring the rest. A
 * sleep it will never score comes after these, and an unknown one last. Of two as
 * long the one that ended later comes first, then the lower id: the order in which
 * WHOOP lists its records must not decide.
 */
export function byMainSleep(left: SleepRecord | undefined, right: SleepRecord | undefined): number {
  if (!left || !right) return Number(!left) - Number(!right);
  return (
    Number(isUnscorable(left)) - Number(isUnscorable(right)) ||
    duration(right) - duration(left) ||
    Date.parse(right.end) - Date.parse(left.end) ||
    left.id.localeCompare(right.id)
  );
}

/**
 * Local day a cycle covers when its sleep is unknown. A cycle starts at
 * bedtime, so twelve hours later usually falls in the day you woke up. A
 * recovery is written once the sleep is over, so its day is the latest possible,
 * and beyond doubt when the cycle began on it.
 */
function dayWithoutSleep(
  cycle: { start: string; timezone_offset: string },
  recovery: RecoveryRecord | undefined
): Pick<CycleDay, "date" | "dateEstimated"> {
  const later = new Date(Date.parse(cycle.start) + 12 * HOUR_MS).toISOString();
  const covered = localDay(later, cycle.timezone_offset);
  if (!recovery) return { date: covered, dateEstimated: true };
  const written = localDay(recovery.created_at, cycle.timezone_offset);
  return {
    date: written < covered ? written : covered,
    dateEstimated: written !== localDay(cycle.start, cycle.timezone_offset),
  };
}

/**
 * Whether this is the cycle someone is living in now. WHOOP leaves the last
 * cycle open when the band comes off, so one begun over two days ago is not.
 */
export function isCurrentCycle(cycle: { start: string; end?: string | null }, now: Date): boolean {
  const age = now.getTime() - Date.parse(cycle.start);
  return cycle.end == null && age >= 0 && age <= 2 * DAY_MS;
}

/**
 * Each record once, in its latest version: WHOOP can serve two while it is
 * rescoring. Of two written at the same time a broken one does not count.
 */
function latestVersions<T extends { updated_at: string }, K>(
  records: T[],
  keyOf: (record: T) => K
): Map<K, T> {
  const latest = new Map<K, T>();
  for (const record of records) {
    const known = latest.get(keyOf(record));
    const later = known ? Date.parse(record.updated_at) - Date.parse(known.updated_at) : 1;
    if (later > 0 || (later === 0 && known && isBroken(known))) latest.set(keyOf(record), record);
  }
  return latest;
}

/** WHOOP's clock may be ahead of ours by this much, so a record just written is not from the future. */
const CLOCK_DIFFERENCE_MS = 5 * 60_000;

/** Keep one version of each record that has happened, and count the others as excluded. */
function keepPast<T extends { updated_at: string }>(
  { records, quality }: AnalyticsSource<T>,
  now: Date,
  keyOf: (record: T) => unknown,
  happened: (record: T) => boolean
): T[] {
  const written = records.filter((record) => isWritten(record.updated_at, now));
  const versions = [...latestVersions(written, keyOf).values()];
  const past = versions.filter(happened);
  exclude(quality, "future", records.length - written.length + versions.length - past.length);
  return past;
}

function isWritten(timestamp: string, now: Date): boolean {
  return Date.parse(timestamp) <= now.getTime() + CLOCK_DIFFERENCE_MS;
}

type Version = { updated_at: string };
type Key = number | string;

/** Whether one version was written after another, or after none. */
function isLater(version: Version, other: Version | undefined): boolean {
  return !other || Date.parse(version.updated_at) > Date.parse(other.updated_at);
}

/**
 * Compare the versions that cannot be used with the others, by the rules of
 * keepPast. One that is the latest takes the place of the earlier ones, whose
 * figures no longer hold. One that has a later version is no loss.
 *
 * @param lostKeyOf - What keyOf tells, of a record that cannot be used
 * @param standIn - What the version before a lost one still tells of the record, by default nothing
 */
function weighLost<T extends Version>(
  source: AnalyticsSource<T>,
  now: Date,
  keyOf: (record: T) => Key,
  lostKeyOf: (record: Whereabouts) => Key | undefined,
  standIn?: (earlier: T) => T
): void {
  const { records, lost, quality } = source;
  const isComparable = (record: Whereabouts): record is Whereabouts & Version =>
    record.updated_at !== undefined && lostKeyOf(record) !== undefined;
  const isPresent = ({ updated_at }: Whereabouts): boolean =>
    !updated_at || isWritten(updated_at, now);

  const written = lost.filter(isPresent);
  const losses = latestVersions(written.filter(isComparable), lostKeyOf);
  const known = latestVersions(records.filter(isPresent), keyOf);
  const kept = records.filter((record) => {
    const loss = losses.get(keyOf(record));
    return !loss || !isLater(loss, record);
  });
  for (const [key, record] of known) {
    const loss = losses.get(key);
    if (!loss) continue;
    if (!isLater(loss, record)) losses.delete(key);
    else if (standIn && losses.delete(key)) kept.push(standIn(record));
  }

  source.records = kept;
  source.lost = [...written.filter((record) => !isComparable(record)), ...losses.values()];
  exclude(quality, "future", lost.length - written.length);
  discount(quality, "invalid", lost.length - source.lost.length);
  if (!kept.length && records.length) quality.status = "invalid";
}

/** Leave out intervals that end no later than they start, as records that broke the format. */
function dropImpossible<T extends { start: string; end?: string | null }>({
  records,
  lost,
  quality,
}: AnalyticsSource<T>): T[] {
  const isPossible = ({ start, end }: T): boolean => !end || Date.parse(start) < Date.parse(end);
  const possible = records.filter(isPossible);
  lost.push(...records.filter((record) => !isPossible(record)).map(whereaboutsOf));
  exclude(quality, "invalid", records.length - possible.length);
  if (!possible.length && records.length) quality.status = "invalid";
  return possible;
}

/**
 * Reduce what was read to what holds now: each record once, in its latest
 * version, nothing from the future and no interval that cannot be. A cycle
 * whose end is still to come is an open one. Every tool starts from here, so
 * none counts a record another leaves out.
 */
export function keepCurrent(sources: RecordSources, now: Date): void {
  const { cycle, sleep, recovery, workout } = sources;
  const past = (timestamp: string): boolean => Date.parse(timestamp) <= now.getTime();
  const isOver = (record: { end: string }): boolean => past(record.end);
  cycle.records = dropImpossible(cycle);
  sleep.records = dropImpossible(sleep);
  workout.records = dropImpossible(workout);
  const idOf = <K>({ id }: { id: K }): K => id;
  const lostIdOf = ({ id }: Whereabouts): Key | undefined => id;
  weighLost(cycle, now, idOf, lostIdOf);
  // A night whose figures are lost is still a night, and no shorter rest may pass for it.
  weighLost(sleep, now, idOf, lostIdOf, withoutScore);
  weighLost(workout, now, idOf, lostIdOf);
  weighLost(
    recovery,
    now,
    ({ cycle_id }) => cycle_id,
    ({ cycleId }) => cycleId
  );
  cycle.records = keepPast(
    cycle,
    now,
    ({ id }) => id,
    ({ start }) => past(start)
  ).map((record) => (record.end && !past(record.end) ? { ...record, end: null } : record));
  sleep.records = keepPast(sleep, now, ({ id }) => id, isOver);
  workout.records = keepPast(workout, now, ({ id }) => id, isOver);
  recovery.records = keepPast(
    recovery,
    now,
    ({ cycle_id }) => cycle_id,
    ({ created_at }) => isWritten(created_at, now)
  );
}

/** When and where the person was seen. */
export interface Sighting {
  at: number;
  offset: string;
}

/**
 * Where the records of a source saw the person, by the same rules of which
 * record holds now, but whatever their measurements are.
 */
export function sightingsOf(
  { places }: Pick<AnalyticsSource<unknown>, "places">,
  now: Date,
  momentOf: (place: Place) => string | null | undefined
): Sighting[] {
  const source = { ...nothingRead(), records: places };
  const possible = { ...source, records: dropImpossible(source) };
  const timeOf = (place: Place): number => Date.parse(momentOf(place) ?? "");
  return keepPast(
    possible,
    now,
    ({ id }) => id,
    (place) => timeOf(place) <= now.getTime()
  ).map((place) => ({ at: timeOf(place), offset: place.timezone_offset }));
}

function groupByCycle(sleeps: Iterable<SleepRecord>): Map<number, SleepRecord[]> {
  const groups = new Map<number, SleepRecord[]>();
  for (const sleep of sleeps) {
    groups.set(sleep.cycle_id, [...(groups.get(sleep.cycle_id) ?? []), sleep]);
  }
  return groups;
}

/** Whether a cycle was open at a time, up to now while it has not ended. */
export function wasOpen(cycle: CycleRecord, time: string, now: Date): boolean {
  const at = Date.parse(time);
  const end = cycle.end ? Date.parse(cycle.end) : now.getTime();
  return at >= Date.parse(cycle.start) && at < end;
}

/** Whether every record of a source was read, but for lost ones that belong elsewhere. */
function noneMissing(
  { lost, quality }: AnalyticsSource<unknown>,
  mayBelong: (record: Whereabouts) => boolean
): boolean {
  return !quality.truncated && !lost.some(mayBelong);
}

/** The ids of all sleeps known to be of the daytime, whether or not their figures hold. */
function napIds({ records, lost }: RecordSources["sleep"]): Set<unknown> {
  const isNap = ({ nap }: { nap?: boolean | undefined }): boolean => nap === true;
  return new Set([
    ...records.filter(isNap).map(({ id }) => id),
    ...lost.filter(isNap).map(({ id }) => id),
  ]);
}

/**
 * Group current records (see keepCurrent) by the cycle they belong to, newest
 * cycle first. A cycle whose own record is missing is still a day if its main
 * sleep was read. A recovery must name one of its cycle's nights; only when
 * none was read and one may be missing, its cycle id is enough, unless it names
 * a sleep of the daytime.
 *
 * @param now - Upper bound for the still-open cycle when assigning workouts.
 */
export function joinByCycle(sources: RecordSources, now: Date): CycleDay[] {
  const cycles = new Map(sources.cycle.records.map((cycle) => [cycle.id, cycle]));
  const sleeps = groupByCycle(sources.sleep.records);
  const recoveries = new Map(
    sources.recovery.records.map((recovery) => [recovery.cycle_id, recovery])
  );
  const naps = napIds(sources.sleep);

  const days: Array<CycleDay & { start: number }> = [];
  for (const cycleId of new Set([...cycles.keys(), ...sleeps.keys()])) {
    const cycle = cycles.get(cycleId);
    const own = sleeps.get(cycleId) ?? [];
    const main = own.filter((record) => !record.nap).sort(byMainSleep);
    const sleep = main[0];
    const opened = cycle ?? sleep;
    if (!opened) continue;
    const candidate = recoveries.get(cycleId);
    const sleepsKnown =
      !own.some(isBroken) &&
      noneMissing(sources.sleep, (lost) => (lost.cycleId ?? cycleId) === cycleId);
    const linked =
      candidate &&
      (main.length
        ? main.some((record) => record.id === candidate.sleep_id)
        : !sleepsKnown && !naps.has(candidate.sleep_id));
    const recovery = linked ? candidate : undefined;
    days.push({
      start: Date.parse(opened.start),
      ...(sleep
        ? { date: localDay(sleep.end, sleep.timezone_offset), dateEstimated: false }
        : dayWithoutSleep(opened, recovery)),
      cycleId,
      cycle,
      sleep,
      naps: own.filter((record) => record.nap),
      recovery,
      workouts: sources.workout.records.filter(
        (workout) => cycle && wasOpen(cycle, workout.start, now)
      ),
      sleepsKnown,
      // Without its cycle there is no telling which workouts belong to the day.
      workoutsKnown:
        !!cycle &&
        noneMissing(sources.workout, ({ start }) => !start || wasOpen(cycle, start, now)),
    });
  }
  return days
    .sort(
      (left, right) =>
        right.start - left.start ||
        byMainSleep(left.sleep, right.sleep) ||
        left.cycleId - right.cycleId
    )
    .map(({ start: _, ...day }) => day);
}
