/**
 * What the records WHOOP lists can be used for. It can serve several versions of one
 * record while it is rescoring. Which of them is the latest is judged by keepCurrent;
 * here those written at the same moment become one, so that nothing depends on the
 * order in which WHOOP lists records or writes their keys.
 */

import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { canonicalJson } from "../api/canonical-json.js";
import { offsetSchema, timestampSchema } from "../api/record-schemas.js";

// ---------------------------------------------------------------------------
// Marks of a record
// ---------------------------------------------------------------------------

/** Marks a record whose measurements broke the format and were taken out. */
const BROKEN = Symbol("broken");

/** Whether only the time and place of a record can be used, but none of its figures. */
export function isBroken(record: object): boolean {
  return BROKEN in record;
}

/** The record with only its time and place, for the figures of an earlier version no longer hold. */
export function withoutScore<T extends { score?: unknown }>(earlier: T): T {
  return { ...earlier, score: null, [BROKEN]: true };
}

/** Holds, in a record that stands for versions which contradict each other, each of them. */
const VERSIONS = Symbol("versions");

/** One record for versions of it that were written at the same moment and differ. */
export function standFor<T extends object>(record: T, versions: T[]): T {
  return { ...record, [VERSIONS]: versions };
}

/** The versions a record stands for, only itself when nothing contradicts it. */
export function versionsOf<T extends object>(record: T): T[] {
  return (record as { [VERSIONS]?: T[] })[VERSIONS] ?? [record];
}

/** Whether a record stands for versions that contradict each other. */
export function isDisputed(record: object): boolean {
  return versionsOf(record).length > 1;
}

/** What all versions of a record tell alike, or nothing when they differ. */
export function agreed<T extends object, Told>(
  record: T,
  tell: (version: T) => Told
): Told | undefined {
  const [first, ...others] = versionsOf(record).map(tell);
  return others.every((other) => other === first) ? first : undefined;
}

// ---------------------------------------------------------------------------
// One record
// ---------------------------------------------------------------------------

/** The schema of a whole record, by which its fields can be judged one by one too. */
export type RecordSchema<T> = z.ZodType<T> & { shape: Readonly<Record<string, z.ZodType>> };

/** The time and place of a record. */
export interface Interval {
  start: string;
  /** Missing while a cycle is open. */
  end?: string | null;
  timezone_offset: string;
}

/** What a record still says of itself and of its day when it cannot be used. */
export interface Whereabouts {
  /** Its own id, which a recovery does not have. */
  id?: number | string;
  cycle_id?: number;
  /** When this version of it was written. */
  updated_at?: string;
  /** Whether it is a sleep of the daytime. */
  nap?: boolean;
  start?: string;
  timezone_offset?: string;
  /** Its time and place, only when all of it holds. */
  interval?: Interval;
}

/** One version of a record, known by its time and place. */
export type Place = Interval & { id: number | string; updated_at: string };

/** Whether a record ends later than it starts, as far as it tells both. */
function isPossible(record: object): boolean {
  const { start, end } = record as Partial<Interval>;
  return !start || !end || Date.parse(start) < Date.parse(end);
}

const WHEREABOUTS = ["id", "cycle_id", "updated_at", "nap", "start", "timezone_offset"];

/** Each field counts only when it holds by the schema of this kind of record. */
function whereaboutsOf(record: unknown, { shape }: RecordSchema<unknown>): Whereabouts {
  const fields = Object(record) as Record<string, unknown>;
  const holds = (name: string): boolean => shape[name]?.safeParse(fields[name]).success ?? false;
  const { start, end = null, timezone_offset } = fields;
  const interval = { start, end, timezone_offset } as Interval;
  const told = WHEREABOUTS.filter(holds).map((name) => [name, fields[name]]);
  return {
    ...(Object.fromEntries(told) as Whereabouts),
    ...(Object.keys(interval).every(holds) && isPossible(interval) && { interval }),
  };
}

/** How a source keeps a record that breaks the format in its measurements only. */
export interface Remainder<T> {
  /** The measurements as they are without a value. */
  blank: object;
  /** One record for versions of the same moment that differ, if enough of it is certain. */
  merge: (versions: T[]) => T | undefined;
}

/**
 * The record without its measurements, when all the rest of it holds. A night of
 * unknown quality is still a night, and nothing shorter may take its place.
 */
function withoutMeasurements<T extends object>(
  record: unknown,
  schema: RecordSchema<T>,
  blank: object
): T | undefined {
  for (const state of [{}, { score_state: "SCORED" }]) {
    const rest = schema.safeParse({ ...(record as object), ...blank, ...state });
    if (rest.success && isPossible(rest.data)) return { ...rest.data, [BROKEN]: true };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Several versions
// ---------------------------------------------------------------------------

/** A record as it was read, with what of it holds. */
interface ReadRecord<T> {
  at: Whereabouts;
  /** Only when all of it holds. */
  whole: T | undefined;
  /** Without its measurements, where the source keeps it so. */
  rest: T | undefined;
}

/** The records of a source, each in one version for every moment in which it was written. */
export interface SortedRecords<T> {
  /** Those that hold, and of some collections the broken ones too (see isBroken). */
  records: T[];
  /** One entry for each record that cannot be used at all, empty where nothing of it is known. */
  lost: Whereabouts[];
  /** Of every record that tells where it was, those left out for a broken measurement included. */
  places: Place[];
}

/** The records in an order that does not depend on the one in which WHOOP lists them. */
function inFixedOrder(records: unknown[]): unknown[] {
  return records
    .map((record) => ({ record, text: canonicalJson(record) }))
    .sort((left, right) => (left.text < right.text ? -1 : Number(left.text > right.text)))
    .map(({ record }) => record);
}

/**
 * The versions of each record and moment. One that does not tell both is a record of its
 * own. Where the schema leaves the moment out, all versions of a record are of one.
 */
function writtenAtOnce<T>(
  versions: Array<ReadRecord<T>>,
  { shape }: RecordSchema<T>
): Array<Array<ReadRecord<T>>> {
  const moments = Map.groupBy(versions, ({ at }, index) => {
    const id = "id" in shape ? at.id : at.cycle_id;
    const isKnown = id !== undefined && (at.updated_at || !("updated_at" in shape));
    return isKnown ? `${id} ${Date.parse(at.updated_at ?? "")}` : index;
  });
  return [...moments.values()];
}

function canonicalOffset(offset: string): string {
  return offset === "+00:00" || offset === "-00:00" ? "Z" : offset;
}

/** What a record says of the fields its schema names, at any depth, a time as its moment. */
function meaningOf(value: unknown, schema: z.ZodType): unknown {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable)
    return meaningOf(value, schema.unwrap() as z.ZodType);
  if (schema === offsetSchema && typeof value === "string") return canonicalOffset(value);
  if (schema === timestampSchema && typeof value === "string") return Date.parse(value);
  if (!(schema instanceof z.ZodObject) || typeof value !== "object") return value ?? null;
  const fields = Object(value) as Record<string, unknown>;
  const named = Object.entries(schema.shape as Record<string, z.ZodType>);
  return (
    value && Object.fromEntries(named.map(([name, of]) => [name, meaningOf(fields[name], of)]))
  );
}

/** Each version once. Those that differ only in what the schema does not know are one. */
function distinct<T>(
  versions: Array<ReadRecord<T>>,
  schema: RecordSchema<T>
): Array<ReadRecord<T>> {
  const texts = versions.map(({ at, whole, rest }) =>
    JSON.stringify(whole || rest ? meaningOf(whole ?? rest, schema) : at)
  );
  return versions.filter((_, index) => texts.indexOf(texts[index] ?? "") === index);
}

/** Compare the time fields of disputed versions as instants, after schema validation. */
function canonicalTimes<T extends object>(record: T): T {
  const copy = { ...record };
  const time = copy as Partial<Place>;
  for (const field of ["start", "end", "updated_at"] as const) {
    const value = time[field];
    if (value) time[field] = new Date(value).toISOString();
  }
  if (time.timezone_offset) time.timezone_offset = canonicalOffset(time.timezone_offset);
  return copy;
}

/** What all of these tell alike. */
function agreedOn(versions: Whereabouts[]): Whereabouts {
  const [first = {}, ...others] = versions.map((at) =>
    canonicalTimes(at.interval ? { ...at, interval: canonicalTimes(at.interval) } : at)
  );
  const alike = Object.entries(first).filter(([name, value]) =>
    others.every((other) => isDeepStrictEqual(other[name as keyof Whereabouts], value))
  );
  return standFor<Whereabouts>(Object.fromEntries(alike), versions);
}

/**
 * Where a record was, by the offset on which all its versions agree. When they differ in
 * its times the earliest end counts: by any of them the person had been there until then.
 */
export function placeOf(at: Whereabouts): Place | undefined {
  const { id, updated_at, timezone_offset } = at;
  const endOf = ({ start, end }: Interval): number => Date.parse(end ?? start);
  const [earliest] = versionsOf(at)
    .flatMap(({ interval }) => interval ?? [])
    .sort((left, right) => endOf(left) - endOf(right));
  if (id === undefined || !updated_at || !timezone_offset || !earliest) return undefined;
  return { ...earliest, id, updated_at };
}

/**
 * One record for the versions of one moment. The sound ones count, or else those that
 * only lack their measurements, or else what is left of the others. Where several of
 * them count they contradict each other: no figure of theirs is told, and of the rest
 * only what they agree on.
 */
function settle<T extends object>(
  versions: Array<ReadRecord<T>>,
  schema: RecordSchema<T>,
  remainder: Remainder<T> | undefined
): { at: Whereabouts; kept: T | undefined } {
  const usable = [versions.filter(({ whole }) => whole), versions.filter(({ rest }) => rest)];
  const best = distinct(usable.find(({ length }) => length) ?? versions, schema);
  const [only] = best;
  if (only && best.length === 1) return { at: only.at, kept: only.whole ?? only.rest };
  const rests = best.flatMap(({ rest }) => rest ?? []);
  return {
    at: agreedOn(best.map(({ at }) => at)),
    kept: rests.length ? remainder?.merge(rests.map(canonicalTimes)) : undefined,
  };
}

/**
 * Tell the records that can be used from the others.
 *
 * @param read - Records as WHOOP wrote them, none of them twice
 */
export function sortRecords<T extends object>(
  read: unknown[],
  schema: RecordSchema<T>,
  remainder?: Remainder<T>
): SortedRecords<T> {
  const versions = inFixedOrder(read).map((raw) => {
    const { data } = schema.safeParse(raw);
    return {
      at: whereaboutsOf(raw, schema),
      whole: data && isPossible(data) ? data : undefined,
      rest: remainder && withoutMeasurements(raw, schema, remainder.blank),
    };
  });
  const settled = writtenAtOnce(versions, schema).map((moment) =>
    settle(moment, schema, remainder)
  );
  return {
    records: settled.flatMap(({ kept }) => kept ?? []),
    lost: settled.flatMap(({ at, kept }) => (kept ? [] : at)),
    places: settled.flatMap(({ at }) => placeOf(at) ?? []),
  };
}
