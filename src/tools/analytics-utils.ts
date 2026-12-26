import { z } from "zod";
import { offsetSchema, timestampSchema } from "../api/record-schemas.js";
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

export function parseRecords<T>(
  records: unknown[],
  schema: z.ZodType<T>,
  quality: SourceQuality
): T[] {
  const parsed: T[] = [];
  for (const record of records) {
    const result = schema.safeParse(record);
    if (result.success) parsed.push(result.data);
    else exclude(quality, "invalid");
  }
  if (!parsed.length && records.length) quality.status = "invalid";
  return parsed;
}

/** When and where WHOOP made a record, which holds also when a measurement of the record does not. */
const placeSchema = z.object({
  id: z.union([z.number(), z.string()]),
  updated_at: timestampSchema,
  start: timestampSchema,
  end: timestampSchema.nullish(),
  timezone_offset: offsetSchema,
});

export type Place = z.infer<typeof placeSchema>;

function placesOf(records: unknown[]): Place[] {
  return records.flatMap((record) => {
    const place = placeSchema.safeParse(record);
    return place.success ? [place.data] : [];
  });
}

export interface AnalyticsSource<T> {
  records: T[];
  /** Of every record that was read, those left out for a broken measurement included. */
  places: Place[];
  quality: SourceQuality;
  /** Why the request failed, for a tool that cannot answer without it. */
  error?: unknown;
}

/** A source without records, by default because nobody asked for it. */
export function nothingRead(quality: Partial<SourceQuality> = {}): AnalyticsSource<never> {
  return { records: [], places: [], quality: { ...sourceQuality(), ...quality } };
}

export async function loadAnalyticsSource<T>(
  client: WhoopClient,
  endpoint: string,
  period: { start: string; end: string },
  schema: z.ZodType<T>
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
    const records = parseRecords(result.records, schema, quality);
    return { records, places: placesOf(result.records), quality };
  } catch (error: unknown) {
    const status = error instanceof z.ZodError ? "invalid" : "fetch_failed";
    return { ...nothingRead({ status }), error };
  }
}

const PAGE_SIZE = 25;

/** The newest page of a collection, from the cache that the resources share. */
export async function loadNewestPage<T>(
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
    if (!Array.isArray(read)) return nothingRead({ status: "invalid" });
    const truncated = Boolean(page?.next_token) || read.length > PAGE_SIZE;
    const quality = sourceQuality(read.length, truncated);
    const kept = read.slice(0, PAGE_SIZE);
    return { records: parseRecords(kept, schema, quality), places: placesOf(kept), quality };
  } catch (error: unknown) {
    return { ...nothingRead({ status: "fetch_failed" }), error };
  }
}

export function finishQuality(quality: SourceQuality, records: { updated_at: string }[]): void {
  quality.records_used = records.length;
  quality.source_updated_at =
    observedPeriod(records.map((record) => record.updated_at))?.end ?? null;
  if (records.length) quality.status = "available";
  else if (quality.status !== "fetch_failed" && quality.status !== "invalid") {
    quality.status =
      quality.exclusions.pending || quality.exclusions.open_cycle
        ? "pending"
        : quality.exclusions.calibrating
          ? "calibrating"
          : quality.exclusions.unscored
            ? "unscored"
            : "missing";
  }
}
