/**
 * get_weekly_summary: the averages and totals of seven local days. The rules of
 * a day are tested in day-history.test.ts; here is the week itself, on whole
 * invented accounts whose numbers are listed in golden-worlds.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDailyMetrics } from "../../src/tools/get-daily-metrics.js";
import { getWeeklySummary, type WeeklySummary } from "../../src/tools/get-weekly-summary.js";
import { aggregateOutputSchemas } from "../../src/tools/output-contracts.js";
import { mean } from "../../src/tools/stats-utils.js";
import { TREND_RULE } from "../../src/tools/day-history.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import {
  emptyWorld,
  farEastWorld,
  GOLDEN_NOW,
  irregularWorld,
  lateShiftWorld,
  outageWorld,
  regularWorld,
  secondSleepWorld,
} from "../helpers/golden-worlds.js";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function week(world: WhoopWorld, week_start?: string): Promise<WeeklySummary> {
  return getWeeklySummary(createFakeWhoop(world), { week_start });
}

/** Nights 3 to 9 of the regular account: Monday 6 to Sunday 12 April. */
const LAST_WEEK = "last week";

describe("get_weekly_summary week", () => {
  it("runs from Monday to Sunday and is the current one by default", async () => {
    expect(await week(regularWorld())).toMatchObject({
      week_start: "2026-04-13",
      week_end: "2026-04-19",
    });
  });

  it("is the local one: Monday has begun in Sydney while it is Sunday in UTC", async () => {
    vi.setSystemTime("2026-04-12T21:45:00.000Z");

    const summary = await week(farEastWorld());

    expect(summary).toMatchObject({ week_start: "2026-04-13", week_end: "2026-04-19" });
    // Only Monday's night belongs to it, not the seven of the week before.
    expect(summary.recovery).toMatchObject({ average_score: 38, trend: null });
  });

  it.each([
    [LAST_WEEK, "2026-04-06", "2026-04-12"],
    ["2026-03-31", "2026-03-31", "2026-04-06"],
    ["2026-03-31T00:00:00.000Z", "2026-03-31", "2026-04-06"],
  ])("can be chosen: %s", async (expression, week_start, week_end) => {
    expect(await week(regularWorld(), expression)).toMatchObject({ week_start, week_end });
  });
});

describe("get_weekly_summary figures", () => {
  it("rest on the seven nights of the week, not on its neighbours", async () => {
    const { recovery, sleep, workouts, strain, data_quality } = await week(
      regularWorld(),
      LAST_WEEK
    );

    expect(recovery.average_score).toBeCloseTo((82 + 55 + 90 + 29 + 67 + 76 + 47) / 7);
    expect(recovery).toMatchObject({ min_score: 29, max_score: 90, trend: "stable" });
    expect(recovery.average_hrv).toBeCloseTo(56.8655, 4);
    expect(recovery.average_rhr).toBeCloseTo(52.4286, 4);
    expect(sleep.average_performance_pct).toBeCloseTo(84.8571, 4);
    expect(sleep.average_efficiency_pct).toBeCloseTo(93.125, 4);
    expect(strain.average_daily_strain).toBeCloseTo(10.4874, 4);
    expect(strain.max_daily_strain).toBe(16.3304);
    expect(workouts).toEqual({
      count: 5,
      scored_count: 5,
      // 8.4163 lifting; walks of 4.9551, 6.4551, 4.9551 and 6.4551. Strains do not add up.
      average_strain: expect.closeTo(6.2473, 4),
      max_strain: 8.4163,
      total_calories_kj: 4951.5,
      totals_complete: true,
      sport_breakdown: { walking: 4, weightlifting: 1 },
    });
    for (const source of ["cycle", "sleep", "recovery"])
      expect(data_quality.sources[source]?.records_used).toBe(7);
  });

  it("count hours asleep, with time in bed beside them", async () => {
    const { sleep } = await week(regularWorld());

    expect(sleep.average_duration_hours).toBeCloseTo(mean([7.23, 6.88, 6.71]));
    expect(sleep.average_time_in_bed_hours).toBeCloseTo(mean([7.67, 7.5, 7.58]));
  });

  it("leave out the strain of the day that is not over", async () => {
    const { strain, data_quality } = await week(regularWorld());

    expect(strain.average_daily_strain).toBeCloseTo((8.0731 + 14.6619) / 2);
    expect(strain.max_daily_strain).toBe(14.6619);
    expect(data_quality.sources.cycle?.exclusions.open_cycle).toBe(1);
  });

  it.each([
    ["regular", regularWorld()],
    ["irregular", irregularWorld()],
    ["far east", farEastWorld()],
    ["late shift", lateShiftWorld()],
  ])("are the averages of the rows of get_daily_metrics: %s", async (_, world) => {
    const { days } = await getDailyMetrics(createFakeWhoop(world), { days: 7, start: LAST_WEEK });
    const { recovery, sleep, strain } = await week(world, LAST_WEEK);

    const average = (values: Array<number | null>): number =>
      mean(values.filter((value) => value !== null));
    expect(recovery.average_score).toBeCloseTo(average(days.map((day) => day.recovery_score)));
    expect(recovery.average_hrv).toBeCloseTo(average(days.map((day) => day.hrv_rmssd_milli)));
    expect(sleep.average_duration_hours).toBeCloseTo(average(days.map((day) => day.asleep_hours)));
    expect(strain.average_daily_strain).toBeCloseTo(average(days.map((day) => day.day_strain)));
  });

  it("take one cycle for a day with two", async () => {
    const { recovery, data_quality } = await week(secondSleepWorld());

    expect(recovery.average_score).toBeCloseTo((71 + 64 + 38) / 3);
    expect(data_quality.sources.cycle?.exclusions.second_cycle_same_day).toBe(1);
  });

  it("say on how many days each average rests", async () => {
    const world = regularWorld();
    world.sleeps[1]!.score!.sleep_performance_percentage = null;

    const summary = await week(world);

    // Three days so far, the last of them not over.
    expect(summary.measured_days).toEqual({
      recovery: 3,
      hrv: 3,
      rhr: 3,
      sleep_duration: 3,
      time_in_bed: 3,
      sleep_performance: 2,
      sleep_efficiency: 3,
      strain: 2,
    });
    expect(aggregateOutputSchemas.get_weekly_summary?.parse(summary)).toMatchObject({
      measured_days: summary.measured_days,
    });
  });

  it("leave out percentages WHOOP did not measure", async () => {
    const world = regularWorld();
    world.sleeps[1]!.score!.sleep_performance_percentage = null;
    delete world.sleeps[1]!.score!.sleep_efficiency_percentage;

    const { sleep } = await week(world);

    expect(sleep.average_performance_pct).toBe((88 + 63) / 2);
    expect(sleep.average_efficiency_pct).toBeCloseTo((94.3125 + 88.4583) / 2);
  });

  it.each([
    ["PENDING_SCORE", "pending"],
    ["UNSCORABLE", "unscored"],
  ] as const)("have no workout figures while every score is %s", async (state, reason) => {
    const world = regularWorld();
    world.workouts = world.workouts.slice(0, 1);
    world.workouts[0]!.score_state = state;
    delete world.workouts[0]!.score;

    const { workouts, data_quality } = await week(world);

    expect(workouts).toEqual({
      count: 1,
      scored_count: 0,
      average_strain: null,
      max_strain: null,
      total_calories_kj: null,
      totals_complete: false,
      sport_breakdown: { walking: 1 },
    });
    expect(data_quality.sources.workout?.exclusions[reason]).toBe(1);
  });

  it("keeps workout count and sport breakdown when the sole workout is SCORED with null score (N2)", async () => {
    const world = regularWorld();
    world.workouts = world.workouts.slice(0, 1);
    world.workouts[0]!.sport_name = "running";
    world.workouts[0]!.score_state = "SCORED";
    world.workouts[0]!.score = null as unknown as undefined;

    const summary = await week(world);
    const daily = await getDailyMetrics(createFakeWhoop(world), { days: 7 });

    expect(daily.days.find((day) => day.date === "2026-04-14")?.workouts).toBe(1);
    expect(summary.workouts).toEqual({
      count: 1,
      scored_count: 0,
      average_strain: null,
      max_strain: null,
      total_calories_kj: null,
      totals_complete: false,
      sport_breakdown: { running: 1 },
    });
    expect(summary.warnings).toContain(
      "workout: 1 record was marked SCORED without a score. Only the score is unavailable."
    );
  });

  it("still blanks workout counts when a workout record is structurally invalid", async () => {
    const world = regularWorld();
    world.workouts = [
      {
        id: "broken",
        start: "2026-04-14T09:00:00.000Z",
        end: "2026-04-14T10:00:00.000Z",
        sport_name: null,
      } as unknown as (typeof world.workouts)[number],
    ];

    const { workouts } = await week(world);

    expect(workouts).toEqual({
      count: null,
      scored_count: null,
      average_strain: null,
      max_strain: null,
      total_calories_kj: null,
      totals_complete: null,
      sport_breakdown: null,
    });
  });

  it("say that totals are partial while one workout has no score", async () => {
    const whole = await week(regularWorld(), LAST_WEEK);
    const world = regularWorld();
    const pending = world.workouts.find(({ start }) => start.startsWith("2026-04-09"))!;
    const { kilojoule } = pending.score!;
    // The old score still on the record is not final and does not count.
    pending.score_state = "PENDING_SCORE";

    const { workouts } = await week(world, LAST_WEEK);

    expect(whole.workouts).toMatchObject({ totals_complete: true });
    expect(workouts).toMatchObject({
      count: whole.workouts.count,
      scored_count: whole.workouts.count! - 1,
      average_strain: expect.closeTo((4.9551 + 6.4551 + 4.9551 + 6.4551) / 4),
      max_strain: 6.4551,
      total_calories_kj: expect.closeTo(whole.workouts.total_calories_kj! - kilojoule),
      totals_complete: false,
    });
  });
});

describe("get_weekly_summary recovery trend", () => {
  function withScores(scores: Array<number | null>): WhoopWorld {
    const world = regularWorld();
    // Night 9 is Monday of last week, night 3 its Sunday.
    scores.forEach((score, day) => {
      const recovery = world.recoveries[9 - day]!;
      if (score === null) delete recovery.score;
      else recovery.score!.recovery_score = score;
      if (score === null) recovery.score_state = "UNSCORABLE";
    });
    return world;
  }

  it.each([
    ["improving", [50, 55, 60, 65, 70, 75, 80]],
    ["declining", [80, 75, 70, 65, 60, 55, 50]],
    ["stable", [60, 70, 60, 70, 60, 70, 60]],
  ])("reads forward in time: %s", async (trend, scores) => {
    expect((await week(withScores(scores), LAST_WEEK)).recovery.trend).toBe(trend);
  });

  it("counts the days between scores, not their order", async () => {
    // Side by side the four scores look like a clear rise; six days apart they do not.
    const scores = [50, 70, 72, null, null, null, 66];

    expect((await week(withScores(scores), LAST_WEEK)).recovery.trend).toBe("stable");
  });

  it.each([
    ["one score", [50, null, null, null, null, null, null], 50, null],
    ["three scores in a clear rise", [50, 60, 70, null, null, null, null], 60, null],
    ["four", [50, 60, 70, 80, null, null, null], 65, "improving"],
  ])("needs four scores, as in get_trend: %s", async (_, scores, average_score, trend) => {
    const { recovery, data_quality } = await week(withScores(scores), LAST_WEEK);

    expect(recovery).toMatchObject({ average_score, trend });
    expect(data_quality.limitations).toContain(TREND_RULE);
  });
});

describe("get_weekly_summary without some of the data", () => {
  it("has nulls instead of zeros for a new account, and no workouts", async () => {
    const summary = await week(emptyWorld());

    expect(summary).toMatchObject({
      recovery: {
        average_score: null,
        min_score: null,
        max_score: null,
        average_hrv: null,
        average_rhr: null,
        trend: null,
      },
      sleep: {
        average_duration_hours: null,
        average_time_in_bed_hours: null,
        average_performance_pct: null,
        average_efficiency_pct: null,
      },
      workouts: {
        count: 0,
        average_strain: null,
        max_strain: null,
        total_calories_kj: 0,
        totals_complete: true,
      },
      strain: { average_daily_strain: null, max_daily_strain: null },
    });
    expect(summary.warnings).toBeUndefined();
  });

  it("summarizes the rest and names the source that failed", async () => {
    const summary = await week(outageWorld("/v2/activity/sleep"), LAST_WEEK);

    expect(summary.recovery.min_score).toBe(29);
    expect(summary.sleep.average_duration_hours).toBeNull();
    expect(summary.warnings).toEqual([
      "sleep: the WHOOP request failed, so its values are missing.",
    ]);
  });

  it("does not call unread workouts zero", async () => {
    const { workouts } = await week(outageWorld("/v2/activity/workout"));

    expect(workouts).toEqual({
      count: null,
      scored_count: null,
      average_strain: null,
      max_strain: null,
      total_calories_kj: null,
      totals_complete: null,
      sport_breakdown: null,
    });
  });

  it("says so in aggregate mode too", async () => {
    const summary = await week(outageWorld("/v2/activity/sleep"));

    const projected = aggregateOutputSchemas.get_weekly_summary?.parse(summary);

    expect(projected).toMatchObject({
      warnings: summary.warnings,
      data_quality: { sources: { sleep: { status: "fetch_failed" } } },
    });
    expect(projected?.workouts).not.toHaveProperty("sport_breakdown");
  });

  it("fails with WHOOP's own error when nothing can be dated", async () => {
    await expect(week(outageWorld("/v2/activity/sleep", "/v2/cycle"))).rejects.toMatchObject({
      statusCode: 500,
    });
  });
});
