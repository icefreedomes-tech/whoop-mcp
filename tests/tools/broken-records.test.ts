/**
 * One record that breaks WHOOP's format costs its own day and no other, and
 * nothing smaller takes its place.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCalendar } from "../../src/tools/get-calendar.js";
import { getDailyMetrics, type DailyRow } from "../../src/tools/get-daily-metrics.js";
import { getSleepDebt } from "../../src/tools/get-sleep-debt.js";
import { getToday } from "../../src/tools/get-today.js";
import { getTrend } from "../../src/tools/get-trend.js";
import { getWeeklySummary } from "../../src/tools/get-weekly-summary.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import { GOLDEN_NOW, regularWorld, secondSleepWorld } from "../helpers/golden-worlds.js";

type Loose = Record<string, unknown>;
type Damage = [string, (record: Loose) => void];

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const HOUR = 3_600_000;
const scoreOf = (record: Loose): Loose => record["score"] as Loose;

function onDay<T extends { start: string }>(records: T[], day: string): T {
  return records.find((record) => record.start.startsWith(day))!;
}

function spoil(record: object, damage: Damage[1]): void {
  damage(record as Loose);
}

/** The rows of a table by their date. */
async function rowsOf(world: WhoopWorld, days: number): Promise<Map<string, DailyRow>> {
  const { days: rows } = await getDailyMetrics(createFakeWhoop(world), { days });
  return new Map(rows.map((row) => [row.date, row]));
}

describe("a broken workout", () => {
  const DAMAGES: Damage[] = [
    ["its strain", (record) => (scoreOf(record)["strain"] = 22)],
    ["its sport", (record) => (record["sport_name"] = null)],
    ["its end", (record) => (record["end"] = record["start"])],
    ["its id", (record) => delete record["id"]],
  ];

  it.each(DAMAGES)(
    "of a day read for the norms only costs the table nothing: %s",
    async (_, damage) => {
      const world = regularWorld();
      const intact = await getDailyMetrics(createFakeWhoop(world), { days: 3 });
      spoil(onDay(world.workouts, "2026-03-31"), damage);

      const told = await getDailyMetrics(createFakeWhoop(world), { days: 3 });

      expect(told.days).toEqual(intact.days);
    }
  );

  it.each(DAMAGES)("leaves only its own day without a count: %s", async (_, damage) => {
    const world = regularWorld();
    const intact = await rowsOf(world, 7);
    spoil(onDay(world.workouts, "2026-04-12"), damage);

    const result = await getDailyMetrics(createFakeWhoop(world), { days: 7 });

    for (const row of result.days)
      expect(row).toEqual(
        row.date === "2026-04-12"
          ? { ...intact.get(row.date), workouts: null, workout_minutes: null, workout_sports: null }
          : intact.get(row.date)
      );
    expect(result.data_quality.sources["workout"]?.exclusions).toMatchObject({ invalid: 1 });
    expect(result.warnings).toEqual([
      "workout: 1 record did not match WHOOP's documented format and was left out.",
    ]);
  });

  it("keeps every count unknown when nothing tells when it was", async () => {
    const world = regularWorld();
    const client = createFakeWhoop(world);
    const lost = {
      get: async <T>(path: string): Promise<T> => {
        const answer = await client.get<{ records: Loose[] }>(path);
        const isFirstPage = path.startsWith("/v2/activity/workout?") && !path.includes("nextToken");
        if (isFirstPage) delete answer.records[0]!["start"];
        return answer as T;
      },
    };

    const { days, data_quality } = await getDailyMetrics(lost, { days: 3 });

    expect(days.map((row) => row.workouts)).toEqual([null, null, null]);
    expect(data_quality.sources["workout"]?.exclusions).toMatchObject({ invalid: 1 });
  });
});

describe("a broken sleep", () => {
  const DAMAGES: Damage[] = [
    ["its breathing rate", (record) => (scoreOf(record)["respiratory_rate"] = -1)],
    ["its stages", (record) => delete scoreOf(record)["stage_summary"]],
    ["its state", (record) => (record["score_state"] = "LOST")],
  ];
  const TIMES: Damage = ["its end", (record) => (record["end"] = record["start"])];

  /** A recovery that names a daytime sleep only, on 14 April. */
  function recoveryOfNap(): WhoopWorld {
    const world = regularWorld();
    world.sleeps[1]!.nap = true;
    return world;
  }

  it.each([...DAMAGES, TIMES])(
    "of another day does not let in a recovery without a night: %s",
    async (_, damage) => {
      const world = recoveryOfNap();
      spoil(world.sleeps[10]!, damage);
      const client = createFakeWhoop(world);

      const recoveryOn = async (days: number): Promise<number | null | undefined> =>
        (await getCalendar(client, { days })).days.find((day) => day.date === "2026-04-14")
          ?.recovery_score;

      expect(await recoveryOn(2)).toBeNull();
      expect(await recoveryOn(14)).toBeNull();
      expect((await rowsOf(world, 2)).get("2026-04-14")?.recovery_score).toBeNull();
    }
  );

  /** Of these nothing is left but the id, the cycle and the mark of a daytime sleep. */
  const LOST: Damage[] = [TIMES, ["its user", (record) => (record["user_id"] = "nobody")]];

  it.each([...DAMAGES, ...LOST])(
    "of the daytime does not let in the recovery that names it: %s",
    async (_, damage) => {
      const intact = await rowsOf(recoveryOfNap(), 7);
      const world = recoveryOfNap();
      spoil(world.sleeps[1]!, damage);
      const client = createFakeWhoop(world);

      const told = await rowsOf(world, 7);

      for (const [date, row] of intact)
        expect(told.get(date), date).toEqual(
          date === "2026-04-14" ? { ...row, naps: null, nap_hours: null } : row
        );
      for (const days of [2, 14])
        expect(
          (await getCalendar(client, { days })).days.find((day) => day.date === "2026-04-14")
            ?.recovery_score
        ).toBeNull();
      expect((await getTrend(client, { metric: "recovery", days: 7 })).dates).not.toContain(
        "2026-04-14"
      );
    }
  );

  it.each([...DAMAGES, ...LOST])(
    "of the daytime brings no recovery into get_today: %s",
    async (_, damage) => {
      const world = regularWorld();
      world.sleeps[0]!.nap = true;
      const intact = await getToday(createFakeWhoop(world));
      spoil(world.sleeps[0]!, damage);

      const { recovery, sleep, last_recorded_night } = await getToday(createFakeWhoop(world));

      expect(intact.recovery).toBeNull();
      expect({ recovery, sleep, last_recorded_night }).toEqual({
        recovery: null,
        sleep: null,
        last_recorded_night: intact.last_recorded_night,
      });
    }
  );

  it("of the night does not hand its day to the recovery of a sound nap", async () => {
    const world = recoveryOfNap();
    const nap = world.sleeps[1]!;
    const night = { ...structuredClone(nap), id: "lost-night", nap: false };
    night.end = night.start;
    world.sleeps.push(night);

    expect((await rowsOf(world, 3)).get("2026-04-14")?.recovery_score).toBeNull();
  });

  it("lets in the recovery of its cycle when it may have been the night", async () => {
    const world = regularWorld();
    spoil(world.sleeps[1]!, (record) => (record["nap"] = "perhaps"));

    expect((await rowsOf(world, 3)).get("2026-04-14")?.recovery_score).toBe(64);
  });

  it.each([...DAMAGES, TIMES])("leaves the naps of other days known: %s", async (_, damage) => {
    const world = regularWorld();
    const intact = await rowsOf(world, 7);
    spoil(world.sleeps[1]!, damage);

    const told = await rowsOf(world, 7);

    expect(told.get("2026-04-14")?.naps).toBeNull();
    for (const [date, row] of told)
      if (date !== "2026-04-14") expect(row, date).toEqual(intact.get(date));
  });

  /** The latest or an earlier night in two parts: six hours that are broken, then 90 sound minutes. */
  function brokenNight(night: number, damage: Damage[1]): WhoopWorld {
    const world = regularWorld();
    const whole = world.sleeps[night]!;
    const again = new Date(Date.parse(whole.end) - 1.5 * HOUR).toISOString();
    world.sleeps.push({ ...structuredClone(whole), id: "short-part", start: again });
    whole.end = again;
    spoil(whole, damage);
    return world;
  }

  it.each(DAMAGES)("is not replaced by the short rest of its night: %s", async (_, damage) => {
    const world = brokenNight(1, damage);
    const client = createFakeWhoop(world);
    const intact = regularWorld();

    const row = (await rowsOf(world, 3)).get("2026-04-14");
    expect(row).toMatchObject({
      asleep_hours: null,
      time_in_bed_hours: null,
      respiratory_rate: null,
      recovery_score: 64,
      day_strain: 8.0731,
      naps: null,
    });
    expect(row?.date_estimated).toBeUndefined();

    const { days, measured_days } = await getCalendar(client, { days: 7 });
    expect(days.find((day) => day.date === "2026-04-14")?.sleep_hours).toBeNull();
    expect(measured_days.sleep_hours).toBe(6);

    const debt = await getSleepDebt(client, { days: 7 });
    expect(debt.nights.map((night) => night.date)).not.toContain("2026-04-14");
    expect(debt.data_quality.sources["sleep"]?.exclusions).toMatchObject({ invalid: 1 });

    const trend = await getTrend(client, { metric: "sleep_duration", days: 7 });
    expect(trend.dates).not.toContain("2026-04-14");

    const week = { week_start: "2026-04-13" };
    const summary = await getWeeklySummary(client, week);
    expect(summary.measured_days.sleep_duration).toBe(
      (await getWeeklySummary(createFakeWhoop(intact), week)).measured_days.sleep_duration - 1
    );
  });

  it.each(DAMAGES)("of today is not replaced in get_today either: %s", async (_, damage) => {
    const world = brokenNight(0, damage);

    const today = await getToday(createFakeWhoop(world));

    expect(today.date).toBe("2026-04-15");
    expect(today.sleep).toBeNull();
    expect(today.recovery?.score).toBe(71);
    expect(today.data_quality.sources["sleep"]).toMatchObject({
      status: "invalid",
      exclusions: { invalid: 1 },
    });
    expect((await rowsOf(world, 1)).get("2026-04-15")).toMatchObject({
      asleep_hours: null,
      recovery_score: 71,
    });
  });

  it.each(DAMAGES)(
    "is not replaced by the short sleep of a second cycle: %s",
    async (_, damage) => {
      const world = secondSleepWorld();
      const client = createFakeWhoop(world);
      const before = await getCalendar(client, { days: 7 });
      const nights = new Map<string, typeof world.sleeps>();
      for (const sleep of world.sleeps.filter((record) => !record.nap)) {
        const date = new Date(Date.parse(sleep.end) + 2 * HOUR).toISOString().slice(0, 10);
        nights.set(date, [...(nights.get(date) ?? []), sleep]);
      }
      const [date, both] = [...nights].find(([, sleeps]) => sleeps.length === 2)!;
      const length = (sleep: { start: string; end: string }): number =>
        Date.parse(sleep.end) - Date.parse(sleep.start);
      spoil(both.sort((left, right) => length(right) - length(left))[0]!, damage);

      const after = await getCalendar(createFakeWhoop(world), { days: 7 });

      expect(before.days.find((day) => day.date === date)?.sleep_hours).not.toBeNull();
      expect(after.days.find((day) => day.date === date)?.sleep_hours).toBeNull();
    }
  );

  it("is told by the longer part when the broken one is the shorter", async () => {
    const world = regularWorld();
    const whole = world.sleeps[1]!;
    const again = new Date(Date.parse(whole.end) - 1.5 * HOUR).toISOString();
    const part = { ...structuredClone(whole), id: "short-part", start: again };
    whole.end = again;
    spoil(part, DAMAGES[0]![1]);
    world.sleeps.push(part);

    const row = (await rowsOf(world, 2)).get("2026-04-14");

    expect(row?.asleep_hours).not.toBeNull();
    expect(row?.naps).toBeNull();
  });
});

/** One record of each collection with a figure that cannot be, some nights ago. */
const EACH: Array<[string, (world: WhoopWorld, night: number) => void]> = [
  ["cycle", (world, night) => (world.cycles[night]!.score!.strain = 22)],
  ["sleep", (world, night) => (world.sleeps[night]!.score!.respiratory_rate = -1)],
  ["recovery", (world, night) => (world.recoveries[night]!.score!.recovery_score = 101)],
  [
    "workout",
    (world, night) =>
      (onDay(world.workouts, world.sleeps[night]!.end.slice(0, 10)).score!.strain = 22),
  ],
];

describe("a broken record of any kind", () => {
  // A longer range reads more history, and nothing in it may change what is known of a date.
  it.each(EACH)("does not change what a date tells in a longer range: %s", async (_, damage) => {
    const world = regularWorld();
    world.sleeps[1]!.nap = true;
    damage(world, 9);
    const client = createFakeWhoop(world);
    const [short, long] = [await rowsOf(world, 3), await rowsOf(world, 14)];
    const [days, month] = [
      (await getCalendar(client, { days: 3 })).days,
      (await getCalendar(client, { days: 30 })).days,
    ];

    for (const [date, row] of short) expect(long.get(date), date).toEqual(row);
    expect(month.slice(0, 3)).toEqual(days);
  });

  it("does not outlive the corrected version of itself", async () => {
    const world = regularWorld();
    const intact = await rowsOf(world, 3);
    const [sound] = world.sleeps;
    const broken = { ...structuredClone(sound!), updated_at: sound!.end };
    spoil(broken, (record) => (scoreOf(record)["respiratory_rate"] = -1));
    world.sleeps.unshift(broken);

    expect(await rowsOf(world, 3)).toEqual(intact);
  });
});

describe("what an answer says of broken records", () => {
  it.each(EACH)("counts one only where its day is shown: %s", async (source, damage) => {
    const world = regularWorld();
    damage(world, 9);
    const about = async (days: number): Promise<unknown[]> => {
      const { data_quality, warnings } = await getDailyMetrics(createFakeWhoop(world), { days });
      return [data_quality.sources[source]?.exclusions["invalid"], warnings];
    };

    expect(await about(3)).toEqual([undefined, undefined]);
    expect(await about(14)).toEqual([
      1,
      [`${source}: 1 record did not match WHOOP's documented format and was left out.`],
    ]);
  });

  const WEEK = { week_start: "2026-04-06" };

  it.each<Damage>([
    ["its strain", (record) => (scoreOf(record)["strain"] = 22)],
    ["its end", (record) => (record["end"] = record["start"])],
  ])("hides the workouts of a week only when one of them is broken: %s", async (_, damage) => {
    const world = regularWorld();
    const intact = await getWeeklySummary(createFakeWhoop(world), WEEK);
    const [before, during] = [structuredClone(world), structuredClone(world)];
    spoil(onDay(before.workouts, "2026-04-05"), damage);
    spoil(onDay(during.workouts, "2026-04-08"), damage);

    expect((await getWeeklySummary(createFakeWhoop(before), WEEK)).workouts).toEqual(
      intact.workouts
    );
    expect((await getWeeklySummary(createFakeWhoop(during), WEEK)).workouts.count).toBeNull();
  });

  it("calls a week without workouts empty when the only one read is a broken one before it", async () => {
    const world = regularWorld();
    world.workouts = [onDay(world.workouts, "2026-04-05")];
    world.workouts[0]!.score!.strain = 22;

    const { workouts, data_quality } = await getWeeklySummary(createFakeWhoop(world), WEEK);

    expect(workouts.count).toBe(0);
    expect(data_quality.sources["workout"]).toMatchObject({ status: "missing", exclusions: {} });
  });

  it("calls a source invalid when the days shown have only broken records", async () => {
    const world = regularWorld();
    world.sleeps[0]!.score!.respiratory_rate = -1;

    const { data_quality } = await getDailyMetrics(createFakeWhoop(world), { days: 1 });

    expect(data_quality.sources["sleep"]).toMatchObject({
      status: "invalid",
      records_used: 0,
      exclusions: { invalid: 1 },
    });
  });
});
