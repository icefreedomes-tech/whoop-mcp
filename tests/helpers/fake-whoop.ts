/**
 * An in-memory WHOOP that answers as the live v2 API does, for tests that need
 * whole tools to run against realistic pages instead of one canned response.
 *
 * Rules taken from https://api.prod.whoop.com/developer/doc/openapi.json on
 * 2026-12-25: collections are sorted newest first, `start` and `end` keep the
 * records that overlap the range, a page holds 10 records unless `limit` says
 * otherwise (25 at most). Observed live: the last page carries
 * `next_token: null`, a bound without an offset is answered with 404, and the
 * recoveries of one page stand by signed cycle id, not by date.
 */

import { WhoopApiError, type WhoopClient } from "../../src/api/client.js";
import type {
  BodyMeasurement,
  Cycle,
  PaginatedResponse,
  Recovery,
  Sleep,
  UserProfile,
  Workout,
} from "../../src/api/types.js";

/** Everything one invented WHOOP account holds. */
export interface WhoopWorld {
  cycles: Cycle[];
  sleeps: Sleep[];
  recoveries: Recovery[];
  workouts: Workout[];
  /** Collection paths that answer 500, such as "/v2/activity/sleep". */
  outages?: string[];
}

export const PROFILE: UserProfile = {
  user_id: 1001,
  email: "test.person@example.com",
  first_name: "Test",
  last_name: "Person",
};

const BODY: BodyMeasurement = { height_meter: 1.75, weight_kilogram: 70.5, max_heart_rate: 190 };

/** Legacy numeric activity id and the v2 id it maps to. */
export const LEGACY_ACTIVITY = { v1: 777, v2: "00000000-0000-4000-8000-000000000777" };

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;
const HAS_OFFSET = /(?:Z|[+-]\d\d:\d\d)$/;

interface Span {
  start: string;
  end?: string | null;
}

function notFound(): WhoopApiError {
  return new WhoopApiError(404, "Not Found", null);
}

function bound(params: URLSearchParams, name: string, fallback: number): number {
  const value = params.get(name);
  if (value === null) return fallback;
  if (!HAS_OFFSET.test(value)) throw notFound();
  return Date.parse(value);
}

function page<T>(
  records: T[],
  spanOf: (record: T) => Span,
  params: URLSearchParams,
  now: Date
): PaginatedResponse<T> {
  const from = bound(params, "start", -Infinity);
  const to = bound(params, "end", now.getTime());
  const limit = Number(params.get("limit") ?? DEFAULT_LIMIT);
  if (limit > MAX_LIMIT) throw new WhoopApiError(400, "Bad Request", null);
  const first = Number(params.get("nextToken") ?? 0);

  const matching = records
    .filter((record) => {
      const { start, end } = spanOf(record);
      return Date.parse(start) < to && (end ? Date.parse(end) : now.getTime()) >= from;
    })
    .sort((left, right) => Date.parse(spanOf(right).start) - Date.parse(spanOf(left).start));
  const next = first + limit;
  return {
    records: matching.slice(first, next),
    next_token: next < matching.length ? String(next) : null,
  };
}

function found<T>(record: T | undefined): T {
  if (!record) throw notFound();
  return record;
}

/** A single record is asked for as it is now, also while a page still lists an earlier version. */
function latest<T extends { updated_at: string }>(versions: T[]): T {
  return found(
    versions.sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at))[0]
  );
}

/** Answer one GET, or throw the error the real client would throw. */
function answer(world: WhoopWorld, path: string, now: Date): unknown {
  const url = new URL(path, "http://whoop.test");
  if (world.outages?.includes(url.pathname))
    throw new WhoopApiError(500, "Internal Server Error", null);

  const sleepOf = (recovery: Recovery): Span =>
    found(
      world.sleeps.find((sleep) => sleep.id === recovery.sleep_id) ??
        world.cycles.find((cycle) => cycle.id === recovery.cycle_id)
    );
  const itself = (record: Span): Span => record;

  switch (url.pathname) {
    case "/v2/user/profile/basic":
      return PROFILE;
    case "/v2/user/measurement/body":
      return BODY;
    case "/v2/cycle":
      return page(world.cycles, itself, url.searchParams, now);
    case "/v2/recovery": {
      const { records, next_token } = page(world.recoveries, sleepOf, url.searchParams, now);
      return { records: records.sort((a, b) => b.cycle_id - a.cycle_id), next_token };
    }
    case "/v2/activity/sleep":
      return page(world.sleeps, itself, url.searchParams, now);
    case "/v2/activity/workout":
      return page(world.workouts, itself, url.searchParams, now);
    case `/v1/activity-mapping/${LEGACY_ACTIVITY.v1}`:
      return { v2_activity_id: LEGACY_ACTIVITY.v2 };
    default:
      return singleRecord(world, url.pathname);
  }
}

/** Single records: /v2/cycle/{id}[/sleep|/recovery] and /v2/activity/{kind}/{id}. */
function singleRecord(world: WhoopWorld, path: string): unknown {
  const activity = /^\/v2\/activity\/(sleep|workout)\/([^/]+)$/.exec(path);
  if (activity) {
    const records: Array<Sleep | Workout> = activity[1] === "sleep" ? world.sleeps : world.workouts;
    return latest(records.filter((entry) => entry.id === activity[2]));
  }
  const cycle = /^\/v2\/cycle\/(-?\d+)(?:\/(sleep|recovery))?$/.exec(path);
  const id = Number(cycle?.[1]);
  if (cycle?.[2] === "sleep")
    return latest(world.sleeps.filter((entry) => entry.cycle_id === id && !entry.nap));
  if (cycle?.[2] === "recovery")
    return latest(world.recoveries.filter((entry) => entry.cycle_id === id));
  return latest(world.cycles.filter((entry) => entry.id === id));
}

/** Create a client whose answers come from the given world. */
export function createFakeWhoop(world: WhoopWorld): WhoopClient {
  return {
    get: async <T>(path: string): Promise<T> =>
      // A copy, as a parsed HTTP response is: no tool can alter the world.
      structuredClone(answer(world, path, new Date())) as T,
  };
}
