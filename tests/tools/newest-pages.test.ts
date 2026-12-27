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

  it("asks nothing more for an ordinary account", async () => {
    const { client, asked } = watched(regularWorld());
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

it("a page that WHOOP writes with other keys first is no other page", async () => {
  const world = withNaps(30);
  const { client } = watched(world, (path, answer) =>
    path.includes("nextToken") ? backwards(answer) : answer
  );
  expect((await getToday(client)).sleep).toMatchObject({ asleep_hours: 7.2 });
});
