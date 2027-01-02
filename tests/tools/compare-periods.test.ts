/**
 * compare_periods: averages of two ranges of local days and what changed. The
 * rules of a day are tested in day-history.test.ts; here are the two periods,
 * on whole invented accounts whose numbers are listed in golden-worlds.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { comparePeriods, type PeriodComparison } from "../../src/tools/compare-periods.js";
import { aggregateOutputSchemas } from "../../src/tools/output-contracts.js";
import { mean } from "../../src/tools/stats-utils.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import {
  dailyNapsWorld,
  emptyWorld,
  farEastWorld,
  GOLDEN_NOW,
  lateShiftWorld,
  outageWorld,
  regularWorld,
} from "../helpers/golden-worlds.js";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

type Bounds = [start: string, end: string];

/** Nights 3 to 9 of the regular account. */
const LAST_WEEK: Bounds = ["2026-04-06", "2026-04-12"];
/** Nights 0 to 2; the day of night 0 is not over. */
const THIS_WEEK: Bounds = ["2026-04-13", "2026-04-15"];

function compare(
  world: WhoopWorld,
  a: Bounds = LAST_WEEK,
  b: Bounds = THIS_WEEK
): Promise<PeriodComparison> {
  return comparePeriods(createFakeWhoop(world), {
    period_a_start: a[0],
    period_a_end: a[1],
    period_b_start: b[0],
    period_b_end: b[1],
  });
}

/** The regular account with one value on every day of each week. */
function withLevels(before: number, after: number): WhoopWorld {
  const world = regularWorld();
  world.recoveries.forEach((recovery, night) => {
    recovery.score!.recovery_score = night < 3 ? after : before;
  });
  world.cycles.forEach((cycle, night) => {
    cycle.score!.strain = (night < 3 ? after : before) / 10;
  });
  return world;
}

/** The regular account that sleeps so many hours in every night of each week. */
function withSleep(before: number, after: number): WhoopWorld {
  const world = regularWorld();
  const mainSleeps = world.sleeps.filter((sleep) => !sleep.nap);
  mainSleeps.forEach((sleep, night) => {
    const asleep = Math.round((night < 3 ? after : before) * 3_600_000);
    Object.assign(sleep.score!.stage_summary, {
      total_in_bed_time_milli: asleep,
      total_awake_time_milli: 0,
      total_light_sleep_time_milli: asleep,
      total_slow_wave_sleep_time_milli: 0,
      total_rem_sleep_time_milli: 0,
    });
  });
  return world;
}

describe("a change of five percent", () => {
  it.each([
    [8, 8.4],
    [8, 7.6],
    [6.8, 7.14],
    [7, 7.35],
    [6.2, 5.89],
    [5.6, 5.88],
  ])("exactly reads as none: %d to %d hours", async (before, after) => {
    const { sleep } = await compare(withSleep(before, after));

    expect(sleep).toMatchObject({ period_a_avg_hours: before, period_b_avg_hours: after });
    expect(Math.abs(sleep.change_pct!)).toBeCloseTo(5, 9);
    expect(sleep.direction).toBe("unchanged");
  });

  it.each([
    [8, 8.41, "improved"],
    [8, 7.59, "declined"],
    [6.8, 7.15, "improved"],
    [8, 8.39, "unchanged"],
    [8, 7.61, "unchanged"],
  ])("is where a change begins: %d to %d hours", async (before, after, direction) => {
    expect((await compare(withSleep(before, after))).sleep.direction).toBe(direction);
  });
});

describe("compare_periods bounds", () => {
  it("are dates, both included, with a whole number of days", async () => {
    const { period_a, period_b } = await compare(regularWorld());

    expect(period_a).toEqual({ start: "2026-04-06", end: "2026-04-12", days: 7 });
    expect(period_b).toEqual({ start: "2026-04-13", end: "2026-04-15", days: 3 });
  });

  it.each<[string, Bounds, Bounds]>([
    [
      "to the last millisecond",
      ["2026-04-06T00:00:00.000Z", "2026-04-12T23:59:59.999Z"],
      ["2026-04-13T00:00:00Z", "2026-04-15T23:59:59Z"],
    ],
    [
      "up to the next midnight",
      ["2026-04-06T00:00:00+02:00", "2026-04-13T00:00:00+02:00"],
      ["2026-04-13T00:00:00+02:00", "2026-04-16T00:00:00+02:00"],
    ],
  ])("mean the same days when written as times %s", async (_, a, b) => {
    expect(await compare(regularWorld(), a, b)).toEqual(await compare(regularWorld()));
  });

  it("allow 90 days and no more", async () => {
    const before: Bounds = ["2025-12-01", "2025-12-02"];

    const { period_b } = await compare(regularWorld(), before, ["2026-01-15", "2026-04-14"]);
    expect(period_b.days).toBe(90);

    await expect(compare(regularWorld(), before, ["2026-01-15", "2026-04-15"])).rejects.toThrow(
      "91 days exceeds maximum of 90 days"
    );
  });

  it.each<[string, Bounds, Bounds, string]>([
    ["overlap", LAST_WEEK, ["2026-04-10", "2026-04-15"], "overlap"],
    ["share one day in reverse order", ["2026-04-12", "2026-04-15"], LAST_WEEK, "overlap"],
    ["share one day", LAST_WEEK, ["2026-04-12", "2026-04-15"], "overlap"],
    ["end before they start", LAST_WEEK, ["2026-04-15", "2026-04-13"], "before start"],
  ])("are refused before any request when they %s", async (_, a, b, message) => {
    const get = vi.fn();

    await expect(
      comparePeriods(
        { get },
        { period_a_start: a[0], period_a_end: a[1], period_b_start: b[0], period_b_end: b[1] }
      )
    ).rejects.toThrow(message);
    expect(get).not.toHaveBeenCalled();
  });

  it("refuses a period that starts after today", async () => {
    await expect(compare(regularWorld(), LAST_WEEK, ["2026-04-16", "2026-04-20"])).rejects.toThrow(
      /has not come/
    );
  });

  it("allows a current period ending past today and records a limitation (N4)", async () => {
    const comparison = await compare(regularWorld(), LAST_WEEK, ["2026-04-13", "2026-04-19"]);

    expect(comparison.period_b).toEqual({ start: "2026-04-13", end: "2026-04-19", days: 7 });
    expect(comparison.recovery.period_b_measured_days).toBe(3);
    expect(comparison.recovery.period_b_avg).toBeCloseTo((71 + 64 + 38) / 3);
    expect(comparison.data_quality.limitations).toContain(
      "Requested period extends past today; future days have no measurements and averages use only observed days."
    );
  });

  it("may name the later period first", async () => {
    const { recovery } = await compare(withLevels(60, 80), THIS_WEEK, LAST_WEEK);

    expect(recovery).toMatchObject({ period_a_avg: 80, period_b_avg: 60, direction: "declined" });
  });
});

describe("compare_periods averages", () => {
  it("rest on the days of each period, not on their neighbours", async () => {
    const { recovery, strain, data_quality } = await compare(regularWorld());

    expect(recovery.period_a_avg).toBeCloseTo((82 + 55 + 90 + 29 + 67 + 76 + 47) / 7);
    expect(recovery.period_b_avg).toBeCloseTo((71 + 64 + 38) / 3);
    expect(strain.period_a_avg).toBeCloseTo(10.4874, 4);
    expect(data_quality.sources.period_a_sleep?.records_used).toBe(7);
    expect(data_quality.sources.period_b_sleep?.records_used).toBe(3);
  });

  it("leave out the strain of the day that is not over", async () => {
    const { strain, data_quality } = await compare(regularWorld());

    expect(strain.period_b_avg).toBeCloseTo((8.0731 + 14.6619) / 2);
    expect(data_quality.sources.period_b_cycle?.exclusions.open_cycle).toBe(1);
  });

  it("count hours asleep, not hours in bed", async () => {
    const { sleep } = await compare(regularWorld());

    expect(sleep.period_b_avg_hours).toBeCloseTo(mean([7.23, 6.88, 6.71]));
  });

  it("use every night of 90 days, however many naps lie between", async () => {
    const { data_quality } = await compare(
      dailyNapsWorld(),
      ["2026-01-12", "2026-01-14"],
      ["2026-01-15", "2026-04-14"]
    );

    expect(data_quality.sources.period_b_sleep?.records_used).toBe(90);
  });

  it.each([
    ["far east", farEastWorld()],
    ["late shift", lateShiftWorld()],
  ])("place a night on the local day it ended: %s", async (_, world) => {
    // Sunday alone against Monday alone: nights 3 and 2, or 2 and 1 after late shifts.
    const { recovery } = await compare(
      world,
      ["2026-04-12", "2026-04-12"],
      ["2026-04-13", "2026-04-13"]
    );

    const nightOn = (day: string): number =>
      world.sleeps.findIndex((sleep) => {
        const offset = Number(sleep.timezone_offset.slice(0, 3)) * 3_600_000;
        return new Date(Date.parse(sleep.end) + offset).toISOString().startsWith(day);
      });
    const score = (day: string): number | undefined =>
      world.recoveries[nightOn(day)]?.score?.recovery_score;
    expect(recovery.period_a_avg).toBe(score("2026-04-12"));
    expect(recovery.period_b_avg).toBe(score("2026-04-13"));
  });
});

describe("compare_periods change", () => {
  it.each([
    [60, 80, 33.3333, "improved"],
    [80, 60, -25, "declined"],
    [80, 82, 2.5, "unchanged"],
  ])("of recovery from %d to %d is %d%%", async (before, after, change, direction) => {
    const { recovery } = await compare(withLevels(before, after));

    expect(recovery.change_pct).toBeCloseTo(change, 4);
    expect(recovery.direction).toBe(direction);
  });

  // WHOOP strain is not a linear scale, so a percentage of it would mislead.
  it.each([
    [6, 8, 2, "increased"],
    [8, 6, -2, "decreased"],
    [8, 8.01, 0.01, "increased"],
    [8, 8.004, 0, "unchanged"],
    [8, 7.996, 0, "unchanged"],
    [0, 5, 5, "increased"],
    [0, 0, 0, "unchanged"],
  ])("of strain from %d to %d is %d points", async (before, after, change, direction) => {
    const { strain } = await compare(withLevels(before * 10, after * 10));

    expect(strain.change_points).toBe(change);
    expect(strain.direction).toBe(direction);
    expect(strain).not.toHaveProperty("change_pct");
  });

  it("has no percentage from zero, only a direction", async () => {
    const { recovery } = await compare(withLevels(0, 50));

    expect(recovery).toEqual({
      period_a_avg: 0,
      period_a_measured_days: 7,
      period_b_avg: 50,
      period_b_measured_days: 3,
      change_pct: null,
      direction: "improved",
    });
  });

  it("from zero to zero is none", async () => {
    const { recovery } = await compare(withLevels(0, 0));

    expect(recovery).toMatchObject({ change_pct: 0, direction: "unchanged" });
  });
});

describe("compare_periods without some of the data", () => {
  it("does not call a period without records a fall to zero", async () => {
    const { recovery, sleep } = await compare(regularWorld(), ["2025-01-01", "2025-01-07"]);

    expect(recovery).toEqual({
      period_a_avg: null,
      period_a_measured_days: 0,
      period_b_avg: expect.closeTo(57.6667, 4),
      period_b_measured_days: 3,
      change_pct: null,
      direction: null,
    });
    expect(sleep).toMatchObject({ period_a_avg_hours: null, change_pct: null, direction: null });
  });

  it("is all nulls for a new account, without a warning", async () => {
    const comparison = await compare(emptyWorld());

    const nothing = { period_a_avg: null, period_b_avg: null, direction: null };
    expect(comparison).toMatchObject({
      recovery: { ...nothing, change_pct: null },
      strain: { ...nothing, change_points: null },
    });
    expect(comparison.warnings).toBeUndefined();
  });

  it("compares the rest and names the source that failed, in aggregate mode too", async () => {
    const comparison = await compare(outageWorld("/v2/activity/sleep"));

    expect(comparison.recovery.period_b_avg).toBeCloseTo(57.6667, 4);
    expect(comparison.sleep.period_b_avg_hours).toBeNull();
    expect(comparison.warnings).toEqual([
      "period_a_sleep: the WHOOP request failed, so its values are missing.",
      "period_b_sleep: the WHOOP request failed, so its values are missing.",
    ]);
    expect(aggregateOutputSchemas.compare_periods?.parse(comparison)).toMatchObject({
      warnings: comparison.warnings,
      data_quality: { sources: { period_a_sleep: { status: "fetch_failed" } } },
    });
  });

  it("fails with WHOOP's own error when nothing can be dated", async () => {
    await expect(compare(outageWorld("/v2/activity/sleep", "/v2/cycle"))).rejects.toMatchObject({
      statusCode: 500,
    });
  });
});
