import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { offsetSchema } from "../api/record-schemas.js";
import type { Sleep } from "../api/types.js";
import type { WhoopClient } from "../api/client.js";
import { fetchAllPages, ABSOLUTE_MAX_RECORDS } from "../api/pagination.js";

export const DISCLAIMER = "Statistical observation from your data, not medical advice.";
export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;
export const periodSchema = z.object({ start: z.string(), end: z.string() });
export const sourceQualitySchema = z.object({
  status: z.enum([
    "available",
    "pending",
    "missing",
    "stale",
    "unscored",
    "calibrating",
    "invalid",
    "fetch_failed",
  ]),
  fetched_at: z.string().nullable(),
  source_updated_at: z.string().nullable(),
  cache_status: z.enum(["hit", "miss", "unknown"]),
  records_fetched: z.number().int().nonnegative(),
  records_used: z.number().int().nonnegative(),
  exclusions: z.record(z.string(), z.number().int().nonnegative()),
  truncated: z.boolean(),
});
export const dataQualitySchema = z.object({
  evaluated_at: z.string(),
  requested_period: periodSchema,
  observed_period: periodSchema.nullable(),
  sources: z.record(z.string(), sourceQualitySchema),
  method_version: z.string(),
  limitations: z.array(z.string()),
});
export type SourceQuality = z.infer<typeof sourceQualitySchema>;
export type DataQuality = z.infer<typeof dataQualitySchema>;

export function sourceQuality(count = 0, truncated = false): SourceQuality {
  return {
    status: "missing",
    fetched_at: null,
    source_updated_at: null,
    cache_status: "unknown",
    records_fetched: count,
    records_used: 0,
    exclusions: {},
    truncated,
  };
}

/** Shift a YYYY-MM-DD date by whole days. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Days from one YYYY-MM-DD date to another. */
export function daysFrom(start: string, end: string): number {
  return Math.round((Date.parse(end) - Date.parse(start)) / DAY_MS);
}

export function exclude(quality: SourceQuality, reason: string, count = 1): void {
  if (count > 0) quality.exclusions[reason] = (quality.exclusions[reason] ?? 0) + count;
}

/** Take back what exclude counted, for records that turn out not to matter. */
export function discount(quality: SourceQuality, reason: string, count: number): void {
  const left = (quality.exclusions[reason] ?? 0) - count;
  if (left > 0) quality.exclusions[reason] = left;
  else delete quality.exclusions[reason];
}

/** Why a record without a usable score is left out. */
export function unscoredReason(record: { score_state: string }): "pending" | "unscored" {
  return record.score_state === "PENDING_SCORE" ? "pending" : "unscored";
}

/** One plain sentence per source that is not whole. WHOOP's own error text stays out. */
export function sourceWarnings(sources: Record<string, SourceQuality>): string[] {
  return Object.entries(sources).flatMap(([name, quality]) => {
    if (quality.status === "fetch_failed")
      return [`${name}: the WHOOP request failed, so its values are missing.`];
    const sentences: string[] = [];
    const invalid = quality.exclusions.invalid ?? 0;
    if (invalid === 1)
      sentences.push(`${name}: 1 record did not match WHOOP's documented format and was left out.`);
    else if (invalid)
      sentences.push(
        `${name}: ${invalid} records did not match WHOOP's documented format and were left out.`
      );
    else if (quality.status === "invalid")
      sentences.push(
        `${name}: WHOOP's answer did not match its documented format, so its values are missing.`
      );
    if (quality.truncated)
      sentences.push(`${name}: not all of the history could be read, so days may be missing.`);
    return sentences;
  });
}

/** The warnings of an answer, or nothing when every source is whole. */
export function warningsOf(sources: Record<string, SourceQuality>): { warnings?: string[] } {
  const warnings = sourceWarnings(sources);
  return warnings.length ? { warnings } : {};
}

export function localTime(timestamp: string, offset: string): Date {
  offsetSchema.parse(offset);
  if (offset === "Z") return new Date(timestamp);
  const minutes =
    (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6))) * (offset[0] === "-" ? -1 : 1);
  return new Date(Date.parse(timestamp) + minutes * 60_000);
}

export function localDay(timestamp: string, offset: string): string {
  return localTime(timestamp, offset).toISOString().slice(0, 10);
}

export function asleepHours(sleep: Sleep): number {
  const stages = sleep.score!.stage_summary;
  return (
    (stages.total_light_sleep_time_milli +
      stages.total_slow_wave_sleep_time_milli +
      stages.total_rem_sleep_time_milli) /
    HOUR_MS
  );
}

export function observedPeriod(timestamps: string[]): { start: string; end: string } | null {
  const sorted = timestamps
    .filter((value) => Number.isFinite(Date.parse(value)))
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  return sorted.length ? { start: sorted[0]!, end: sorted[sorted.length - 1]! } : null;
}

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

/** The schema of a whole record, by which its fields can be judged one by one too. */
export type RecordSchema<T> = z.ZodType<T> & { shape: Readonly<Record<string, z.ZodType>> };

/** The time and place of a record. */
export interface Interval {
  start: string;
  /** Missing while a cycle is open. */
  end?: string | null;
  timezone_offset: string;
}

/** Whether a record ends later than it starts, as far as it tells both. */
function isPossible(record: object): boolean {
  const { start, end } = record as Partial<Interval>;
  return !start || !end || Date.parse(start) < Date.parse(end);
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

const WHEREABOUTS = ["id", "cycle_id", "updated_at", "nap", "start", "timezone_offset"];

/** Each field counts only when it holds by the schema of this kind of record. */
function whereaboutsOf(record: unknown, { shape }: RecordSchema<unknown>): Whereabouts {
  const fields = Object(record) as Record<string, unknown>;
  const holds = (name: string): boolean => shape[name]?.safeParse(fields[name]).success ?? false;
  const { start, end, timezone_offset } = fields;
  const interval = { start, end, timezone_offset } as Interval;
  const told = WHEREABOUTS.filter(holds).map((name) => [name, fields[name]]);
  return {
    ...(Object.fromEntries(told) as Whereabouts),
    ...(Object.keys(interval).every(holds) && isPossible(interval) && { interval }),
  };
}

/** One version of a record, known by its time and place. */
export type Place = Interval & { id: number | string; updated_at: string };

export interface AnalyticsSource<T> {
  /** Those that hold, and of some collections the broken ones too (see isBroken). */
  records: T[];
  /** One entry for each record that cannot be used at all, empty where nothing of it is known. */
  lost: Whereabouts[];
  /** Of every record that was read, those left out for a broken measurement included. */
  places: Place[];
  quality: SourceQuality;
  /** Why the request failed, for a tool that cannot answer without it. */
  error?: unknown;
}

/** A source without records, by default because nobody asked for it. */
export function nothingRead(quality: Partial<SourceQuality> = {}): AnalyticsSource<never> {
  return { records: [], lost: [], places: [], quality: { ...sourceQuality(), ...quality } };
}

/** A source that was asked in vain, so that anything may be missing. */
function unreadable(status: "fetch_failed" | "invalid", error?: unknown): AnalyticsSource<never> {
  return { ...nothingRead({ status }), lost: [{}], error };
}

/** The records in an order that does not depend on the one in which WHOOP lists them. */
function inFixedOrder(records: unknown[]): unknown[] {
  return records
    .map((record) => ({ record, text: JSON.stringify(record) }))
    .sort((left, right) => (left.text < right.text ? -1 : Number(left.text > right.text)))
    .map(({ record }) => record);
}

/** A record as it was read, with what of it holds. */
interface ReadRecord<T> {
  raw: unknown;
  at: Whereabouts;
  /** Only when all of it holds. */
  whole: T | undefined;
}

/** Versions of a record written at the same time that differ: nothing tells which one holds. */
function contradictory<T>(versions: Array<ReadRecord<T>>): Set<ReadRecord<T>> {
  const sameTime = Map.groupBy(
    versions.filter(({ whole }) => whole),
    ({ at }) => `${at.id ?? at.cycle_id} ${Date.parse(at.updated_at ?? "")}`
  );
  const differ = ([first, ...others]: Array<ReadRecord<T>>): boolean =>
    others.some(({ whole }) => !isDeepStrictEqual(whole, first?.whole));
  return new Set([...sameTime.values()].filter(differ).flat());
}

/** Tell the records that can be used from the others, of which only the lost ones count here. */
function sortRecords<T extends object>(
  read: unknown[],
  schema: RecordSchema<T>,
  quality: SourceQuality,
  blank?: object
): AnalyticsSource<T> {
  const versions = inFixedOrder(read).map((raw) => {
    const { data } = schema.safeParse(raw);
    return {
      raw,
      at: whereaboutsOf(raw, schema),
      whole: data && isPossible(data) ? data : undefined,
    };
  });
  const doubtful = contradictory(versions);
  // Of those written at the same time the first one counts, so the most usable ones come first.
  const judged = versions
    .map((version) => {
      const sound = doubtful.has(version) ? undefined : version.whole;
      const kept = sound ?? (blank && withoutMeasurements(version.raw, schema, blank));
      return { at: version.at, kept, faults: Number(!version.whole) + Number(!kept) };
    })
    .sort((left, right) => left.faults - right.faults);
  const records = judged.flatMap(({ kept }) => kept ?? []);
  const lost = judged.flatMap(({ at, kept }) => (kept ? [] : at));
  const places = judged.flatMap(({ at: { id, updated_at, interval } }) =>
    id !== undefined && updated_at && interval ? [{ id, updated_at, ...interval }] : []
  );
  exclude(quality, "invalid", lost.length);
  if (!records.length && read.length) quality.status = "invalid";
  return { records, lost, places, quality };
}

/**
 * Every record of a period.
 *
 * @param blank - The measurements as they are without a value, to keep a record that
 *   breaks the format in nothing else
 */
export async function loadAnalyticsSource<T extends object>(
  client: WhoopClient,
  endpoint: string,
  period: { start: string; end: string },
  schema: RecordSchema<T>,
  blank?: object
): Promise<AnalyticsSource<T>> {
  const query = new URLSearchParams({ ...period, limit: "25" });
  const pageSchema = z.object({
    records: z.array(z.unknown()),
    // WHOOP sends null on the last page, contrary to its docs' omitted field.
    next_token: z.string().max(4096).nullish(),
  });
  const validatedClient: WhoopClient = {
    get: async <Result>(path: string): Promise<Result> =>
      pageSchema.parse(await client.get<unknown>(path)) as Result,
  };
  try {
    const result = await fetchAllPages<unknown>(validatedClient, `${endpoint}?${query}`, {
      maxRecords: ABSOLUTE_MAX_RECORDS,
    });
    const quality = sourceQuality(result.records.length, result.truncated);
    return sortRecords(result.records, schema, quality, blank);
  } catch (error: unknown) {
    return unreadable(error instanceof z.ZodError ? "invalid" : "fetch_failed", error);
  }
}

const PAGE_SIZE = 25;

/** The newest page of a collection, from the cache that the resources share. See loadAnalyticsSource. */
export async function loadNewestPage<T extends object>(
  client: WhoopClient,
  endpoint: string,
  ttlMs: number,
  schema: RecordSchema<T>,
  blank?: object
): Promise<AnalyticsSource<T>> {
  try {
    const page = await client.get<{ records?: unknown; next_token?: string | null } | undefined>(
      `${endpoint}?limit=${PAGE_SIZE}`,
      { cache: true, ttlMs }
    );
    const read: unknown = page?.records;
    if (!Array.isArray(read)) return unreadable("invalid");
    const truncated = Boolean(page?.next_token) || read.length > PAGE_SIZE;
    const quality = sourceQuality(read.length, truncated);
    return sortRecords(read.slice(0, PAGE_SIZE), schema, quality, blank);
  } catch (error: unknown) {
    return unreadable("fetch_failed", error);
  }
}

export function finishQuality(quality: SourceQuality, records: { updated_at: string }[]): void {
  quality.records_used = records.length;
  quality.source_updated_at =
    observedPeriod(records.map((record) => record.updated_at))?.end ?? null;
  // Unlike single records, an answer that could not be read says nothing of any day.
  const unread =
    quality.status === "fetch_failed" || (quality.status === "invalid" && !quality.records_fetched);
  if (records.length) quality.status = "available";
  else if (!unread) {
    quality.status =
      quality.exclusions.pending || quality.exclusions.open_cycle
        ? "pending"
        : quality.exclusions.calibrating
          ? "calibrating"
          : quality.exclusions.unscored
            ? "unscored"
            : quality.exclusions.invalid
              ? "invalid"
              : "missing";
  }
}
