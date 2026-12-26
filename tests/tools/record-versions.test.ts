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

/** The world with these versions of one record, in this order. */
function withVersions(
  world: WhoopWorld,
  collection: Collection,
  index: number,
  versions: Loose[]
): WhoopWorld {
  const all = structuredClone(world);
  listOf(all, collection).splice(index, 1, ...structuredClone(versions));
  return all;
}

/** The same versions in every order. */
function ordersOf<T>(versions: T[]): T[][] {
  if (versions.length < 2) return [versions];
  return versions.flatMap((first, index) =>
    ordersOf(versions.filter((_, other) => other !== index)).map((rest) => [first, ...rest])
  );
}

/** Late enough that one hour of offset is another date. */
const NEAR_MIDNIGHT = "2026-04-15T22:30:00.000Z";

const hoursBefore = (record: Loose, hours: number): string =>
  new Date(Date.parse(String(record["updated_at"])) - hours * HOUR).toISOString();

describe("the latest version of a sleep that cannot be used", () => {
  /** Two ways to lose it, of which only one leaves its times. */
  const LOSSES: Array<[string, (record: Loose) => void]> = [
    ["end", (record) => (record["end"] = record["start"])],
    ["user", (record) => (record["user_id"] = "nobody")],
  ];

  describe.each(LOSSES)("by its %s", (_, lose) => {
    it("still tells that it is of the daytime", async () => {
      const world = regularWorld();
      const night = listOf(world, "sleeps")[0]!;
      const latest = { ...structuredClone(night), nap: true };
      const earlier = anEarlier(night);
      lose(latest);

      for (const versions of ordersOf([earlier, latest])) {
        const answers = await answersOf(withVersions(world, "sleeps", 0, versions));

        expect(answers["today"]).toMatchObject({ recovery: null });
        expect(answers["recovery"]).toMatchObject({ measured_days: 6 });
        const alone = await answersOf(withVersions(world, "sleeps", 0, [latest]));
        for (const tool of ["daily", "calendar"])
          expect((answers[tool] as Loose)["days"]).toEqual((alone[tool] as Loose)["days"]);
      }
    });

    it("still tells that it is a night", async () => {
      const world = regularWorld();
      const latest = structuredClone(listOf(world, "sleeps")[0]!);
      const earlier = { ...anEarlier(latest), nap: true };
      lose(latest);

      for (const versions of ordersOf([earlier, latest])) {
        const { today, daily } = await answersOf(withVersions(world, "sleeps", 0, versions));

        expect(today).toMatchObject({ sleep: null, recovery: { score: 71 } });
        expect((daily as { days: Loose[] }).days[0]).toMatchObject({
          recovery_score: 71,
          asleep_hours: null,
          naps: null,
        });
      }
    });

    it("still tells its cycle", async () => {
      const world = regularWorld();
      const [newest, night] = listOf(world, "sleeps") as [Loose, Loose];
      const latest = structuredClone(night);
      const earlier = { ...anEarlier(night), cycle_id: newest["cycle_id"] };
      lose(latest);

      for (const versions of ordersOf([earlier, latest])) {
        const { today, daily } = await answersOf(withVersions(world, "sleeps", 1, versions));

        expect(today).toMatchObject({ recovery: { score: 71 } });
        expect((daily as { days: Loose[] }).days[0]).toMatchObject({ naps: 0 });
        expect((daily as { days: Loose[] }).days[1]).toMatchObject({ naps: null });
      }
    });

    it("leaves to the one before what it does not tell itself", async () => {
      const world = regularWorld();
      const night = listOf(world, "sleeps")[0]!;
      const oldest = { ...structuredClone(night), updated_at: hoursBefore(night, 2) };
      const middle = { ...anEarlier(night), nap: true };
      const latest = { ...structuredClone(night), nap: "yes" };
      lose(middle);
      lose(latest);

      for (const versions of ordersOf([oldest, middle, latest])) {
        const { today, recovery } = await answersOf(withVersions(world, "sleeps", 0, versions));

        expect(today).toMatchObject({ recovery: null });
        expect(recovery).toMatchObject({ measured_days: 6 });
      }
    });
  });

  it("tells more than another broken one that was written before it", async () => {
    const world = regularWorld();
    const night = listOf(world, "sleeps")[0]!;
    const oldest = { ...structuredClone(night), updated_at: hoursBefore(night, 2) };
    const middle = { ...anEarlier(night), user_id: "nobody", nap: true };
    const latest = { ...structuredClone(night), user_id: "nobody" };

    for (const versions of ordersOf([oldest, middle, latest])) {
      const { recovery } = await answersOf(withVersions(world, "sleeps", 0, versions));
      expect(recovery).toMatchObject({ measured_days: 7 });
    }
  });

  it("gives its day by the local time that tells today, when two are written at once", async () => {
    vi.setSystemTime(NEAR_MIDNIGHT);
    const world = regularWorld();
    const night = listOf(world, "sleeps")[0]!;
    Object.assign(night, { start: "2026-04-15T14:30:00.000Z", end: NEAR_MIDNIGHT });
    const lost = { ...structuredClone(night), user_id: "nobody" };
    const elsewhere = { ...structuredClone(lost), timezone_offset: "+01:00" };
    const withoutFigures = { ...structuredClone(night), score_state: "LOST" };

    for (const twin of [lost, withoutFigures])
      for (const versions of ordersOf([anEarlier(night), twin, elsewhere])) {
        const { daily } = await answersOf(withVersions(world, "sleeps", 0, versions));
        const { days, period } = daily as { days: Loose[]; period: Loose };

        const own = days.find((day) => day["cycle_id"] === night["cycle_id"]);
        expect(own?.["date"]).toBe(period["end"]);
      }
  });

  it("gives its own times when they hold, else those of the one before", async () => {
    const world = regularWorld();
    const night = listOf(world, "sleeps")[1]!;
    const dayEarlier = (time: unknown): string =>
      new Date(Date.parse(String(time)) - 24 * HOUR).toISOString();
    const latest: Loose = { ...structuredClone(night), user_id: "nobody" };
    const earlier = {
      ...anEarlier(night),
      start: dayEarlier(night["start"]),
      end: dayEarlier(night["end"]),
    };
    const cycle = night["cycle_id"];
    const dateOf = async (versions: Loose[]): Promise<unknown> => {
      const { daily } = await answersOf(withVersions(world, "sleeps", 1, versions));
      return (daily as { days: Loose[] }).days.find((day) => day["cycle_id"] === cycle)?.["date"];
    };

    for (const versions of ordersOf([earlier, latest]))
      expect(await dateOf(versions)).toBe("2026-04-14");
    for (const versions of ordersOf([earlier, { ...latest, end: latest["start"] }]))
      expect(await dateOf(versions)).toBe("2026-04-13");
  });
});

it("a workout of which the latest version lost its start costs only the day the one before tells", async () => {
  const world = regularWorld();
  const latest = structuredClone(listOf(world, "workouts")[1]!);
  const earlier = anEarlier(latest);
  // A time that can be told, but not in the form that WHOOP documents.
  latest["start"] = String(latest["start"]).replace("T", " ");

  const told = await getDailyMetrics(createFakeWhoop(world), { days: 7 });
  for (const versions of ordersOf([earlier, latest])) {
    const both = createFakeWhoop(withVersions(world, "workouts", 1, versions));
    const { days } = await getDailyMetrics(both, { days: 7 });

    const unknown = days.filter((day) => day.workouts === null);
    expect(unknown).toHaveLength(1);
    expect(told.days.find((day) => day.date === unknown[0]!.date)?.workouts).toBeGreaterThan(0);
  }
});

describe("records without an id that WHOOP could have given", () => {
  /** Of each collection the field that tells its records apart, and values that break it. */
  const IDS: Array<[Collection, string, unknown[]]> = [
    ["cycles", "id", ["", "first", 1.5]],
    ["sleeps", "id", ["", 0]],
    ["recoveries", "cycle_id", ["", "first", 1.5]],
    ["workouts", "id", ["", 0]],
  ];

  it.each(IDS)("are no versions of each other: %s", async (collection, field, broken) => {
    const withIds = (id: unknown): WhoopWorld => {
      const world = regularWorld();
      for (const n of [0, 1]) listOf(world, collection)[n]![field] = id;
      return world;
    };
    const expected = await answersOf(withIds(null));

    for (const id of broken) expect(await answersOf(withIds(id)), String(id)).toEqual(expected);
  });

  it("do not count for the cycle that has this number", async () => {
    const withId = (id: unknown): WhoopWorld => {
      const world = regularWorld();
      const sleep = listOf(world, "sleeps")[1]!;
      Object.assign(sleep, { id, cycle_id: null });
      return world;
    };

    const newest = listOf(regularWorld(), "cycles")[0]!["id"];
    expect(await answersOf(withId(newest))).toEqual(await answersOf(withId(null)));
  });
});

describe("versions written at the same time", () => {
  it.each(DAMAGES)("tell today by the sound one: %s with a broken %s", async (...damage) => {
    const [collection, , spoil] = damage;
    vi.setSystemTime(NEAR_MIDNIGHT);
    const world = regularWorld();
    const sound = listOf(world, collection)[0]!;
    const twin = { ...structuredClone(sound), timezone_offset: "+01:00" };
    spoil(twin);

    for (const versions of ordersOf([sound, twin]))
      expect(await answersOf(withVersions(world, collection, 0, versions))).toEqual(
        await answersOf(world)
      );
  });

  /** Of each collection a figure, a value it could have and one it could not. */
  const FIGURES: Array<[Collection, string, number, number]> = [
    ["cycles", "strain", 12, 22],
    ["sleeps", "respiratory_rate", 12, -1],
    ["recoveries", "recovery_score", 12, 101],
    ["workouts", "strain", 12, 22],
  ];

  /** Asked for by its cycle, as today does, WHOOP gives one recovery, and that one holds. */
  function listedOnly(collection: Collection): (answers: Loose) => Loose {
    return ({ today, ...others }) => (collection === "recoveries" ? others : { today, ...others });
  }

  it.each(FIGURES)(
    "give no figure when both are sound and differ: %s",
    async (collection, figure, value, broken) => {
      for (const index of [0, 1]) {
        const world = regularWorld();
        const sound = listOf(world, collection)[index]!;
        const twin = structuredClone(sound);
        scoreOf(twin)[figure] = value;
        const unusable = structuredClone(sound);
        scoreOf(unusable)[figure] = broken;
        const expected = await answersOf(withVersions(world, collection, index, [unusable]));
        const compared = listedOnly(collection);

        for (const versions of ordersOf([sound, twin, anEarlier(sound)]))
          expect(
            compared(await answersOf(withVersions(world, collection, index, versions)))
          ).toEqual(compared(expected));
      }
    }
  );

  it("are one when they say the same, whatever the order of their fields", async () => {
    for (const [collection] of FIGURES) {
      const world = regularWorld();
      const sound = listOf(world, collection)[1]!;
      const twin = Object.fromEntries(Object.entries(sound).reverse());

      for (const versions of ordersOf([sound, twin]))
        expect(await answersOf(withVersions(world, collection, 1, versions))).toEqual(
          await answersOf(world)
        );
    }
  });

  it("tell their place, though they differ, before a broken one does", async () => {
    vi.setSystemTime(NEAR_MIDNIGHT);
    for (const [collection, figure, value, broken] of FIGURES) {
      const world = regularWorld();
      const sound = listOf(world, collection)[0]!;
      const twin = structuredClone(sound);
      scoreOf(twin)[figure] = value;
      const elsewhere = { ...structuredClone(sound), timezone_offset: "+01:00" };
      scoreOf(elsewhere)[figure] = broken;
      const without = await answersOf(withVersions(world, collection, 0, [sound, twin]));
      const compared = listedOnly(collection);

      for (const versions of ordersOf([sound, twin, elsewhere]))
        expect(
          compared(await answersOf(withVersions(world, collection, 0, versions))),
          collection
        ).toEqual(compared(without));
    }
  });

  it("tell the same place in any order when none of them is sound", async () => {
    vi.setSystemTime(NEAR_MIDNIGHT);
    for (const [collection, figure, , broken] of FIGURES) {
      const world = regularWorld();
      const one = listOf(world, collection)[0]!;
      scoreOf(one)[figure] = broken;
      const other = { ...structuredClone(one), timezone_offset: "+01:00" };
      const lost = { ...structuredClone(one), timezone_offset: "+03:00", user_id: "nobody" };

      const [first, ...others] = await Promise.all(
        ordersOf([one, other, lost]).map((versions) =>
          answersOf(withVersions(world, collection, 0, versions))
        )
      );
      for (const answers of others) expect(answers, collection).toEqual(first);
    }
  });
});
