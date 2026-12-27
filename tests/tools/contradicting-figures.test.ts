/**
 * Figures that each fit WHOOP's format can still contradict each other: more sleep
 * than time in bed, a need below nothing, an average pulse above the highest one.
 * Nothing tells which of them is wrong, so none of them is told, in any tool, and
 * everything they do not touch stays.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarGrid } from "../../src/tools/get-calendar.js";
import type { DailyMetrics } from "../../src/tools/get-daily-metrics.js";
import type { SleepDebtReport } from "../../src/tools/get-sleep-debt.js";
import type { TodaySnapshot } from "../../src/tools/get-today.js";
import type { WhoopWorld } from "../helpers/fake-whoop.js";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";
import { answersOf, HOUR, type Loose } from "../helpers/versions.js";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

interface Answers extends Loose {
  today: TodaySnapshot;
  daily: DailyMetrics;
  calendar: CalendarGrid;
  debt: SleepDebtReport;
}

/** The answers for the regular account with something changed in it. */
async function answersAfter(change: (world: WhoopWorld) => void = () => {}): Promise<Answers> {
  const world = regularWorld();
  change(world);
  return (await answersOf(world)) as Answers;
}

type Sleep = WhoopWorld["sleeps"][number];
const stagesOf = (sleep: Sleep): NonNullable<Sleep["score"]>["stage_summary"] =>
  sleep.score!.stage_summary;

describe("a night with more sleep than time in bed", () => {
  const impossible = (world: WhoopWorld): void => {
    stagesOf(world.sleeps[0]!).total_in_bed_time_milli = HOUR;
  };

  it("has no figures in any tool, and keeps its times and all that is not of it", async () => {
    const intact = await answersAfter();
    const { today, daily, calendar, debt, ...others } = await answersAfter(impossible);
    const night = intact.daily.days[0]!;

    expect(today).toMatchObject({ sleep: null, recovery: intact.today.recovery });
    expect(today.data_quality.sources["sleep"]).toMatchObject({
      status: "invalid",
      exclusions: { invalid: 1 },
    });
    expect(daily.days[0]).toMatchObject({
      date: night.date,
      sleep_start: night.sleep_start,
      sleep_end: night.sleep_end,
      time_in_bed_hours: null,
      asleep_hours: null,
      awake_hours: null,
      sleep_efficiency_pct: null,
      recovery_score: 71,
      day_strain: night.day_strain,
    });
    expect(daily.days.slice(1)).toEqual(intact.daily.days.slice(1));
    expect(daily.data_quality.sources["sleep"]?.exclusions).toEqual({ invalid: 1 });
    expect(daily.warnings).toHaveLength(1);
    expect(calendar.days[0]).toMatchObject({ sleep_hours: null, time_in_bed_hours: null });
    expect(debt.nights).toEqual(intact.debt.nights.slice(1));
    expect(others["asleep"]).toMatchObject({ measured_days: 6 });
    expect(others["recovery"]).toMatchObject({ measured_days: 7 });
  });

  /** What the parts of a night add up to beyond its time in bed. */
  const withSurplus = (milliseconds: number) => (world: WhoopWorld) => {
    stagesOf(world.sleeps[0]!).total_in_bed_time_milli -= milliseconds;
  };

  it("is one only beyond what rounding can do", async () => {
    for (const surplus of [1, 1_000, 60_000])
      expect(
        (await answersAfter(withSurplus(surplus))).today.sleep,
        String(surplus)
      ).not.toBeNull();
    for (const surplus of [60_001, 600_000])
      expect((await answersAfter(withSurplus(surplus))).today.sleep, String(surplus)).toBeNull();
  });

  it("is none when the parts leave some of the time in bed open, as in WHOOP's own example", async () => {
    const { today, daily } = await answersAfter((world) => {
      stagesOf(world.sleeps[0]!).total_in_bed_time_milli += 24 * 60_000;
    });
    expect(today.sleep).toMatchObject({ asleep_hours: 7.2 });
    expect(daily.data_quality.sources["sleep"]?.exclusions).toEqual({});
  });

  it("is one too when the time awake or without data is too long", async () => {
    for (const part of ["total_awake_time_milli", "total_no_data_time_milli"] as const) {
      const { today, daily } = await answersAfter((world) => {
        stagesOf(world.sleeps[0]!)[part] += 5 * HOUR;
      });
      expect(today.sleep, part).toBeNull();
      expect(daily.days[0], part).toMatchObject({ asleep_hours: null, awake_hours: null });
    }
  });

  it("takes nothing from a sleep of the daytime, of which only its times are told", async () => {
    const withNap = (inBed: number) => (world: WhoopWorld) => {
      const nap = structuredClone(world.sleeps[1]!);
      const [start, end] = ["2026-04-14T12:00:00.000Z", "2026-04-14T13:30:00.000Z"];
      Object.assign(nap, { id: "nap", nap: true, start, end });
      stagesOf(nap).total_in_bed_time_milli = inBed;
      world.sleeps.push(nap);
    };
    const answers = await answersAfter(withNap(HOUR));
    expect(answers.daily.days[1]).toMatchObject({ naps: 1, nap_hours: 1.5 });
    expect(answers).toEqual(await answersAfter(withNap(24 * HOUR)));
  });
});

describe("a need for sleep whose parts contradict each other", () => {
  type Need = NonNullable<Sleep["score"]>["sleep_needed"];
  const needing = (need: Partial<Need>) => (world: WhoopWorld) => {
    Object.assign(world.sleeps[0]!.score!.sleep_needed, {
      baseline_milli: HOUR,
      need_from_sleep_debt_milli: 0,
      need_from_recent_strain_milli: 0,
      need_from_recent_nap_milli: 0,
      ...need,
    });
  };

  it.each<[string, Partial<Need>]>([
    ["a nap takes more than all of it", { need_from_recent_nap_milli: -2 * HOUR }],
    ["a debt takes more than all of it", { need_from_sleep_debt_milli: -2 * HOUR }],
    [
      "only a debt makes up for a nap",
      { need_from_recent_nap_milli: -2 * HOUR, need_from_sleep_debt_milli: 3 * HOUR },
    ],
  ])("is unknown in every tool, and the sleep stays known: %s", async (_, need) => {
    const intact = await answersAfter();
    const { today, daily, debt, ...others } = await answersAfter(needing(need));

    expect(daily.days[0]).toEqual({
      ...intact.daily.days[0],
      sleep_need_hours: null,
      sleep_need_baseline_hours: null,
      sleep_need_debt_hours: null,
      sleep_need_recent_strain_hours: null,
      sleep_need_recent_nap_hours: null,
    });
    expect(daily.days.slice(1)).toEqual(intact.daily.days.slice(1));
    expect(debt.nights).toEqual(intact.debt.nights.slice(1));
    expect(debt.standing_debt_date).toBe("2026-04-14");
    for (const { data_quality, warnings } of [daily, debt]) {
      expect(data_quality.sources["sleep"]?.exclusions).toMatchObject({ invalid_need: 1 });
      expect(warnings).toEqual([
        "sleep: 1 record has a need for sleep that contradicts itself, which was left out.",
      ]);
    }
    expect(today).toEqual(intact.today);
    expect(others["asleep"]).toMatchObject({ measured_days: 7 });
  });

  it("is known when a nap only lowers it, to nothing at the least", async () => {
    for (const [nap, total] of [
      [-0.5 * HOUR, 0.5],
      [-HOUR, 0],
    ] as const) {
      const { daily, debt } = await answersAfter(needing({ need_from_recent_nap_milli: nap }));
      expect(daily.days[0]).toMatchObject({
        sleep_need_hours: total,
        sleep_need_recent_nap_hours: nap / HOUR,
      });
      expect(debt.nights[0]).toMatchObject({ needed_hours: total, debt_hours: 0 });
    }
  });
});

describe("an average pulse above the highest one", () => {
  const beating = (average: number, highest: number) => (world: WhoopWorld) => {
    Object.assign(world.cycles[1]!.score!, {
      average_heart_rate: average,
      max_heart_rate: highest,
    });
  };

  it("leaves both unknown and the rest of the day as it is", async () => {
    const intact = await answersAfter();
    const { daily, ...others } = await answersAfter(beating(120, 90));

    expect(daily.days[1]).toEqual({
      ...intact.daily.days[1],
      average_heart_rate: null,
      max_heart_rate: null,
    });
    expect(daily.days[0]).toEqual(intact.daily.days[0]);
    expect(daily.data_quality.sources["cycle"]?.exclusions).toEqual({ invalid_heart_rate: 1 });
    expect(daily.warnings).toEqual([
      "cycle: 1 record has heart rates that contradict each other, which were left out.",
    ]);
    expect(others["strain"]).toMatchObject({ measured_days: 6 });
  });

  it("is none when they are equal", async () => {
    const { daily } = await answersAfter(beating(90, 90));
    expect(daily.days[1]).toMatchObject({ average_heart_rate: 90, max_heart_rate: 90 });
    expect(daily.data_quality.sources["cycle"]?.exclusions).toEqual({});
  });
});
