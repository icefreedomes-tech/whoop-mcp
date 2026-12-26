/**
 * WHOOP can serve two versions of a record while it is rescoring. The latest one
 * holds, whether or not it can be used, and in whatever order they are listed:
 * an answer with both is the answer with the latest version alone.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { comparePeriods } from "../../src/tools/compare-periods.js";
import { getBaselines } from "../../src/tools/get-baselines.js";
import { getCalendar } from "../../src/tools/get-calendar.js";
import { getDailyMetrics } from "../../src/tools/get-daily-metrics.js";
import { getSleepDebt } from "../../src/tools/get-sleep-debt.js";
import { getToday } from "../../src/tools/get-today.js";
import { getTrend } from "../../src/tools/get-trend.js";
import { getWeeklySummary } from "../../src/tools/get-weekly-summary.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";

type Loose = Record<string, unknown>;
type Collection = "cycles" | "sleeps" | "recoveries" | "workouts";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
  // The pause that spares WHOOP between two pages is of no use here, and hundreds would add up.
  vi.stubGlobal("setTimeout", (run: () => void) => setImmediate(run));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const HOUR = 3_600_000;
const scoreOf = (record: Loose): Loose => record["score"] as Loose;
const listOf = (world: WhoopWorld, collection: Collection): Loose[] =>
  world[collection] as unknown as Loose[];

/** Each way in which a version can break the format. */
const DAMAGES: Array<[Collection, string, (record: Loose) => void]> = [
  ["cycles", "strain", (record) => (scoreOf(record)["strain"] = 22)],
  ["cycles", "end", (record) => (record["end"] = record["start"])],
  ["cycles", "user", (record) => (record["user_id"] = "nobody")],
  ["sleeps", "breathing rate", (record) => (scoreOf(record)["respiratory_rate"] = -1)],
  ["sleeps", "state", (record) => (record["score_state"] = "LOST")],
  ["recoveries", "score", (record) => (scoreOf(record)["recovery_score"] = 101)],
  ["recoveries", "state", (record) => (record["score_state"] = "LOST")],
  ["workouts", "strain", (record) => (scoreOf(record)["strain"] = 22)],
  ["workouts", "sport", (record) => (record["sport_name"] = null)],
  ["workouts", "end", (record) => (record["end"] = record["start"])],
];

/** What every tool answers, but for the number of records read, which has to differ. */
async function answersOf(world: WhoopWorld): Promise<Loose> {
  const client = createFakeWhoop(world);
  const answers = {
    today: await getToday(client),
    daily: await getDailyMetrics(client, { days: 7 }),
    calendar: await getCalendar(client, { days: 7 }),
    week: await getWeeklySummary(client, { week_start: "2026-04-09" }),
    recovery: await getTrend(client, { metric: "recovery", days: 7 }),
    strain: await getTrend(client, { metric: "strain", days: 7 }),
    asleep: await getTrend(client, { metric: "sleep_duration", days: 7 }),
    debt: await getSleepDebt(client, { days: 7 }),
    baselines: await getBaselines(client, { baseline_days: 14 }),
    periods: await comparePeriods(client, {
      period_a_start: "2026-04-02",
      period_a_end: "2026-04-08",
      period_b_start: "2026-04-09",
      period_b_end: "2026-04-15",
    }),
  };
  return JSON.parse(
    JSON.stringify(answers, (key, value: unknown) => (key === "records_fetched" ? "-" : value))
  ) as Loose;
}

/** An hour before the version that the world holds. */
function anEarlier(record: Loose): Loose {
  const version = structuredClone(record);
  version["updated_at"] = new Date(Date.parse(String(record["updated_at"])) - HOUR).toISOString();
  return version;
}

/** The world with an earlier version of one record before or after the latest. */
function withEarlier(
  world: WhoopWorld,
  collection: Collection,
  index: number,
  earlier: Loose,
  isFirst: boolean
): WhoopWorld {
  const both = structuredClone(world);
  listOf(both, collection).splice(isFirst ? index : index + 1, 0, earlier);
  return both;
}

const ORDERS: Array<[string, boolean]> = [
  ["listed first", true],
  ["listed second", false],
];

describe.each(DAMAGES)("two versions of one of the %s, one with a broken %s", (...damage) => {
  const [collection, , spoil] = damage;

  describe.each(ORDERS)("the earlier one %s", (_, isFirst) => {
    it.each([0, 1])(
      "leave no trace of the earlier one when it is broken (record %i)",
      async (n) => {
        const world = regularWorld();
        const earlier = anEarlier(listOf(world, collection)[n]!);
        spoil(earlier);

        expect(await answersOf(withEarlier(world, collection, n, earlier, isFirst))).toEqual(
          await answersOf(world)
        );
      }
    );

    it.each([0, 1])(
      "tell nothing of the earlier one when the latest is broken (record %i)",
      async (n) => {
        const world = regularWorld();
        const latest = listOf(world, collection)[n]!;
        const earlier = anEarlier(latest);
        spoil(latest);

        expect(await answersOf(withEarlier(world, collection, n, earlier, isFirst))).toEqual(
          await answersOf(world)
        );
      }
    );
  });
});

describe("two sound versions", () => {
  /** A figure of each collection that the answers tell. */
  const FIGURES: Array<[Collection, string, number]> = [
    ["cycles", "strain", 20],
    ["sleeps", "respiratory_rate", 25],
    ["recoveries", "recovery_score", 5],
    ["workouts", "strain", 20],
  ];

  it.each(ORDERS)("tell only the latest, the earlier one %s", async (_, isFirst) => {
    for (const [collection, figure, value] of FIGURES) {
      const world = regularWorld();
      const earlier = anEarlier(listOf(world, collection)[1]!);
      scoreOf(earlier)[figure] = value;

      expect(
        await answersOf(withEarlier(world, collection, 1, earlier, isFirst)),
        collection
      ).toEqual(await answersOf(world));
    }
  });
});

describe("a version of which only a part is known", () => {
  it.each(ORDERS)(
    "is no later than a sound one written at the same time: %s",
    async (_, isFirst) => {
      for (const [collection, , spoil] of DAMAGES) {
        const world = regularWorld();
        const twin = structuredClone(listOf(world, collection)[1]!);
        spoil(twin);

        expect(
          await answersOf(withEarlier(world, collection, 1, twin, isFirst)),
          collection
        ).toEqual(await answersOf(world));
      }
    }
  );

  it.each(ORDERS)("does not count when it comes from the future: %s", async (_, isFirst) => {
    for (const [collection, , spoil] of DAMAGES) {
      const world = regularWorld();
      const future = structuredClone(listOf(world, collection)[1]!);
      future["updated_at"] = new Date(GOLDEN_NOW.getTime() + HOUR).toISOString();
      const sound = withEarlier(world, collection, 1, structuredClone(future), isFirst);
      spoil(future);

      expect(
        await answersOf(withEarlier(world, collection, 1, future, isFirst)),
        collection
      ).toEqual(await answersOf(sound));
    }
  });

  it.each(ORDERS)("of a night does not leave its day to a short rest: %s", async (_, isFirst) => {
    const world = regularWorld();
    const night = world.sleeps[1]!;
    const again = new Date(Date.parse(night.end) - 1.5 * HOUR).toISOString();
    world.sleeps.push({ ...structuredClone(night), id: "short-part", start: again });
    night.end = again;
    const latest = listOf(world, "sleeps")[1]!;
    const earlier = anEarlier(latest);
    latest["end"] = latest["start"];

    const { days } = await getDailyMetrics(
      createFakeWhoop(withEarlier(world, "sleeps", 1, earlier, isFirst)),
      { days: 3 }
    );

    expect(days.find((day) => day.date === "2026-04-14")).toMatchObject({
      asleep_hours: null,
      time_in_bed_hours: null,
      recovery_score: 64,
    });
  });

  it.each(ORDERS)("holds against a sound one from the future: %s", async (_, isFirst) => {
    for (const [collection, , spoil] of DAMAGES) {
      const world = regularWorld();
      const latest = listOf(world, collection)[1]!;
      const future = structuredClone(latest);
      future["updated_at"] = new Date(GOLDEN_NOW.getTime() + HOUR).toISOString();
      spoil(latest);
      const { days } = await getDailyMetrics(createFakeWhoop(world), { days: 7 });

      const both = createFakeWhoop(withEarlier(world, collection, 1, future, isFirst));

      expect((await getDailyMetrics(both, { days: 7 })).days, collection).toEqual(days);
    }
  });

  it.each(ORDERS)("is called invalid in the first day of an account: %s", async (_, isFirst) => {
    for (const [collection, , spoil] of DAMAGES) {
      const world = regularWorld();
      for (const name of ["cycles", "sleeps", "recoveries", "workouts"] as const)
        listOf(world, name).splice(1);
      const latest = listOf(world, collection)[0]!;
      const earlier = anEarlier(latest);
      spoil(latest);

      expect(
        await answersOf(withEarlier(world, collection, 0, earlier, isFirst)),
        collection
      ).toEqual(await answersOf(world));
    }
  });

  it("counts once, however many versions are broken", async () => {
    for (const [collection, , spoil] of DAMAGES) {
      const world = regularWorld();
      const latest = listOf(world, collection)[1]!;
      const twin = { ...structuredClone(latest), created_at: "2026-04-01T00:00:00.000Z" };
      const earlier = anEarlier(latest);
      for (const version of [latest, twin, earlier]) spoil(version);
      const all = withEarlier(world, collection, 1, twin, true);

      expect(await answersOf(withEarlier(all, collection, 1, earlier, false)), collection).toEqual(
        await answersOf(world)
      );
    }
  });

  it("is not taken for a version of another record when its id is broken too", async () => {
    const world = regularWorld();
    const night = listOf(world, "sleeps")[1]!;
    const nap = { ...structuredClone(night), id: null, nap: true };
    night["id"] = null;
    listOf(world, "sleeps").push(nap);

    const { data_quality } = await getDailyMetrics(createFakeWhoop(world), { days: 7 });

    expect(data_quality.sources["sleep"]?.exclusions).toMatchObject({ invalid: 2 });
  });

  it("takes the times of a lost night from its latest sound version in any order", async () => {
    const world = regularWorld();
    const night = listOf(world, "sleeps")[1]!;
    const middle = anEarlier(night);
    const oldest = anEarlier(middle);
    oldest["end"] = new Date(Date.parse(String(night["end"])) - 12 * HOUR).toISOString();
    oldest["start"] = new Date(Date.parse(String(night["start"])) - 12 * HOUR).toISOString();
    night["end"] = night["start"];
    const oldestFirst = withEarlier(world, "sleeps", 1, middle, true);
    const oldestLast = withEarlier(world, "sleeps", 1, middle, false);

    const answers = [
      await answersOf(withEarlier(oldestFirst, "sleeps", 1, oldest, true)),
      await answersOf(withEarlier(oldestLast, "sleeps", 2, oldest, false)),
    ];

    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toEqual(await answersOf(withEarlier(world, "sleeps", 1, middle, true)));
  });
});
