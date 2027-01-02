/**
 * Versions of a record that were written at the same moment. Nothing says which of them
 * holds, so only what all of them tell alike is told, whatever their order.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";
import {
  anEarlier,
  answersOf,
  DAMAGES,
  listOf,
  NEAR_MIDNIGHT,
  ordersOf,
  scoreOf,
  withVersions,
  type Collection,
  type Loose,
} from "../helpers/versions.js";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
  // The pause that spares WHOOP between two pages is of no use here, and hundreds would add up.
  vi.stubGlobal("setTimeout", (run: () => void) => setImmediate(run));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("versions written at the same time", () => {
  /** Asked for by its cycle, as today does, WHOOP gives one recovery, and that one holds. */
  function listedOnly(collection: Collection): (answers: Loose) => Loose {
    return ({ today, ...others }) => (collection === "recoveries" ? others : { today, ...others });
  }

  it.each(DAMAGES)("tell today by the sound one: %s with a broken %s", async (...damage) => {
    const [collection, , spoil] = damage;
    vi.setSystemTime(NEAR_MIDNIGHT);
    const world = regularWorld();
    const sound = listOf(world, collection)[0]!;
    const twin = { ...structuredClone(sound), timezone_offset: "+01:00" };
    spoil(twin);
    const compared = listedOnly(collection);

    for (const versions of ordersOf([sound, twin]))
      expect(compared(await answersOf(withVersions(world, collection, 0, versions)))).toEqual(
        compared(await answersOf(world))
      );
  });

  /** Of each collection a figure, a value it could have and one it could not. */
  const FIGURES: Array<[Collection, string, number, number]> = [
    ["cycles", "strain", 12, 22],
    ["sleeps", "respiratory_rate", 12, -1],
    ["recoveries", "recovery_score", 12, 101],
    ["workouts", "strain", 12, 22],
  ];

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

  it.each(FIGURES)("are one whatever the order of their fields: %s", async (collection) => {
    const world = regularWorld();
    const sound = listOf(world, collection)[1]!;
    const twin = Object.fromEntries(Object.entries(sound).reverse());

    for (const versions of ordersOf([sound, twin]))
      expect(await answersOf(withVersions(world, collection, 1, versions))).toEqual(
        await answersOf(world)
      );
  });

  /** Ways to write a record that say nothing else of what the tools use. */
  const SAME: Array<[string, (twin: Loose) => void]> = [
    ["a field that is not known here", (twin) => (twin["a_new_field"] = "of tomorrow")],
    ["a figure that is not known here", (twin) => (scoreOf(twin)["a_new_figure"] = 1)],
    [
      "the spelling of the moment",
      (twin) => (twin["updated_at"] = String(twin["updated_at"]).replace("Z", "+00:00")),
    ],
  ];

  it.each(SAME)("are one when they differ only in %s", async (_, change) => {
    for (const [collection] of FIGURES) {
      const world = regularWorld();
      const sound = listOf(world, collection)[1]!;
      const twin = structuredClone(sound);
      change(twin);
      expect(twin).not.toEqual(sound);

      const { today, daily } = await answersOf(withVersions(world, collection, 1, [twin, sound]));
      const alone = await answersOf(world);
      expect(daily, collection).toEqual(alone["daily"]);
      expect(today, collection).toEqual(alone["today"]);
    }
  });

  it.each(["sleeps", "cycles"] as const)(
    "keep agreed times when measurements differ: %s",
    async (collection) => {
      const world = regularWorld();
      const record = listOf(world, collection)[1]!;
      const twin = structuredClone(record);
      scoreOf(twin)[collection === "sleeps" ? "respiratory_rate" : "strain"] = 17;
      const answers = (): ReturnType<typeof answersOf> =>
        answersOf(withVersions(world, collection, 1, [record, twin]));
      const expected = await answers();
      for (const field of ["start", "end"])
        twin[field] = String(twin[field]).replace(".000Z", "+00:00");
      expect(await answers()).toEqual(expected);
    }
  );

  it.each(["cycles", "sleeps", "workouts"] as const)(
    "treat all zero offsets alike: %s",
    async (collection) => {
      const world = regularWorld();
      const record = listOf(world, collection)[1]!;
      record["timezone_offset"] = "Z";
      const expected = await answersOf(world);
      const copies = ["+00:00", "-00:00"].map((timezone_offset) => ({
        ...record,
        timezone_offset,
      }));
      expect(await answersOf(withVersions(world, collection, 1, [record, ...copies]))).toEqual(
        expected
      );
    }
  );

  it("are one when a figure is missing in one and null in the other", async () => {
    const world = regularWorld();
    const sound = listOf(world, "recoveries")[1]!;
    scoreOf(sound)["skin_temp_celsius"] = null;
    const twin = structuredClone(sound);
    delete scoreOf(twin)["skin_temp_celsius"];

    const { daily } = await answersOf(withVersions(world, "recoveries", 1, [twin, sound]));
    expect(daily).toEqual((await answersOf(world))["daily"]);
  });

  it.each(FIGURES)(
    "are of one moment however that moment is written: %s",
    async (collection, figure, value) => {
      const world = regularWorld();
      const sound = listOf(world, collection)[1]!;
      const twin = structuredClone(sound);
      scoreOf(twin)[figure] = value;
      const elsewhere = structuredClone(twin);
      elsewhere["updated_at"] = String(sound["updated_at"]).replace("Z", "+00:00");
      expect(elsewhere["updated_at"]).not.toBe(sound["updated_at"]);

      expect(
        await answersOf(withVersions(world, collection, 1, [sound, elsewhere])),
        collection
      ).toEqual(await answersOf(withVersions(world, collection, 1, [sound, twin])));
    }
  );

  it("tell today by the earliest of the ends on which they differ", async () => {
    vi.setSystemTime("2026-04-15T22:30:00.000Z");
    const world = regularWorld();
    const ended = (collection: Collection, end: string, timezone_offset: string): Loose => ({
      ...structuredClone(listOf(world, collection)[0]!),
      start: "2026-04-15T15:00:00.000Z",
      end,
      timezone_offset,
    });
    const [early, late] = ["2026-04-15T16:00:00.000Z", "2026-04-15T20:00:00.000Z"].map((end) =>
      ended("workouts", end, "+02:00")
    );
    listOf(world, "sleeps").unshift({
      ...ended("sleeps", "2026-04-15T18:00:00.000Z", "+01:00"),
      id: "nap-elsewhere",
      nap: true,
    });
    const dayWith = async (versions: Loose[]): Promise<unknown> =>
      ((await answersOf(withVersions(world, "workouts", 0, versions)))["today"] as Loose)["date"];

    expect(await dayWith([early!])).toBe("2026-04-15");
    expect(await dayWith([late!])).toBe("2026-04-16");
    for (const versions of ordersOf([early!, late!]))
      expect(await dayWith(versions)).toBe("2026-04-15");
  });

  it.each(FIGURES)(
    "tell their place, though they differ, before a broken one does: %s",
    async (collection, figure, value, broken) => {
      vi.setSystemTime(NEAR_MIDNIGHT);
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
  );

  it.each(FIGURES)(
    "tell the same place in any order when none of them is sound: %s",
    async (collection, figure, _, broken) => {
      vi.setSystemTime(NEAR_MIDNIGHT);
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
  );

  it("tell their place by the one that only lacks its figures", async () => {
    vi.setSystemTime(NEAR_MIDNIGHT);
    const world = regularWorld();
    const night = listOf(world, "sleeps")[0]!;
    scoreOf(night)["respiratory_rate"] = -1;
    night["timezone_offset"] = "+01:00";
    const lost = { ...structuredClone(night), timezone_offset: "+03:00", user_id: "nobody" };
    // Of the newest record: the others are of an offset by which the next day has begun.
    listOf(world, "workouts").splice(0);
    const expected = await answersOf(world);
    expect((expected["today"] as Loose)["date"]).toBe("2026-04-15");

    for (const versions of ordersOf([night, lost]))
      expect(await answersOf(withVersions(world, "sleeps", 0, versions))).toEqual(expected);
  });

  // A recovery tells no place of its own.
  it.each(FIGURES.filter(([collection]) => collection !== "recoveries"))(
    "are not decided by a majority: %s",
    async (collection, figure, value) => {
      vi.setSystemTime(NEAR_MIDNIGHT);
      const world = regularWorld();
      const other = listOf(world, collection)[0]!;
      const one = { ...structuredClone(other), timezone_offset: "+01:00" };
      const alike = structuredClone(one);
      scoreOf(alike)[figure] = value;
      const expected = await answersOf(withVersions(world, collection, 0, [one, other]));
      expect((expected["today"] as Loose)["date"]).toBe("2026-04-16");

      for (const versions of ordersOf([one, alike, other]))
        expect(await answersOf(withVersions(world, collection, 0, versions))).toEqual(expected);
    }
  );
});
