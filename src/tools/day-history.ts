/**
 * Days of WHOOP history for the analytical tools: which local days a request
 * means, the records behind each of them, and what is missing.
 *
 * A day is the local calendar day you woke up in, for every tool alike. The
 * offset that defines "today" is known only from the records, so a little more
 * than the range is read and the exact days are chosen afterwards.
 */

import type { WhoopClient } from "../api/client.js";
import {
  ENDPOINT_CYCLE,
  ENDPOINT_RECOVERY,
  ENDPOINT_SLEEP,
  ENDPOINT_WORKOUT,
} from "../api/endpoints.js";
import {
  consistentSleepSchema,
  cycleRecordSchema,
  recoveryRecordSchema,
  workoutRecordSchema,
} from "../api/record-schemas.js";
import { CYCLE_TTL_MS, DYNAMIC_TTL_MS } from "../resources/index.js";
import {
  addDays,
  assessScore,
  daysFrom,
  discount,
  exclude,
  finishQuality,
  HOUR_MS,
  loadAnalyticsSource,
  loadNewest,
  localDay,
  localTime,
  newestComplete,
  nothingRead,
  observedPeriod,
  reachesBack,
  warningsOf,
  type AnalyticsSource,
  type DataQuality,
  type SourceQuality,
} from "./analytics-utils.js";
import {
  agreed,
  isBroken,
  placeOf,
  type RecordSchema,
  type Remainder,
  type Whereabouts,
} from "./record-versions.js";
import {
  byMainSleep,
  CYCLE_REMAINDER,
  joinByCycle,
  keepCurrent,
  needsRecoveryDate,
  sightingsOf,
  SLEEP_REMAINDER,
  wasOpen,
  type CycleDay,
  type RecordSources,
  type Sighting,
  type SleepRecord,
  type WorkoutRecord,
} from "./daily-rows.js";
import { dayValues, settledValue, type DayMetric, type DayValues } from "./day-values.js";
import { InvalidDateExpression, resolveDateExpression } from "./date-utils.js";
import { linearRegression, mean, type LinearRegressionResult } from "./stats-utils.js";

// ---------------------------------------------------------------------------
// Ranges
// ---------------------------------------------------------------------------

/** Local days YYYY-MM-DD, both included. */
export interface DayRange {
  start: string;
  end: string;
}

/** Chooses the days, given a Date whose UTC fields show the local wall clock. */
export type RangeFor = (localNow: Date) => DayRange;

/** The last days up to and including today. */
export function lastDays(localNow: Date, days: number): DayRange {
  const today = localNow.toISOString().slice(0, 10);
  return { start: addDays(today, 1 - days), end: today };
}

/** Days from a date or expression such as "last month" on, but none after today. */
function daysSince(expression: string, days: number, localNow: Date): DayRange {
  const start = resolveDateExpression(expression, localNow).start.slice(0, 10);
  const today = localNow.toISOString().slice(0, 10);
  const end = addDays(start, days - 1);
  return { start, end: end < today ? end : today };
}

/** The days asked for: from a start on when one was given, even an empty one, else the last ones. */
export function daysAsked(start: string | undefined, days: number): RangeFor {
  return (localNow) =>
    start === undefined ? lastDays(localNow, days) : daysSince(start, days, localNow);
}

function within(range: DayRange, date: string): boolean {
  return date >= range.start && date <= range.end;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

export type DaySource = "cycle" | "sleep" | "recovery" | "workout";

/** One cycle with its records and the figures taken from them. */
export type HistoryDay = CycleDay & { values: DayValues };

export interface DayHistory {
  now: Date;
  /** Local day of `now`, by the offset of the latest record (UTC without one). */
  today: string;
  range: DayRange;
  /** Every cycle that was read, newest first, with the days around the range. */
  days: HistoryDay[];
  workouts: WorkoutRecord[];
  /** Quality of the collections that were asked for, everything read counted as used. */
  sources: Partial<Record<DaySource, SourceQuality>>;
  /** Incomplete sources read only to establish dates, outside the measured period. */
  dateIssues?: Record<string, SourceQuality>;
  /** Of each record that broke the format the day that lacks it, if that can be told. */
  gaps: Partial<Record<DaySource, Array<string | undefined>>>;
}

export interface HistoryRequest {
  rangeFor: RangeFor;
  /** Collections to read besides cycles and sleeps, which define the days. */
  sources?: DaySource[];
  /** The collection without which the tool has no answer; its failure is thrown. */
  essential?: DaySource;
  /** Days of history to read before the range, for norms. */
  daysBefore?: number;
}

/**
 * The days a request means where the clock shows `localNow`.
 *
 * @throws InvalidDateExpression when not even the first of them has come
 */
function rangeAt(rangeFor: RangeFor, localNow: Date): DayRange {
  const range = rangeFor(localNow);
  if (range.start > localNow.toISOString().slice(0, 10))
    throw new InvalidDateExpression(`The period starts on ${range.start}, which has not come yet.`);
  return range;
}

interface Reading {
  /** The widest span of UTC time the range can mean, whatever the local offset is. */
  period: DayRange;
  /** Whether the answer depends on where the person is: other days are meant, or none have come. */
  local: boolean;
}

function planReading({ rangeFor, daysBefore = 0 }: HistoryRequest, now: Date): Reading {
  // First where the day is latest: a day that has not come even there has come nowhere.
  const aheadOfUtc = rangeAt(rangeFor, new Date(now.getTime() + 14 * HOUR_MS));
  const whereDayIsEarliest = new Date(now.getTime() - 12 * HOUR_MS);
  const behindUtc = rangeFor(whereDayIsEarliest);
  const start = behindUtc.start < aheadOfUtc.start ? behindUtc.start : aheadOfUtc.start;
  const end = behindUtc.end > aheadOfUtc.end ? behindUtc.end : aheadOfUtc.end;
  // Two more days on either side: a night starts the evening before its day,
  // and a cycle ends the evening after it.
  const until = Date.parse(`${addDays(end, 3)}T00:00:00Z`);
  return {
    period: {
      start: `${addDays(start, -2 - daysBefore)}T00:00:00.000Z`,
      end: new Date(Math.min(now.getTime(), until)).toISOString(),
    },
    local:
      behindUtc.start !== aheadOfUtc.start ||
      behindUtc.end !== aheadOfUtc.end ||
      behindUtc.start > whereDayIsEarliest.toISOString().slice(0, 10),
  };
}

/** The newest sleeps, further back than usual when what was read is not yet enough. */
export function loadNewestSleeps(
  client: WhoopClient,
  isEnough: (source: AnalyticsSource<SleepRecord>) => boolean = (source) => reachesBack(source)
): Promise<AnalyticsSource<SleepRecord>> {
  return loadNewest(client, ENDPOINT_SLEEP, DYNAMIC_TTL_MS, {
    schema: consistentSleepSchema,
    remainder: SLEEP_REMAINDER,
    isEnough,
  });
}

/**
 * The newest records of each collection that tells where the person is, from the
 * cache that the resources share. Cycles and sleeps are kept whatever their
 * measurements hold: get_today reports a broken one when it is chosen, and an
 * older record never replaces it.
 *
 * @param known - Collections already read up to now, which are not asked again
 */
export async function loadNewestPages(
  client: WhoopClient,
  now: Date,
  known: ReadonlySet<DaySource> = new Set()
): Promise<Pick<RecordSources, "cycle" | "sleep" | "workout">> {
  // Judge a copy. A failed continuation must retain the original page and exclusion counts.
  const complete = (
    page: Pick<RecordSources, "cycle"> | Pick<RecordSources, "workout">
  ): boolean => {
    const current: RecordSources = {
      cycle: nothingRead(),
      sleep: nothingRead(),
      workout: nothingRead(),
      recovery: nothingRead(),
      ...page,
    };
    keepCurrent(current, now);
    return newestComplete("cycle" in page ? current.cycle : current.workout);
  };
  const copy = <T>(source: AnalyticsSource<T>): AnalyticsSource<T> => ({
    ...source,
    quality: { ...source.quality, exclusions: { ...source.quality.exclusions } },
  });
  const [cycle, sleep, workout] = await Promise.all([
    known.has("cycle")
      ? nothingRead()
      : loadNewest(client, ENDPOINT_CYCLE, CYCLE_TTL_MS, {
          schema: cycleRecordSchema,
          remainder: CYCLE_REMAINDER,
          isEnough: (source) => complete({ cycle: copy(source) }),
        }),
    known.has("sleep") ? nothingRead() : loadNewestSleeps(client),
    known.has("workout")
      ? nothingRead()
      : loadNewest(client, ENDPOINT_WORKOUT, DYNAMIC_TTL_MS, {
          schema: workoutRecordSchema,
          isEnough: (source) => complete({ workout: copy(source) }),
        }),
  ]);
  return { cycle, sleep, workout };
}

/** Collections whose records tell where the person was. */
type Places = Record<"cycle" | "sleep" | "workout", Pick<AnalyticsSource<unknown>, "places">>;

/**
 * What WHOOP recorded last: when and where the person was last seen. A cycle
 * counts from its start, a sleep or a workout from its end, so a cycle begun
 * before a flight does not outweigh a night or a workout after it. A record
 * with a broken measurement counts, since its time and offset are known.
 */
function lastSeen(read: Places[], now: Date): Sighting | undefined {
  const allOf = (name: keyof Places): Pick<AnalyticsSource<unknown>, "places"> => ({
    places: read.flatMap((sources) => sources[name].places),
  });
  const [first, ...rest] = [
    ...sightingsOf(allOf("cycle"), now, ({ start }) => start),
    ...sightingsOf(allOf("sleep"), now, ({ end }) => end),
    ...sightingsOf(allOf("workout"), now, ({ end }) => end),
  ];
  return first && rest.reduce((latest, record) => (record.at > latest.at ? record : latest), first);
}

/** Offset of what WHOOP recorded last, UTC when nothing was recorded. */
export function latestOffset(read: Places[], now: Date): string {
  return lastSeen(read, now)?.offset ?? "Z";
}

/**
 * Offset of what WHOOP recorded last, which get_today finds on the newest pages.
 * After days without a synchronisation the period that was read holds nothing,
 * or only a cycle opened before it, perhaps before a flight. Then the newest
 * pages tell, as they do there.
 */
async function offsetSince(
  start: string,
  read: Places[],
  now: Date,
  readNewest: () => Promise<Places>
): Promise<string> {
  const seen = lastSeen(read, now);
  if (seen && seen.at >= Date.parse(start)) return seen.offset;
  return latestOffset([...read, await readNewest()], now);
}

/** A normal early stop on a newest page is complete for the local clock. */
function clockIssues(
  pages: Pick<RecordSources, "cycle" | "sleep" | "workout">,
  loaded: RecordSources,
  wanted: Set<DaySource>,
  now: Date
): Record<string, SourceQuality> {
  // Judge missing offsets only on current versions, just as for metrics.
  keepCurrent({ ...pages, recovery: nothingRead() }, now);
  const issues: Record<string, SourceQuality> = {};
  for (const name of ["cycle", "sleep", "workout"] as const) {
    const source = pages[name];
    const { quality } = source;
    const unknownPlace = source.lost.some((record) => !placeOf(record));
    const complete = name === "sleep" ? reachesBack(source) : newestComplete(source);
    if (!source.error && !unknownPlace && complete) continue;
    if (wanted.has(name) && loaded[name].error) continue;
    issues[wanted.has(name) ? `date_${name}` : name] =
      unknownPlace && !source.error
        ? { ...quality, status: "invalid", truncated: !complete }
        : quality;
  }
  return issues;
}

/** Judge all that was read. Broken records were kept for their time and place, not as used. */
function assessRead({ records, quality }: AnalyticsSource<{ updated_at: string }>): void {
  const usable = records.filter((record) => !isBroken(record));
  exclude(quality, "invalid", records.length - usable.length);
  finishQuality(quality, usable);
}

/** The local days that lack a record of this source, one entry for each that broke the format. */
function gapsIn(
  name: DaySource,
  { lost, records }: AnalyticsSource<object>,
  days: HistoryDay[],
  now: Date
): Array<string | undefined> {
  const dayOf = (record: Whereabouts): string | undefined => {
    const { start, timezone_offset: offset } = record;
    const cycleId = name === "cycle" ? record.id : record.cycle_id;
    if (name !== "workout") return days.find((day) => day.cycleId === cycleId)?.date;
    if (!start) return undefined;
    const own = days.find(({ cycle }) => cycle && wasOpen(cycle, start, now));
    return own?.date ?? (offset && localDay(start, offset));
  };
  return [
    ...lost.map((record) => agreed(record, dayOf)),
    // A broken sleep stays in its cycle, whatever its versions say of its time.
    ...records.filter(isBroken).map(dayOf),
  ];
}

/**
 * Read the days a tool is asked about.
 *
 * @throws WHOOP's error when neither cycles nor sleeps can be read, since nothing
 *   else tells which day a value belongs to, or when the essential collection cannot;
 *   InvalidDateExpression when the range begins after today.
 */
export async function loadDayHistory(
  client: WhoopClient,
  request: HistoryRequest,
  now: Date
): Promise<DayHistory> {
  const { period, local } = planReading(request, now);
  const wanted = new Set<DaySource>(["cycle", "sleep", ...(request.sources ?? [])]);
  const readUpToNow = period.end === now.toISOString() ? wanted : undefined;
  const read = async <T extends object>(
    endpoint: string,
    schema: RecordSchema<T>,
    remainder?: Remainder<T>
  ): Promise<AnalyticsSource<T>> =>
    period.start < period.end
      ? loadAnalyticsSource(client, endpoint, period, schema, remainder)
      : nothingRead();
  const load = async <T extends object>(
    name: DaySource,
    endpoint: string,
    schema: RecordSchema<T>,
    remainder?: Remainder<T>
  ): Promise<AnalyticsSource<T>> =>
    wanted.has(name) ? read(endpoint, schema, remainder) : nothingRead();

  const [newest, cycle, sleep, recovery, workout] = await Promise.all([
    // A tool that needs no workouts would else miss a flight that get_today knows of.
    local ? loadNewestPages(client, now, readUpToNow) : undefined,
    load("cycle", ENDPOINT_CYCLE, cycleRecordSchema),
    load("sleep", ENDPOINT_SLEEP, consistentSleepSchema, SLEEP_REMAINDER),
    load("recovery", ENDPOINT_RECOVERY, recoveryRecordSchema),
    load("workout", ENDPOINT_WORKOUT, workoutRecordSchema),
  ]);
  const loaded = { cycle, sleep, recovery, workout };
  const failed = (name: DaySource): boolean => loaded[name].quality.status === "fetch_failed";
  if (failed("cycle") && failed("sleep")) throw cycle.error;
  if (request.essential && failed(request.essential)) throw loaded[request.essential].error;

  keepCurrent(loaded, now);
  // A cycle whose sleep is unknown is dated by its recovery, whether or not the tool shows any.
  if (!wanted.has("recovery") && needsRecoveryDate(sleep)) {
    loaded.recovery = await read(ENDPOINT_RECOVERY, recoveryRecordSchema);
    keepCurrent(loaded, now);
    const { error, quality, lost } = loaded.recovery;
    if (error || quality.truncated || lost.length) wanted.add("recovery");
  }
  const dateIssues = newest ? clockIssues(newest, loaded, wanted, now) : {};
  const offset = newest
    ? await offsetSince(period.start, [loaded, newest], now, async () => {
        const extra = await loadNewestPages(client, now);
        Object.assign(dateIssues, clockIssues(extra, loaded, wanted, now));
        return extra;
      })
    : latestOffset([loaded], now);
  const localNow = localTime(now.toISOString(), offset);
  for (const source of Object.values(loaded)) assessRead(source);
  const days = joinByCycle(loaded, now).map((day) => ({ ...day, values: dayValues(day) }));
  return {
    now,
    today: localNow.toISOString().slice(0, 10),
    range: rangeAt(request.rangeFor, localNow),
    days,
    workouts: workout.records,
    dateIssues,
    sources: Object.fromEntries([...wanted].map((name) => [name, loaded[name].quality])),
    gaps: Object.fromEntries(
      [...wanted].map((name) => [name, gapsIn(name, loaded[name], days, now)])
    ),
  };
}

// ---------------------------------------------------------------------------
// Choosing
// ---------------------------------------------------------------------------

/**
 * One day per date, newest first. A date on which WHOOP opened two cycles is
 * told by the one with the main sleep, as a cycle with two sleeps is. While that
 * one waits for its score, the date has no sleep yet.
 */
export function onePerDate(days: HistoryDay[]): HistoryDay[] {
  const chosen = new Map<string, HistoryDay>();
  for (const day of days) {
    const known = chosen.get(day.date);
    if (!known || byMainSleep(day.sleep, known.sleep) < 0) chosen.set(day.date, day);
  }
  return [...chosen.values()].sort((left, right) => right.date.localeCompare(left.date));
}

/** The days of the range, newest first and one per date. */
export function daysInRange({ days, range }: DayHistory): HistoryDay[] {
  return onePerDate(days.filter((day) => within(range, day.date)));
}

/** Workouts of the range, each on the day of its cycle or else on its own local day. */
export function workoutsInRange({ days, workouts, range }: DayHistory): WorkoutRecord[] {
  const dayOf = new Map(days.flatMap((day) => day.workouts.map(({ id }) => [id, day.date])));
  return workouts.filter((workout) =>
    within(range, dayOf.get(workout.id) ?? localDay(workout.start, workout.timezone_offset))
  );
}

/** The value of a metric on one day. */
export interface DayPoint {
  date: string;
  value: number;
}

/** The days on which a metric was measured and is final, oldest first. */
export function pointsOf(days: HistoryDay[], metric: DayMetric): DayPoint[] {
  return days
    .flatMap(({ date, values }) => {
      const value = settledValue(values, metric);
      return value === null ? [] : [{ date, value }];
    })
    .sort((left, right) => left.date.localeCompare(right.date));
}

/** Average of a metric over the days that have it, or null when none does. */
export function averageOf(days: HistoryDay[], metric: DayMetric): number | null {
  const points = pointsOf(days, metric);
  return points.length ? mean(points.map((point) => point.value)) : null;
}

/** On how many days a metric was measured, so on how many its average rests. */
export function measuredDays(days: HistoryDay[], metric: DayMetric): number {
  return pointsOf(days, metric).length;
}

/** Change per day and how well a line fits, days without a value left as gaps. */
export function regressionOf(points: DayPoint[]): LinearRegressionResult {
  const first = points[0];
  if (!first) return { slope: 0, r2: 0 };
  return linearRegression(
    points.map((point) => point.value),
    points.map((point) => daysFrom(first.date, point.date))
  );
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

/** How days are dated, for the notes of every tool built on them. */
export const DAY_RULE =
  "Days are local days, named by the day of waking up, which is this server's rule and not a WHOOP field; recorded offsets define them, and the most recent record that was read defines today. A cycle whose sleep is unknown is dated twelve hours after its start, or by its recovery if that was written on an earlier day, so that date is an estimate.";

/** What is ours and what is WHOOP's, for the notes of every tool that computes. */
export const OWN_STATISTICS =
  "Averages, trends, norms, percentiles, changes and their thresholds are this server's statistics over WHOOP records, not WHOOP scores.";

/** What records_used means, for the notes of every tool that tells it. */
export const RECORDS_USED =
  "records_used counts only records that WHOOP has scored, and of sleeps only the main one of a cycle. Times of sleep, naps, steps, and the number and length of workouts are known before a score, so a source can be pending with no record used and still have given them.";

const LIMITATIONS = [
  DAY_RULE,
  OWN_STATISTICS,
  "WHOOP strain is not a linear scale: strains must not be added up, and a change of strain is in points, never in percent.",
  "Strain and steps of the open cycle are left out of averages and trends; its sleep and recovery count.",
  "A day with two WHOOP cycles is told by the one with the longest sleep that has or can still get a score; get_daily_metrics lists both.",
  "Records fetched include the days around the period; records used and exclusions do not.",
  RECORDS_USED,
];

type Scored = { score_state: string; score?: unknown; updated_at: string };

/** Count the scored records as used and say why each of the others was not. */
function tally(quality: SourceQuality | undefined, records: Array<Scored | undefined>): void {
  if (!quality) return;
  const used: Scored[] = [];
  for (const record of records) {
    // One that broke the format is counted by its day, see countGaps.
    if (!record || isBroken(record)) continue;
    const status = assessScore(quality, record);
    if (status === "available") used.push(record);
    else if (status !== "invalid") exclude(quality, status);
  }
  finishQuality(quality, used);
}

/** Count as invalid only what the days on show lack, and what may belong to them. */
function countGaps(
  quality: SourceQuality | undefined,
  gaps: Array<string | undefined> = [],
  isShown: (date: string) => boolean
): void {
  if (!quality?.exclusions["invalid"]) return;
  const elsewhere = gaps.filter((date) => date !== undefined && !isShown(date)).length;
  discount(quality, "invalid", elsewhere);
}

/**
 * Quality of each source, counting only the records of the days in range.
 *
 * @param listed - The days on show, for a tool that shows open and second cycles as they are
 */
function assessedSources(
  history: DayHistory,
  listed?: HistoryDay[]
): Partial<Record<DaySource, SourceQuality>> {
  const sources = structuredClone(history.sources);
  const chosen = listed ?? daysInRange(history);
  const inRange = history.days.filter((day) => within(history.range, day.date));
  const isShown = (date: string): boolean =>
    within(history.range, date) || chosen.some((day) => day.date === date);
  for (const name of Object.keys(sources) as DaySource[])
    countGaps(sources[name], history.gaps[name], isShown);
  const open = listed ? [] : chosen.filter((day) => day.values.cycle_complete === false);
  if (sources.cycle && !listed) {
    exclude(sources.cycle, "second_cycle_same_day", inRange.length - chosen.length);
    exclude(sources.cycle, "open_cycle", open.length);
  }
  tally(
    sources.cycle,
    chosen.filter((day) => !open.includes(day)).map((day) => day.cycle)
  );
  tally(
    sources.sleep,
    chosen.map((day) => day.sleep)
  );
  tally(
    sources.recovery,
    chosen.map((day) => day.recovery)
  );
  // A day on show outside the range brings its workouts along.
  const workouts = [...(listed ?? []).flatMap((day) => day.workouts), ...workoutsInRange(history)];
  tally(sources.workout, [...new Map(workouts.map((record) => [record.id, record])).values()]);
  return sources;
}

/** Fewer measured days than this are described, but not called a trend. */
export const MIN_TREND_DAYS = 4;

export const TREND_RULE = `A trend is told from ${MIN_TREND_DAYS} measured days on. This is this server's rule, not a WHOOP standard.`;

interface Evidence {
  warnings?: string[];
  data_quality: DataQuality;
}

/**
 * What an answer rests on: the same block in every tool built on days.
 *
 * @param listed - The days on show, for a tool that shows open and second cycles as they are
 */
export function evidence(
  history: DayHistory,
  methodVersion: string,
  listed?: HistoryDay[]
): Evidence {
  const sources = { ...assessedSources(history, listed), ...history.dateIssues };
  return {
    ...warningsOf(sources),
    data_quality: {
      evaluated_at: history.now.toISOString(),
      requested_period: history.range,
      observed_period: observedPeriod(daysInRange(history).map((day) => day.date)),
      sources,
      method_version: methodVersion,
      limitations: [...LIMITATIONS, ...dateLimitations(history)],
    },
  };
}

/** Retain this warning when a tool supplies its own methodology notes. */
export function dateLimitations(history: DayHistory): string[] {
  return Object.keys(history.dateIssues ?? {}).length
    ? ["The current time zone could not be confirmed. Local dates may be estimates."]
    : [];
}

/** The evidence of an answer that tells a trend. */
export function trendEvidence(history: DayHistory, methodVersion: string): Evidence {
  const { data_quality, ...rest } = evidence(history, methodVersion);
  const limitations = [...data_quality.limitations, TREND_RULE];
  return { ...rest, data_quality: { ...data_quality, limitations } };
}

/** The evidence of several histories as one, each source named after its history. */
export function jointEvidence(
  histories: Record<string, DayHistory>,
  methodVersion: string
): Evidence {
  const parts = Object.entries(histories).map(
    ([name, history]) => [name, evidence(history, methodVersion).data_quality] as const
  );
  const span = (periods: Array<DayRange | null>): DayRange | null =>
    observedPeriod(periods.flatMap((period) => (period ? [period.start, period.end] : [])));
  const sources = Object.fromEntries(
    parts.flatMap(([name, quality]) =>
      Object.entries(quality.sources).map(([source, own]) => [`${name}_${source}`, own])
    )
  );
  const [first] = parts;
  if (!first) throw new RangeError("Joint evidence needs at least one history.");
  return {
    ...warningsOf(sources),
    data_quality: {
      ...first[1],
      limitations: [...new Set(parts.flatMap(([, quality]) => quality.limitations))],
      requested_period:
        span(parts.map(([, quality]) => quality.requested_period)) ?? first[1].requested_period,
      observed_period: span(parts.map(([, quality]) => quality.observed_period)),
      sources,
    },
  };
}
