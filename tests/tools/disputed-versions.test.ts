/**
 * WHOOP can serve versions of a record that were written at the same moment and say
 * different things. Nothing tells which one holds, so an answer rests only on what all
 * of them say alike, and never on the order of the records or of the keys in them.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDailyMetrics, type DailyMetrics } from "../../src/tools/get-daily-metrics.js";
import type { TodaySnapshot } from "../../src/tools/get-today.js";
import { projectAggregate } from "../../src/tools/output-contracts.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";
import {
  anEarlier,
  answersOf,
  backwards,
  HOUR,
  listOf,
  ordersOf,
  scoreOf,
  withVersions,
  type Collection,
  type Loose,
} from "../helpers/versions.js";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
  vi.stubGlobal("setTimeout", (run: () => void) => setImmediate(run));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Change = (record: Loose) => Loose;

const moved = (time: unknown, hours: number): string =>
  new Date(Date.parse(String(time)) + hours * HOUR).toISOString();
const shifted =
  (field: string, hours: number): Change =>
  (record) => ({ ...record, [field]: moved(record[field], hours) });
const withField =
  (field: string, value: unknown): Change =>
  (record) => ({ ...record, [field]: value });

/** Where it is already the next day while the rest of the account still has this one. */
const TOMORROW = "+13:00";

/** Each field that says to which day, cycle or person a record belongs. */
const DISPUTES: Array<[Collection, string, Change]> = [
  ["sleeps", "nap", withField("nap", true)],
  ["sleeps", "cycle_id, that of the night before", withField("cycle_id", -5_002)],
  ["sleeps", "cycle_id, an unknown one", withField("cycle_id", 1)],
  ["sleeps", "start", shifted("start", 1)],
  ["sleeps", "end", shifted("end", -1)],
  ["sleeps", "end, on another day", shifted("end", -7)],
  ["sleeps", "timezone_offset", withField("timezone_offset", TOMORROW)],
  ["sleeps", "created_at", shifted("created_at", -1)],
  ["cycles", "start", shifted("start", 1)],
  ["cycles", "end", (record) => ({ ...record, end: record["end"] ? null : moved(GOLDEN_NOW, -3) })],
  ["cycles", "timezone_offset", withField("timezone_offset", TOMORROW)],
  ["recoveries", "sleep_id", withField("sleep_id", "another")],
  ["recoveries", "created_at", shifted("created_at", -9)],
  [
    "recoveries",
    "score",
    (record) => ({ ...record, score: { ...scoreOf(record), recovery_score: 5 } }),
  ],
  ["workouts", "start", shifted("start", -24)],
  ["workouts", "end", shifted("end", 1)],
  ["workouts", "timezone_offset", withField("timezone_offset", TOMORROW)],
  ["workouts", "sport_name", withField("sport_name", "chess")],
];

/** What both versions are: whole, without usable figures, or of use only in single fields. */
const STATES: Array<[string, Change]> = [
  ["sound", (record) => record],
  [
    "broken",
    (record) => ({ ...record, score: { ...scoreOf(record), respiratory_rate: "x", strain: "x" } }),
  ],
  ["lost", withField("user_id", "nobody")],
];

/** Every way in which WHOOP could write and list the same versions. */
function listings(versions: Loose[]): Loose[][] {
  return ordersOf(versions).flatMap((listed) =>
    listed.reduce<Loose[][]>(
      (written, version) =>
        written.flatMap((others) => [
          [...others, version],
          [...others, backwards(version)],
        ]),
      [[]]
    )
  );
}

const AGGREGATE: Array<[string, string]> = [
  ["week", "get_weekly_summary"],
  ["recovery", "get_trend"],
  ["debt", "get_sleep_debt"],
  ["baselines", "get_baselines"],
  ["periods", "compare_periods"],
];

/** What both modes tell, as the text a client gets: the order of keys and lists counts too. */
function told(answers: Loose): Record<string, string> {
  const aggregate = AGGREGATE.map(([name, tool]) => [
    `aggregate ${name}`,
    projectAggregate(tool, answers[name] as Loose),
  ]);
  return Object.fromEntries(
    [...Object.entries(answers), ...aggregate].map(([name, answer]) => [
      String(name),
      JSON.stringify(answer),
    ])
  );
}

/** Each dispute, over the newest record and over the one before it. */
const DISPUTED = DISPUTES.flatMap(([collection, field, change]) =>
  [0, 1].map((index) => ({ collection, field, change, index }))
);

describe.each(STATES)("two %s versions written at once", (_, state) => {
  it.each(DISPUTED)(
    "of $collection $index that differ in their $field give one answer in any order",
    async ({ collection, change, index }) => {
      const record = listOf(regularWorld(), collection)[index]!;
      const versions = [state(record), state(change(record))];
      const [first, ...others] = await Promise.all(
        listings(versions).map(async (listed) =>
          told(await answersOf(withVersions(regularWorld(), collection, index, listed)))
        )
      );
      for (const answers of others) expect(answers).toEqual(first);
    }
  );
});

/** The answers when these versions stand for a record of the regular account. */
async function answersWith(
  collection: Collection,
  index: number,
  ...changes: Change[]
): Promise<{ today: TodaySnapshot; daily: DailyMetrics; all: Loose }> {
  const record = listOf(regularWorld(), collection)[index]!;
  const versions = changes.map((change) => change(record));
  const all = await answersOf(withVersions(regularWorld(), collection, index, versions));
  return {
    today: all["today"] as TodaySnapshot,
    daily: all["daily"] as DailyMetrics,
    all,
  };
}

const same: Change = (record) => record;

describe("a night of which two versions differ", () => {
  it("in being of the daytime has no figures and no certain day, but its cycle keeps its recovery", async () => {
    const { today, daily, all } = await answersWith("sleeps", 0, same, withField("nap", true));

    expect(today).toMatchObject({
      sleep: null,
      recovery: null,
      last_recorded_night: { date_estimated: true, recovery: { score: 71 }, sleep: null },
    });
    expect(daily.days[0]).toMatchObject({
      date_estimated: true,
      recovery_score: 71,
      asleep_hours: null,
      naps: null,
      day_strain: 2.3517,
    });
    expect(all["recovery"]).toMatchObject({ measured_days: 7 });
    expect(daily.data_quality.sources["sleep"]?.exclusions).toEqual({ invalid: 1 });
  });

  it("in its cycle belongs to neither, and leaves the night of the other one alone", async () => {
    const intact = (await answersWith("sleeps", 0, same)).daily.days;
    const { daily } = await answersWith("sleeps", 0, same, withField("cycle_id", -5_002));

    expect(daily.days[0]).toMatchObject({ recovery_score: 71, asleep_hours: null, naps: null });
    expect(daily.days[2]).toEqual({ ...intact[2], naps: null, nap_hours: null });
    for (const day of [1, 3, 4, 5, 6]) expect(daily.days[day]).toEqual(intact[day]);
  });

  it("in its end by an hour keeps its day and the start they agree on", async () => {
    const intact = (await answersWith("sleeps", 0, same)).daily.days[0]!;
    const { today, daily } = await answersWith("sleeps", 0, same, shifted("end", -1));

    expect(daily.days[0]).toMatchObject({
      date: intact.date,
      sleep_start: intact.sleep_start,
      sleep_end: null,
      asleep_hours: null,
      recovery_score: 71,
    });
    expect(daily.days[0]).not.toHaveProperty("date_estimated");
    expect(today).toMatchObject({ date: "2026-04-15", sleep: null, recovery: { score: 71 } });
  });

  it("in the day of its end is dated as if its sleep were unknown", async () => {
    // Asleep at 23:30: by one version awake at 23:50 of that day, by the other at 07:05 of the next.
    const { daily } = await answersWith("sleeps", 2, same, shifted("end", -7.25));

    expect(daily.days[2]).toMatchObject({ date: "2026-04-13", date_estimated: true });
  });

  it("in its local time does not tell what day it is now", async () => {
    const { today, daily } = await answersWith(
      "sleeps",
      0,
      same,
      withField("timezone_offset", TOMORROW)
    );

    expect(today.date).toBe("2026-04-15");
    expect(daily.period.end).toBe("2026-04-15");
  });

  it("but in its end only still tells where the person is", async () => {
    const elsewhere = withField("timezone_offset", TOMORROW);
    const { today } = await answersWith("sleeps", 0, elsewhere, (record) =>
      elsewhere(shifted("end", -1)(record))
    );

    expect(today.date).toBe("2026-04-16");
  });

  it("is not replaced by the short rest of its cycle", async () => {
    for (const change of [withField("nap", true), shifted("end", -1), shifted("end", -7)]) {
      const world = regularWorld();
      const night = listOf(world, "sleeps")[1]!;
      const rest = {
        ...structuredClone(night),
        id: "short-part",
        start: moved(night["end"], 1),
        end: moved(night["end"], 2),
      };
      listOf(world, "sleeps").push(rest);
      const listed = withVersions(world, "sleeps", 1, [night, change(night)]);

      const { daily, asleep } = await answersOf(listed);

      expect((daily as DailyMetrics).days[1]).toMatchObject({ asleep_hours: null });
      expect(asleep).toMatchObject({ measured_days: 6 });
    }
  });

  it("is told by an earlier version only in what they leave open", async () => {
    const record = listOf(regularWorld(), "sleeps")[0]!;
    const lost = withField("user_id", "nobody");
    const versions = [anEarlier(record), lost(record), lost(withField("nap", true)(record))];

    for (const listed of listings(versions)) {
      const world = withVersions(regularWorld(), "sleeps", 0, listed);
      const daily = await getDailyMetrics(createFakeWhoop(world), { days: 7 });
      expect(daily.days[0]).toMatchObject({
        recovery_score: 71,
        asleep_hours: null,
      });
    }
  });
});

describe("a workout of which two versions differ", () => {
  it("in its day leaves both days without a count, and no other", async () => {
    const intact = (await answersWith("workouts", 1, same)).daily.days;
    const world = regularWorld();
    const { start } = listOf(world, "workouts")[1]!;
    const { daily } = await answersWith("workouts", 1, same, shifted("start", -24));

    const unknown = daily.days.filter((day) => day.workouts === null);
    expect(unknown).toHaveLength(2);
    expect(unknown.map((day) => day.date)).toContain(String(start).slice(0, 10));
    for (const [index, day] of daily.days.entries())
      if (day.workouts !== null) expect(day).toEqual(intact[index]);
  });

  it("in its local time does not tell what day it is now", async () => {
    vi.setSystemTime("2026-04-15T21:00:00.000Z");
    const world = regularWorld();
    const workout: Loose = {
      ...structuredClone(listOf(world, "workouts")[0]!),
      id: "the-latest",
      start: "2026-04-15T17:00:00.000Z",
      end: "2026-04-15T18:00:00.000Z",
    };
    const versions = [workout, withField("timezone_offset", TOMORROW)(workout)];
    for (const listed of listings(versions)) {
      const both: WhoopWorld = structuredClone(world);
      listOf(both, "workouts").unshift(...listed);
      expect((await answersOf(both))["today"]).toMatchObject({ date: "2026-04-15" });
    }
  });
});

it("two versions of the open cycle, one of which has ended, give no strain of today", async () => {
  const { today, all } = await answersWith("cycles", 0, same, (record) => ({
    ...record,
    end: moved(GOLDEN_NOW, -3),
  }));

  expect(today.strain?.day_strain ?? null).toBeNull();
  expect(today.data_quality.sources["cycle"]?.exclusions).toEqual({ invalid: 1 });
  expect(all["strain"]).toMatchObject({ measured_days: 6 });
});

it("the sports of a day stand in the order of its workouts", async () => {
  const world = regularWorld();
  const [workout] = listOf(world, "workouts") as [Loose];
  const at = (id: string, sport_name: string, hours: number): Loose => ({
    ...structuredClone(workout),
    id,
    sport_name,
    start: moved(workout["start"], hours),
    end: moved(workout["end"], hours),
  });
  const added = [at("b", "rowing", -2), at("a", "yoga", -4)];
  const texts = await Promise.all(
    listings(added).map(async (listed) => {
      const all = structuredClone(world);
      listOf(all, "workouts").push(...listed);
      return told(await answersOf(all));
    })
  );
  for (const text of texts) expect(text).toEqual(texts[0]);
  expect(texts[0]!["daily"]).toContain(
    JSON.stringify(["yoga", "rowing", workout["sport_name"]]).slice(1, -1)
  );
});
