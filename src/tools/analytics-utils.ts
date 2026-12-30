import { z } from "zod";
import { RequestLimitError } from "../api/errors.js";
import { offsetSchema } from "../api/record-schemas.js";
import type { Sleep } from "../api/types.js";
import type { WhoopClient, WhoopGetOptions } from "../api/client.js";
import { fetchAllPages, ABSOLUTE_MAX_RECORDS, pageReader } from "../api/pagination.js";
import {
  sortRecords,
  type RecordSchema,
  type Remainder,
  type SortedRecords,
} from "./record-versions.js";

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

/** An absent payload is inconsistent only when the provider claims it scored the record. */
export function assessScore(
  quality: SourceQuality,
  record: {
    score_state: string;
    score?: unknown;
  }
): "available" | "pending" | "unscored" | "invalid" {
  if (record.score_state === "PENDING_SCORE") return "pending";
  if (record.score_state !== "SCORED") return "unscored";
  if (record.score) return "available";
  exclude(quality, "invalid_score");
  return "invalid";
}

/** What to say of a source of which older records exist than could be read. */
export function unreadHistory(name: string): string {
  return `${name}: not all of the history could be read, so days may be missing.`;
}

/** What to say of figures that contradict each other, of one record and of several. */
const CONTRADICTIONS: Record<string, [string, string]> = {
  invalid_score: [
    "record was marked SCORED without a score. Only the score is unavailable.",
    "records were marked SCORED without scores. Only the scores are unavailable.",
  ],
  invalid_need: [
    "record has a need for sleep that contradicts itself, which was left out.",
    "records have a need for sleep that contradicts itself, which was left out.",
  ],
  invalid_heart_rate: [
    "record has heart rates that contradict each other, which were left out.",
    "records have heart rates that contradict each other, which were left out.",
  ],
};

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
    else if (quality.status === "invalid" && !quality.exclusions.invalid_score)
      sentences.push(
        `${name}: WHOOP's answer did not match its documented format, so its values are missing.`
      );
    for (const [reason, [one, several]] of Object.entries(CONTRADICTIONS)) {
      const count = quality.exclusions[reason] ?? 0;
      if (count) sentences.push(`${name}: ${count} ${count === 1 ? one : several}`);
    }
    if (quality.truncated) sentences.push(unreadHistory(name));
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

export interface AnalyticsSource<T> extends SortedRecords<T> {
  quality: SourceQuality;
  /** Why a request failed, for a tool that cannot answer without it. */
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

const PAGE_SIZE = 25;

/** How to read a collection: from where, and what of its records can be used. */
interface Reading<T> {
  path: string;
  schema: RecordSchema<T>;
  /** To keep a record that breaks the format in nothing but its measurements. */
  remainder?: Remainder<T> | undefined;
  options?: WhoopGetOptions;
  /**
   * For the newest records only: whether what was read is enough, asked after every page
   * that is not the last. When a further page then fails, what was read before it stays.
   */
  isEnough?: (source: AnalyticsSource<T>) => boolean;
}

/** Read a collection page by page, up to the most that one answer may rest on. */
async function readSource<T extends object>(
  client: WhoopClient,
  { path, schema, remainder, options, isEnough }: Reading<T>
): Promise<AnalyticsSource<T>> {
  const validated = pageReader(client, options);
  const judge = (read: unknown[], truncated: boolean): AnalyticsSource<T> => {
    const sorted = sortRecords(read, schema, remainder);
    const quality = sourceQuality(read.length, truncated);
    exclude(quality, "invalid", sorted.lost.length);
    if (!sorted.records.length && read.length) quality.status = "invalid";
    return { ...sorted, quality };
  };
  let soFar: AnalyticsSource<T> | undefined;
  const untilEnough = isEnough && {
    interPageDelayMs: 0,
    isEnough: (read: unknown[]) => isEnough((soFar = judge(read, true))),
  };
  try {
    const { records, truncated } = await fetchAllPages<unknown>(validated, path, {
      maxRecords: ABSOLUTE_MAX_RECORDS,
      ...untilEnough,
    });
    return judge(records, truncated);
  } catch (error: unknown) {
    if (error instanceof RequestLimitError) throw error;
    const status = error instanceof z.ZodError ? "invalid" : "fetch_failed";
    if (!soFar) return unreadable(status, error);
    return { ...soFar, quality: { ...soFar.quality, status }, error };
  }
}

/** Every record of a period. */
export async function loadAnalyticsSource<T extends object>(
  client: WhoopClient,
  endpoint: string,
  period: { start: string; end: string },
  schema: RecordSchema<T>,
  remainder?: Remainder<T>
): Promise<AnalyticsSource<T>> {
  const query = new URLSearchParams({ ...period, limit: String(PAGE_SIZE) });
  return readSource(client, { path: `${endpoint}?${query}`, schema, remainder });
}

/**
 * Whether a source holds all versions of the records that began at a time or later:
 * WHOOP lists the newest first, so it does once an older one was read. While no record
 * tells its time, only the last page shows that there is nothing more.
 *
 * @param time - By default that of the newest record
 */
export function reachesBack(
  { places, quality }: Pick<AnalyticsSource<unknown>, "places" | "quality">,
  time?: number
): boolean {
  const starts = places.map(({ start }) => Date.parse(start));
  const since = time ?? Math.max(...starts);
  return !quality.truncated || starts.some((start) => start < since);
}

/** A later raw record may have been discarded. Only a strictly older start closes the surviving tie. */
export function newestComplete(source: AnalyticsSource<{ start: string }>): boolean {
  const latest = Math.max(...source.records.map((record) => Date.parse(record.start)));
  return reachesBack(source, latest);
}

/**
 * The newest records of a collection, from the cache that the resources share: one page,
 * and further ones only until it is enough, up to the same limit as for a period.
 */
export async function loadNewest<T extends object>(
  client: WhoopClient,
  endpoint: string,
  ttlMs: number,
  reading: Pick<Reading<T>, "schema" | "remainder" | "isEnough">
): Promise<AnalyticsSource<T>> {
  return readSource(client, {
    isEnough: (source) => reachesBack(source),
    ...reading,
    path: `${endpoint}?limit=${PAGE_SIZE}`,
    options: { cache: true, ttlMs },
  });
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
            : quality.exclusions.invalid || quality.exclusions.invalid_score
              ? "invalid"
              : "missing";
  }
}
