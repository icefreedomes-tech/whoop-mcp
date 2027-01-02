/**
 * The newest page can be full of versions of one record, so that the night or the
 * workout an answer needs stands on the next one. get_today then reads on, as far as
 * it needs and no further, and says so when it cannot.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WhoopApiError, type WhoopClient } from "../../src/api/client.js";
import { getDailyMetrics } from "../../src/tools/get-daily-metrics.js";
import { getToday } from "../../src/tools/get-today.js";
import { getTrend } from "../../src/tools/get-trend.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";
import { backwards, HOUR, listOf, type Collection, type Loose } from "../helpers/versions.js";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
  vi.stubGlobal("setTimeout", (run: () => void) => setImmediate(run));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const SLEEP = "/v2/activity/sleep";
const later = (time: unknown, milliseconds: number): string =>
  new Date(Date.parse(String(time)) + milliseconds).toISOString();

/** This many versions of a record, each written a second after the one before. */
function versionsOf(record: Loose, count: number): Loose[] {
  return Array.from({ length: count }, (_, n) => ({
    ...structuredClone(record),
    updated_at: later(record["updated_at"], n * 1000),
  }));
}

/** An account with versions of a daytime sleep of today, which are newer than the night. */
function withNaps(count: number): WhoopWorld {
  const world = regularWorld();
  const night = listOf(world, "sleeps")[0]!;
  const nap = {
    ...structuredClone(night),
    id: "nap-of-today",
    nap: true,
    start: later(night["end"], 2 * HOUR),
    end: later(night["end"], 3 * HOUR),
    created_at: later(night["end"], 3 * HOUR),
    updated_at: later(night["end"], 3 * HOUR),
  };
  listOf(world, "sleeps").unshift(...versionsOf(nap, count));
  return world;
}

/** The client of an account that tells what it was asked, and may change an answer. */
function watched(
  world: WhoopWorld,
  change: (path: string, answer: unknown) => unknown = (_, answer) => answer
): { client: WhoopClient; asked: string[] } {
  const whoop = createFakeWhoop(world);
  const asked: string[] = [];
  const get = async <T>(path: string): Promise<T> => {
    asked.push(path);
    return change(path, await whoop.get<unknown>(path)) as T;
  };
  return { client: { get }, asked };
}

/** Further pages, each once: the real client answers a page asked for again from its cache. */
const further = (asked: string[]): string[] => [
  ...new Set(asked.filter((path) => path.includes("nextToken"))),
];

describe("get_today, when versions of a daytime sleep fill the first page", () => {
  it.each([1, 23, 24, 25, 26, 30, 49, 50, 51, 130])(
    "still finds the night: %i versions",
    async (count) => {
      const { client } = watched(withNaps(count));

      const { sleep, recovery, data_quality } = await getToday(client);
      const { days } = await getDailyMetrics(client, { days: 7 });

      expect(sleep).toMatchObject({ asleep_hours: 7.2 });
      expect(recovery).toMatchObject({ score: 71 });
      expect(days[0]).toMatchObject({ recovery_score: recovery!.score, naps: 1 });
      expect(data_quality.sources["sleep"]?.status).toBe("available");
    }
  );

  it("reads no further than it needs", async () => {
    const pagesFor = async (count: number): Promise<number> => {
      const { client, asked } = watched(withNaps(count));
      await getToday(client);
      return further(asked).length;
    };

    expect(await pagesFor(1)).toBe(0);
    expect(await pagesFor(23)).toBe(0);
    // The page ends with the night itself, of which there could be another version.
    expect(await pagesFor(24)).toBe(1);
    expect(await pagesFor(25)).toBe(1);
    expect(await pagesFor(49)).toBe(2);
  });

  it.each([
    ["with its recovery", true],
    ["without any recovery", false],
  ])("finds the night before a cycle that has none yet: %s", async (_, hasRecoveries) => {
    const world = withNaps(30);
    const [night] = listOf(world, "sleeps").splice(30, 1);
    const naps = listOf(world, "sleeps").splice(0, 30);
    // The naps are of the day before, which is over; the cycle of today has no sleep.
    const before = listOf(world, "sleeps")[0]!;
    for (const [n, nap] of naps.entries())
      Object.assign(nap, {
        cycle_id: before["cycle_id"],
        start: later(before["end"], 2 * HOUR),
        end: later(before["end"], 3 * HOUR),
        updated_at: later(before["end"], 3 * HOUR + n * 1000),
      });
    // A later one, so that the page does hold something older than the newest record.
    const evening = {
      ...structuredClone(naps[0]!),
      id: "evening-nap",
      start: later(before["end"], 5 * HOUR),
      end: later(before["end"], 6 * HOUR),
      updated_at: later(before["end"], 6 * HOUR),
    };
    listOf(world, "sleeps").unshift(evening, ...naps);
    const recoveries = listOf(world, "recoveries");
    if (hasRecoveries)
      recoveries.splice(
        recoveries.findIndex(({ sleep_id }) => sleep_id === night!["id"]),
        1
      );
    else recoveries.splice(0);

    const { sleep, last_recorded_night } = await getToday(createFakeWhoop(world));

    expect(sleep).toBeNull();
    expect(last_recorded_night).toMatchObject({
      date: "2026-04-14",
      sleep: { asleep_hours: expect.any(Number) as number },
    });
    expect(last_recorded_night).not.toHaveProperty("date_estimated", true);
  });

  it("verifies a truncated recovery page via direct cycle lookup and reads no extra pages", async () => {
    const { client, asked } = watched(regularWorld());
    await getToday(client);
    expect(further(asked)).toHaveLength(0);
    expect(asked).toContain("/v2/cycle/-5000/recovery");
    expect(asked).toHaveLength(5);
  });

  it("asks nothing more for a non-truncated account", async () => {
    const world = regularWorld();
    world.recoveries = world.recoveries.slice(0, 10);
    const { client, asked } = watched(world);
    await getToday(client);
    expect(asked).toHaveLength(4);
  });

  it("says that the night could not be read when the next page fails", async () => {
    const { client } = watched(withNaps(30), (path, answer) => {
      if (path.startsWith(SLEEP) && path.includes("nextToken"))
        throw new WhoopApiError(500, "Internal Server Error", null);
      return answer;
    });

    const { sleep, recovery, last_recorded_night, summary, data_quality } = await getToday(client);

    expect(sleep).toBeNull();
    expect(recovery).toBeNull();
    // As in the tools over several days, the cycle still has its recovery, on a likely day.
    expect(last_recorded_night).toMatchObject({ date_estimated: true, recovery: { score: 71 } });
    expect(data_quality.sources["sleep"]).toMatchObject({
      status: "fetch_failed",
      truncated: true,
    });
    expect(summary).toContain("sleep: fetch_failed");
    expect(summary).toContain("not all of the history could be read");
  });

  it.each<[string, unknown]>([
    ["empty, with a cursor that repeats", { records: [], next_token: "25" }],
    ["empty, with a new cursor", { records: [], next_token: "x" }],
    ["not a page", { records: "none" }],
  ])("does not go round in circles when the next page is %s", async (_, page) => {
    const { client, asked } = watched(withNaps(30), (path, answer) =>
      path.startsWith(SLEEP) && path.includes("nextToken") ? page : answer
    );

    const { sleep, summary } = await getToday(client);

    expect(sleep).toBeNull();
    expect(further(asked).length).toBeLessThanOrEqual(2);
    expect(summary).toContain("not all of the history could be read");
  });

  it("stops at the limit of the other tools and says so", async () => {
    const { client, asked } = watched(withNaps(600));

    const { sleep, summary, data_quality } = await getToday(client);

    expect(sleep).toBeNull();
    expect(further(asked).length).toBeLessThan(20);
    expect(data_quality.sources["sleep"]).toMatchObject({ status: "missing", truncated: true });
    expect(summary).toContain("sleep: not all of the history could be read");
    expect(data_quality.limitations).toContain(
      "sleep: not all of the history could be read, so days may be missing."
    );
  });

  it("does not speak of unread history on an ordinary account", async () => {
    const { summary, data_quality } = await getToday(createFakeWhoop(regularWorld()));
    expect(summary).not.toContain("history");
    expect(data_quality.limitations.join()).not.toContain("not all of the history");
  });
});

describe("the latest version of a record that fills the first page", () => {
  /** Thirty versions of the newest record, the figure being right in the last one only. */
  function flooded(collection: Collection, figure: string, value: number): WhoopWorld {
    const world = regularWorld();
    const versions = versionsOf(listOf(world, collection)[0]!, 30);
    versions.forEach((version, n) => {
      (version["score"] as Loose)[figure] = n === 29 ? value : 1;
    });
    listOf(world, collection).splice(0, 1, ...versions);
    return world;
  }

  it.each<[Collection, string, number, string[]]>([
    ["sleeps", "respiratory_rate", 17, ["sleep", "respiratory_rate"]],
    ["cycles", "strain", 17, ["strain", "day_strain"]],
    ["recoveries", "recovery_score", 17, ["recovery", "score"]],
    ["workouts", "strain", 17, ["strain", "last_workout", "strain"]],
  ])("is the one get_today tells: %s", async (collection, figure, value, place) => {
    const today = await getToday(createFakeWhoop(flooded(collection, figure, value)));

    expect(today).toHaveProperty(place, value);
  });

  it.each(["unfinished", "future write", "bad score", "future cycle"])(
    "follows revisions past an excluded head (%s)",
    async (kind) => {
      const cycle = kind === "future cycle";
      const collection = cycle ? "cycles" : "workouts";
      const world = flooded(collection, "strain", 17);
      const records = listOf(world, collection);
      const now = GOLDEN_NOW.toISOString();
      const head = structuredClone(records[0]!);
      const future = later(now, HOUR);
      Object.assign(head, {
        id: cycle ? 123456 : "later-workout",
        start: later(now, -HOUR),
        end: cycle ? null : kind === "unfinished" ? future : now,
        updated_at: cycle || kind === "future write" ? future : now,
      });
      if (kind === "bad score") (head["score"] as Loose)["strain"] = 31;
      records.unshift(head);
      const { client, asked } = watched(world);
      const { strain } = await getToday(client);
      expect(cycle ? strain?.day_strain : strain?.last_workout?.strain).toBe(17);
      expect(further(asked)).toHaveLength(1);
    }
  );

  it.each(["cycles", "workouts"] as const)(
    "withholds a provisional %s figure if the continuation fails",
    async (collection) => {
      const route = collection === "cycles" ? "/v2/cycle?" : "/v2/activity/workout?";
      const { client } = watched(flooded(collection, "strain", 17), (path, answer) => {
        if (path.startsWith(route) && path.includes("nextToken"))
          throw new WhoopApiError(500, "Internal Server Error", null);
        return answer;
      });
      const { strain, summary, recovery } = await getToday(client);
      expect(collection === "cycles" ? strain?.day_strain : strain?.last_workout).toBeNull();
      expect(summary).toContain("not all of the history");
      expect(recovery?.score).toBe(71);
    }
  );

  it("tells the same day to get_today and to the tools over several days", async () => {
    vi.setSystemTime("2026-04-15T22:30:00.000Z");
    const world = regularWorld();
    const night = listOf(world, "sleeps")[0]!;
    const versions = versionsOf(night, 30);
    versions[29]!["timezone_offset"] = "+01:00";
    listOf(world, "sleeps").splice(0, 1, ...versions);
    const client = createFakeWhoop(world);

    const { date } = await getToday(client);

    expect(date).toBe("2026-04-15");
    expect((await getDailyMetrics(client, { days: 7 })).period.end).toBe(date);
    expect((await getTrend(client, { metric: "recovery", days: 7 })).period.end).toBe(date);
  });
});

describe("a first page that tells nothing, with a cursor to the next one", () => {
  const PATHS: Record<Collection, string> = {
    cycles: "/v2/cycle",
    sleeps: SLEEP,
    recoveries: "/v2/recovery",
    workouts: "/v2/activity/workout",
  };
  const ALL = Object.keys(PATHS) as Collection[];
  /** Those whose records tell when and where the person was. */
  const PLACED: Array<[Collection, string]> = [
    ["cycles", "cycle"],
    ["sleeps", "sleep"],
    ["workouts", "workout"],
  ];
  const UNREADABLE = [null, "nothing", {}, { id: "no-time" }];
  const isPageOf = (path: string, collection: Collection): boolean =>
    path.startsWith(`${PATHS[collection]}?`);

  /** An account in which these records come first in a collection, on a page of their own. */
  function behind(
    records: unknown[],
    collections: Collection[],
    world = regularWorld()
  ): ReturnType<typeof watched> {
    return watched(world, (path, answer) =>
      !path.includes("nextToken") && collections.some((name) => isPageOf(path, name))
        ? { records, next_token: "0" }
        : answer
    );
  }

  /** A workout of this evening, an hour east of all else, where the next day has begun. */
  function afterFlight(): WhoopWorld {
    vi.setSystemTime("2026-04-15T21:30:00.000Z");
    const world = regularWorld();
    const workout = structuredClone(listOf(world, "workouts")[0]!);
    listOf(world, "workouts").unshift({
      ...workout,
      id: "after-the-flight",
      start: "2026-04-15T20:00:00.000Z",
      end: "2026-04-15T21:00:00.000Z",
      created_at: "2026-04-15T21:00:00.000Z",
      updated_at: "2026-04-15T21:00:00.000Z",
      timezone_offset: "+03:00",
    });
    return world;
  }

  it.each(ALL)("changes nothing when it is empty: %s", async (collection) => {
    const { client, asked } = behind([], [collection]);

    expect(await getToday(client)).toEqual(await getToday(createFakeWhoop(regularWorld())));
    expect(further(asked)).toHaveLength(1);
  });

  it.each(ALL)("takes nothing away when it cannot be read: %s", async (collection) => {
    const told = await getToday(behind(UNREADABLE, [collection]).client);
    const whole = await getToday(createFakeWhoop(regularWorld()));

    for (const part of ["date", "recovery", "sleep", "last_recorded_night", "strain"] as const)
      expect(told[part], part).toEqual(whole[part]);
  });

  it.each([
    ["empty", []],
    ["unreadable", UNREADABLE],
  ])("does not hide where the person is now: %s", async (_, records) => {
    const world = afterFlight();
    const { client } = behind(records, ["workouts"], world);

    const today = await getToday(client);

    expect(today).toMatchObject({
      date: "2026-04-16",
      recovery: null,
      sleep: null,
      last_recorded_night: { date: "2026-04-15", recovery: { score: 71 } },
    });
    // These two do not ask for workouts, but for the day.
    expect((await getDailyMetrics(client, { days: 7 })).period.end).toBe("2026-04-16");
    expect((await getTrend(client, { metric: "recovery", days: 7 })).period.end).toBe("2026-04-16");
  });

  it("may be followed by more of its kind, or stand between two others", async () => {
    const world = withNaps(30);
    const sleeps = listOf(world, "sleeps");
    const pages = [[], [], sleeps.slice(0, 25), [], [], sleeps.slice(25)];
    const { client, asked } = watched(world, (path, answer) => {
      if (!isPageOf(path, "sleeps")) return answer;
      const at = Number(new URL(path, "http://whoop.test").searchParams.get("nextToken") ?? 0);
      return { records: pages[at], next_token: pages[at + 1] ? String(at + 1) : null };
    });

    expect((await getToday(client)).sleep).toMatchObject({ asleep_hours: 7.2 });
    expect(further(asked)).toHaveLength(pages.length - 1);
  });

  it("does not keep the recovery of today back when the next one fails", async () => {
    const { client } = watched(regularWorld(), (path, answer) => {
      if (!isPageOf(path, "recoveries")) return answer;
      return { records: path.includes("nextToken") ? "none" : [], next_token: "x" };
    });

    const { recovery, data_quality } = await getToday(client);

    expect(recovery).toMatchObject({ score: 71 });
    expect(data_quality.sources["recovery"]?.status).toBe("available");
  });

  it.each(PLACED)("says so when its cursor repeats: %s", async (collection, name) => {
    const { client, asked } = watched(regularWorld(), (path, answer) =>
      isPageOf(path, collection) ? { records: [], next_token: "x" } : answer
    );

    const { summary, data_quality } = await getToday(client);

    expect(further(asked)).toHaveLength(1);
    expect(data_quality.sources[name]).toMatchObject({ status: "missing", truncated: true });
    expect(summary).toContain(`${name}: not all of the history could be read`);
    expect(data_quality.limitations.join()).toContain(`${name}: not all of the history`);
  });

  it.each(PLACED)("says so when the next one fails: %s", async (collection, name) => {
    const { client } = watched(regularWorld(), (path) => {
      if (!isPageOf(path, collection)) return createFakeWhoop(regularWorld()).get(path);
      if (path.includes("nextToken")) throw new WhoopApiError(500, "Internal Server Error", null);
      return { records: [], next_token: "x" };
    });

    const { summary, data_quality } = await getToday(client);

    expect(data_quality.sources[name]).toMatchObject({ status: "fetch_failed", truncated: true });
    expect(summary).toContain(`${name}: fetch_failed`);
    expect(summary).toContain(`${name}: not all of the history could be read`);
  });

  it("is followed no further than the limit of the other tools", async () => {
    let page = 0;
    const { client, asked } = watched(regularWorld(), (path, answer) =>
      ALL.some((name) => isPageOf(path, name))
        ? { records: [], next_token: String(++page) }
        : answer
    );

    const { date, recovery, sleep, summary } = await getToday(client);

    expect({ date, recovery, sleep }).toEqual({ date: "2026-04-15", recovery: null, sleep: null });
    for (const name of ["recovery", "sleep", "cycle", "workout"])
      expect(summary).toContain(`${name}: not all of the history could be read`);
    for (const name of ALL)
      expect(asked.filter((path) => isPageOf(path, name)).length, name).toBeLessThanOrEqual(40);
  });

  it.each(ALL)("is the last one of an account that has no %s", async (collection) => {
    const world = regularWorld();
    listOf(world, collection).splice(0);
    const { client, asked } = watched(world);

    const { summary } = await getToday(client);

    expect(asked.filter((path) => isPageOf(path, collection))).toHaveLength(1);
    expect(summary).not.toContain("history");
  });

  describe("of recoveries, which tell their cycle but no time or place", () => {
    const pagesOf = (asked: string[]): number =>
      asked.filter((path) => isPageOf(path, "recoveries")).length;

    it("hides no recorded night while sleeps cannot be read", async () => {
      const world = { ...regularWorld(), outages: [SLEEP] };
      const { client, asked } = behind([], ["recoveries"], world);

      expect((await getToday(client)).last_recorded_night).toEqual(
        (await getToday(createFakeWhoop(world))).last_recorded_night
      );
      expect(pagesOf(asked)).toBe(2);
    });

    it("needs no second page while the first one tells a cycle", async () => {
      const ordinary = watched(regularWorld());
      await getToday(ordinary.client);
      expect(pagesOf(ordinary.asked)).toBe(1);

      const broken = regularWorld();
      for (const record of listOf(broken, "recoveries"))
        (record["score"] as Loose)["recovery_score"] = 101;
      const { client, asked } = watched(broken);
      await getToday(client);
      expect(pagesOf(asked)).toBe(1);
    });
  });
});

it("a page that WHOOP writes with other keys first is no other page", async () => {
  const world = withNaps(30);
  const { client } = watched(world, (path, answer) =>
    path.includes("nextToken") ? backwards(answer) : answer
  );
  expect((await getToday(client)).sleep).toMatchObject({ asleep_hours: 7.2 });
});

describe("get_today mixed-sign truncated recovery pages (N1)", () => {
  function mixedSignRecoveryWorld(): WhoopWorld {
    const world = regularWorld();
    const newest = listOf(world, "recoveries")[0]!;
    const baseCycle = listOf(world, "cycles")[0]!;
    const stalePageOne = {
      ...structuredClone(newest),
      updated_at: "2026-04-15T05:38:00.000Z",
      score: { ...(newest["score"] as Loose), recovery_score: 42 },
    };
    const newerPageTwo = {
      ...structuredClone(newest),
      updated_at: "2026-04-15T06:00:00.000Z",
      score: { ...(newest["score"] as Loose), recovery_score: 88 },
    };
    // Give each positive-ID recovery a real older cycle so fake-whoop can date it.
    const positives = Array.from({ length: 24 }, (_, idx) => {
      const cycleId = 9000 + idx;
      const start = later("2026-01-01T00:00:00.000Z", idx * 24 * HOUR);
      const end = later(start, 23 * HOUR);
      listOf(world, "cycles").push({
        ...structuredClone(baseCycle),
        id: cycleId,
        start,
        end,
        created_at: start,
        updated_at: end,
      });
      return {
        ...structuredClone(newest),
        cycle_id: cycleId,
        sleep_id: `pos-sleep-${idx}`,
        updated_at: "2026-04-15T05:30:00.000Z",
        score: { ...(newest["score"] as Loose), recovery_score: 50 },
      };
    });
    const list = listOf(world, "recoveries");
    list.splice(0, 1, newerPageTwo, stalePageOne, ...positives);
    return world;
  }

  function truncatedMixedClient(
    world: WhoopWorld,
    overrideByCycle?: (path: string) => unknown
  ): { client: WhoopClient; asked: string[] } {
    const list = listOf(world, "recoveries");
    const stale = list[1]!;
    const positives = list.slice(2, 26);
    const newer = list[0]!;
    return watched(world, (path, answer) => {
      if (path.startsWith("/v2/recovery?") && !path.includes("nextToken")) {
        // Mixed-sign page 1: 24 positive IDs + stale negative -5000.
        return { records: [...positives, stale], next_token: "25" };
      }
      if (path.startsWith("/v2/recovery?") && path.includes("nextToken")) {
        return { records: [newer], next_token: null };
      }
      if (path === "/v2/cycle/-5000/recovery" && overrideByCycle) {
        return overrideByCycle(path);
      }
      return answer;
    });
  }

  it("refreshes a stale negative-ID recovery from /v2/cycle/{id}/recovery when page 1 is truncated", async () => {
    const { client, asked } = truncatedMixedClient(mixedSignRecoveryWorld());

    const today = await getToday(client);

    expect(asked).toContain("/v2/cycle/-5000/recovery");
    expect(today.recovery?.score).toBe(88);
    expect(today.data_quality.sources["recovery"]?.status).toBe("available");
  });

  it("withholds stale page-1 recovery and reports unread history when /v2/cycle/{id}/recovery returns 500", async () => {
    const { client } = truncatedMixedClient(mixedSignRecoveryWorld(), () => {
      throw new WhoopApiError(500, "Internal Server Error", null);
    });

    const today = await getToday(client);

    expect(today.recovery).toBeNull();
    expect(today.data_quality.sources["recovery"]?.status).toBe("fetch_failed");
    expect(today.summary).toContain("recovery: not all of the history could be read");
    expect(today.data_quality.limitations).toContain(
      "recovery: not all of the history could be read, so days may be missing."
    );
  });

  it("withholds stale page-1 recovery and reports unread history when /v2/cycle/{id}/recovery is invalid", async () => {
    const { client } = truncatedMixedClient(mixedSignRecoveryWorld(), () => ({
      cycle_id: -5000,
    }));

    const today = await getToday(client);

    expect(today.recovery).toBeNull();
    expect(today.data_quality.sources["recovery"]?.status).toBe("invalid");
    expect(today.summary).toContain("recovery: not all of the history could be read");
    expect(today.data_quality.limitations).toContain(
      "recovery: not all of the history could be read, so days may be missing."
    );
  });
});
