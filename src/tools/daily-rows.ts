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
import { DAY_MS, exclude, HOUR_MS, localDay, type AnalyticsSource } from "./analytics-utils.js";

export type CycleRecord = z.infer<typeof cycleRecordSchema>;
export type SleepRecord = z.infer<typeof sleepRecordSchema>;
export type RecoveryRecord = z.infer<typeof recoveryRecordSchema>;
export type WorkoutRecord = z.infer<typeof workoutRecordSchema>;

/** The records of one account over some time, in any order. */
export interface WhoopRecords {
  cycles: CycleRecord[];
  sleeps: SleepRecord[];
  recoveries: RecoveryRecord[];
  workouts: WorkoutRecord[];
}

/** The four collections as they were read, each with its quality. */
export interface RecordSources {
  cycle: AnalyticsSource<CycleRecord>;
  sleep: AnalyticsSource<SleepRecord>;
  recovery: AnalyticsSource<RecoveryRecord>;
  workout: AnalyticsSource<WorkoutRecord>;
}

export interface CycleDay {
  /** Local YYYY-MM-DD you woke up in this cycle; an estimate while `sleep` is undefined. */
  date: string;
  cycleId: number;
  /** Undefined when only the cycle's sleep could be read. */
  cycle: CycleRecord | undefined;
  /**
   * The cycle's main (non-nap) sleep. Of several, the longest that has a score or
   * is waiting for one: the shorter part of a night must not pass for all of it
   * while WHOOP is still scoring the rest.
   */
  sleep: SleepRecord | undefined;
  naps: SleepRecord[];
  /** Recovery WHOOP scored from this cycle's main sleep. */
  recovery: RecoveryRecord | undefined;
  /** Workouts that started while this cycle was open. */
  workouts: WorkoutRecord[];
}

/** WHOOP will never score it, unlike a sleep whose score is still to come. */
function isUnscorable(record: { score_state: string }): boolean {
  return record.score_state === "UNSCORABLE";
}

function duration(record: { start: string; end: string }): number {
  return Date.parse(record.end) - Date.parse(record.start);
}

/**
 * Local day a cycle covers when its sleep is unknown. A cycle starts at
 * bedtime, so twelve hours later usually falls in the day you woke up. A
 * recovery is written once the sleep is over, so its day is the latest possible.
 */
function estimatedDay(
  cycle: { start: string; timezone_offset: string },
  recovery: RecoveryRecord | undefined
): string {
  const later = new Date(Date.parse(cycle.start) + 12 * HOUR_MS).toISOString();
  const covered = localDay(later, cycle.timezone_offset);
  const written = recovery && localDay(recovery.created_at, cycle.timezone_offset);
  return written !== undefined && written < covered ? written : covered;
}

/**
 * Whether this is the cycle someone is living in now. WHOOP leaves the last
 * cycle open when the band comes off, so one begun over two days ago is not.
 */
export function isCurrentCycle(cycle: { start: string; end?: string | null }, now: Date): boolean {
  const age = now.getTime() - Date.parse(cycle.start);
  return cycle.end == null && age >= 0 && age <= 2 * DAY_MS;
}

/** Each record once, in its latest version: WHOOP can serve two while it is rescoring. */
function latestVersions<T extends { updated_at: string }, K>(
  records: T[],
  keyOf: (record: T) => K
): Map<K, T> {
  const latest = new Map<K, T>();
  for (const record of records) {
    const known = latest.get(keyOf(record));
    if (!known || Date.parse(known.updated_at) < Date.parse(record.updated_at))
      latest.set(keyOf(record), record);
  }
  return latest;
}

/** Keep one version of each record that has happened, and count the others as excluded. */
function keepPast<T extends { updated_at: string }>(
  { records, quality }: AnalyticsSource<T>,
  keyOf: (record: T) => unknown,
  happened: (record: T) => boolean
): T[] {
  const versions = [...latestVersions(records, keyOf).values()];
  const past = versions.filter(happened);
  exclude(quality, "future", versions.length - past.length);
  return past;
}

/**
 * Reduce what was read to what holds now: each record once, in its latest
 * version, and nothing from the future. A cycle whose end is still to come is
 * an open one. Every tool starts from here, so none counts a record another
 * leaves out.
 */
export function keepCurrent(sources: RecordSources, now: Date): void {
  const { cycle, sleep, recovery, workout } = sources;
  const past = (timestamp: string): boolean => Date.parse(timestamp) <= now.getTime();
  const isOver = (record: { end: string }): boolean => past(record.end);
  cycle.records = keepPast(
    cycle,
    ({ id }) => id,
    ({ start }) => past(start)
  ).map((record) => (record.end && !past(record.end) ? { ...record, end: null } : record));
  sleep.records = keepPast(sleep, ({ id }) => id, isOver);
  workout.records = keepPast(workout, ({ id }) => id, isOver);
  recovery.records = [...latestVersions(recovery.records, ({ cycle_id }) => cycle_id).values()];
}

function groupByCycle(sleeps: Iterable<SleepRecord>): Map<number, SleepRecord[]> {
  const groups = new Map<number, SleepRecord[]>();
  for (const sleep of sleeps) {
    groups.set(sleep.cycle_id, [...(groups.get(sleep.cycle_id) ?? []), sleep]);
  }
  return groups;
}

/** Workouts that started between the start of a cycle and its end, or now while it is open. */
function workoutsDuring(
  cycle: CycleRecord | undefined,
  workouts: WorkoutRecord[],
  now: Date
): WorkoutRecord[] {
  if (!cycle) return [];
  const from = Date.parse(cycle.start);
  const to = cycle.end ? Date.parse(cycle.end) : now.getTime();
  return workouts.filter((workout) => {
    const start = Date.parse(workout.start);
    return start >= from && start < to;
  });
}

/**
 * Group current records (see keepCurrent) by the cycle they belong to, newest
 * cycle first. A cycle whose own record is missing is still a day if its main
 * sleep was read.
 *
 * @param now - Upper bound for the still-open cycle when assigning workouts.
 * @param sleepsComplete - False when sleeps could not all be read. A recovery
 *   must name one of its cycle's sleeps; only then its cycle id is enough.
 */
export function joinByCycle(records: WhoopRecords, now: Date, sleepsComplete: boolean): CycleDay[] {
  const cycles = new Map(records.cycles.map((cycle) => [cycle.id, cycle]));
  const sleeps = groupByCycle(records.sleeps);
  const recoveries = new Map(records.recoveries.map((recovery) => [recovery.cycle_id, recovery]));

  const days: Array<CycleDay & { start: number }> = [];
  for (const cycleId of new Set([...cycles.keys(), ...sleeps.keys()])) {
    const cycle = cycles.get(cycleId);
    const own = sleeps.get(cycleId) ?? [];
    const main = own
      .filter((record) => !record.nap)
      .sort(
        (left, right) =>
          Number(isUnscorable(left)) - Number(isUnscorable(right)) ||
          duration(right) - duration(left)
      );
    const sleep = main[0];
    const opened = cycle ?? sleep;
    if (!opened) continue;
    const candidate = recoveries.get(cycleId);
    const linked = main.length
      ? main.some((record) => record.id === candidate?.sleep_id)
      : !sleepsComplete;
    const recovery = linked ? candidate : undefined;
    days.push({
      start: Date.parse(opened.start),
      date: sleep ? localDay(sleep.end, sleep.timezone_offset) : estimatedDay(opened, recovery),
      cycleId,
      cycle,
      sleep,
      naps: own.filter((record) => record.nap),
      recovery,
      workouts: workoutsDuring(cycle, records.workouts, now),
    });
  }
  return days.sort((left, right) => right.start - left.start).map(({ start: _, ...day }) => day);
}
