/**
 * get_calendar: one row per local day, each with the values get_daily_metrics
 * gives that day. The rules of a day are tested in day-history.test.ts; here is
 * the grid itself, on whole invented accounts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCalendar, type CalendarGrid } from "../../src/tools/get-calendar.js";
import { getDailyMetrics } from "../../src/tools/get-daily-metrics.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import {
  bandOffWorld,
  dailyNapsWorld,
  emptyWorld,
  farEastWorld,
  GOLDEN_NOW,
  irregularWorld,
  lateShiftWorld,
  outageWorld,
  pendingWorld,
  regularWorld,
  secondSleepWorld,
} from "../helpers/golden-worlds.js";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function calendar(
  world: WhoopWorld,
  params: { days?: number; start?: string } = {}
): Promise<CalendarGrid> {
  return getCalendar(createFakeWhoop(world), params);
}

const dates = (grid: CalendarGrid): string[] => grid.days.map((day) => day.date);

describe("get_calendar grid", () => {
  it("shows the last seven days, newest first, unless asked otherwise", async () => {
    const grid = await calendar(regularWorld());

    expect(grid.period).toEqual({ start: "2026-04-09", end: "2026-04-15", days: 7 });
    expect(dates(grid)).toEqual([
      "2026-04-15",
      "2026-04-14",
      "2026-04-13",
      "2026-04-12",
      "2026-04-11",
      "2026-04-10",
      "2026-04-09",
    ]);
  });

  it("shows as many days as asked for", async () => {
    const grid = await calendar(regularWorld(), { days: 3 });

    expect(grid.period).toEqual({ start: "2026-04-13", end: "2026-04-15", days: 3 });
    expect(grid.days).toHaveLength(3);
  });

  it("goes forward from a start date", async () => {
    const grid = await calendar(regularWorld(), { start: "2026-04-06", days: 3 });

    expect(grid.period).toEqual({ start: "2026-04-06", end: "2026-04-08", days: 3 });
    expect(dates(grid)).toEqual(["2026-04-06", "2026-04-07", "2026-04-08"]);
  });

  it("ends today when the days would reach into the future", async () => {
    const grid = await calendar(regularWorld(), { start: "2026-04-13", days: 10 });

    expect(grid.period).toEqual({ start: "2026-04-13", end: "2026-04-15", days: 3 });
    expect(dates(grid)).toEqual(["2026-04-13", "2026-04-14", "2026-04-15"]);
  });

  it("refuses a start in the future instead of an empty answer", async () => {
    await expect(calendar(regularWorld(), { start: "2026-05-01" })).rejects.toThrow(
      "The period starts on 2026-05-01, which has not come yet."
    );
  });

  it("ends on the local today, which can be a day ahead of UTC", async () => {
    vi.setSystemTime("2026-04-14T21:45:00.000Z"); // 07:45 on 15 April in Sydney

    const grid = await calendar(farEastWorld(), { days: 1 });

    expect(grid.days).toMatchObject([{ date: "2026-04-15", recovery_score: 71 }]);
  });

  it("keeps a row for a day without records, with nulls and no zeros", async () => {
    const world = regularWorld();
    world.cycles.splice(1, 1);
    world.sleeps.splice(1, 1);
    world.recoveries.splice(1, 1);

    const grid = await calendar(world, { days: 2 });

    expect(grid.days[1]).toEqual({
      date: "2026-04-14",
      recovery_score: null,
      recovery_zone: null,
      sleep_hours: null,
      time_in_bed_hours: null,
      sleep_performance_pct: null,
      day_strain: null,
      steps: null,
      cycle_complete: null,
    });
  });

  it("is a grid of nulls for a new account, without a warning", async () => {
    const grid = await calendar(emptyWorld());

    expect(grid.days).toHaveLength(7);
    expect(grid.averages).toEqual({ recovery: null, sleep_hours: null, strain: null, steps: null });
    expect(grid.warnings).toBeUndefined();
  });
});

describe("get_calendar values", () => {
  it("sleep hours are hours asleep, with time in bed beside them", async () => {
    const [today] = (await calendar(regularWorld(), { days: 1 })).days;

    expect(today).toEqual({
      date: "2026-04-15",
      recovery_score: 71,
      recovery_zone: "green",
      sleep_hours: 7.23,
      time_in_bed_hours: 7.67,
      sleep_performance_pct: 88,
      day_strain: 2.3517,
      steps: 1893,
      cycle_complete: false,
    });
  });

  it("averages leave out strain and steps of the day that is not over", async () => {
    const { averages, measured_days } = await calendar(regularWorld(), { days: 3 });

    expect(averages).toEqual({
      recovery: 57.7, // 71, 64, 38
      sleep_hours: 6.9, // 7.23, 6.88, 6.71
      strain: 11.4, // 8.0731, 14.6619
      steps: 11095.5, // 7288, 14903
    });
    expect(measured_days).toEqual({ recovery: 3, sleep_hours: 3, strain: 2, steps: 2 });
  });

  it("averages are rounded once, not from days that are rounded already", async () => {
    const world = regularWorld();
    const nights = world.sleeps.filter((sleep) => !sleep.nap);
    // Both nights are shown as 5.15 hours; on average they are 5.14525.
    for (const [night, hours] of [5.1451, 5.1454].entries())
      Object.assign(nights[night]!.score!.stage_summary, {
        total_light_sleep_time_milli: hours * 3_600_000,
        total_slow_wave_sleep_time_milli: 0,
        total_rem_sleep_time_milli: 0,
      });
    const { days, averages } = await calendar(world, { days: 2 });
    expect(days.map((day) => day.sleep_hours)).toEqual([5.15, 5.15]);
    expect(averages.sleep_hours).toBe(5.1);
  });

  it("averages that lie halfway are rounded up, however the computer adds them", async () => {
    const world = regularWorld();
    // 25.65 / 3 = 8.55, which binary fractions make 8.549999999999999.
    for (const [day, strain] of [11.95, 9.95, 3.75].entries())
      world.cycles[day + 1]!.score!.strain = strain;
    expect((await calendar(world, { days: 4 })).averages.strain).toBe(8.6);
  });

  it("scores that WHOOP has not finished are null while steps already count", async () => {
    const [today] = (await calendar(pendingWorld(), { days: 1 })).days;

    expect(today).toMatchObject({ recovery_score: null, sleep_hours: null, day_strain: null });
    expect(today?.steps).toBe(1893);
  });

  it("cover every day of a long range, however many naps lie between", async () => {
    const grid = await calendar(dailyNapsWorld(), { days: 90 });

    expect(grid.days.filter((day) => day.sleep_hours === null)).toEqual([]);
  });

  it.each([
    ["regular", regularWorld()],
    ["irregular", irregularWorld()],
    ["far east", farEastWorld()],
    ["late shift", lateShiftWorld()],
    ["band off", bandOffWorld()],
    ["sleep outage", outageWorld("/v2/activity/sleep")],
  ])("are those of get_daily_metrics on the same day: %s", async (_, world) => {
    const daily = await getDailyMetrics(createFakeWhoop(world), { days: 14 });
    const grid = await calendar(world, { days: 14 });

    const recorded = grid.days.filter((day) => daily.days.some((row) => row.date === day.date));
    expect(recorded).toHaveLength(daily.days.length);
    for (const day of recorded) {
      expect(daily.days.find((row) => row.date === day.date)).toMatchObject({
        recovery_score: day.recovery_score,
        recovery_zone: day.recovery_zone,
        asleep_hours: day.sleep_hours,
        time_in_bed_hours: day.time_in_bed_hours,
        sleep_performance_pct: day.sleep_performance_pct,
        day_strain: day.day_strain,
        steps: day.steps,
        cycle_complete: day.cycle_complete,
      });
    }
  });

  it("come from the main sleep on a day with two WHOOP cycles, and this is said", async () => {
    const grid = await calendar(secondSleepWorld(), { days: 2 });

    expect(grid.days[1]).toMatchObject({ recovery_score: 64, sleep_hours: 6.88, steps: 7288 });
    expect(grid.data_quality.sources.cycle?.exclusions.second_cycle_same_day).toBe(1);
  });
});

describe("get_calendar without some of the data", () => {
  it("shows the rest and names the source that failed", async () => {
    const grid = await calendar(outageWorld("/v2/recovery"), { days: 1 });

    expect(grid.days).toMatchObject([{ recovery_score: null, sleep_hours: 7.23, steps: 1893 }]);
    expect(grid.warnings).toEqual([
      "recovery: the WHOOP request failed, so its values are missing.",
    ]);
  });

  it("fails with WHOOP's own error when nothing can be dated", async () => {
    await expect(calendar(outageWorld("/v2/activity/sleep", "/v2/cycle"))).rejects.toMatchObject({
      statusCode: 500,
    });
  });
});
