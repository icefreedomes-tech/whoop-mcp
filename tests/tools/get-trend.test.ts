/**
 * get_trend: one metric over the last local days. The rules of a day are tested
 * in day-history.test.ts; here are the series and what is read from it, on
 * whole invented accounts whose numbers are listed in golden-worlds.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDailyMetrics, type DailyRow } from "../../src/tools/get-daily-metrics.js";
import { TREND_RULE } from "../../src/tools/day-history.js";
import { getTrend, type TrendAnalysis, type TrendMetric } from "../../src/tools/get-trend.js";
import { aggregateOutputSchemas } from "../../src/tools/output-contracts.js";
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
  regularWorld,
  steadyChangeWorld,
} from "../helpers/golden-worlds.js";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function trend(world: WhoopWorld, metric: TrendMetric, days?: number): Promise<TrendAnalysis> {
  return getTrend(createFakeWhoop(world), { metric, days });
}

/** The regular account with these recovery scores on its last days, oldest first. */
function withScores(scores: Array<number | null>): WhoopWorld {
  const world = regularWorld();
  const last = scores.length - 1;
  scores.forEach((score, day) => {
    const recovery = world.recoveries[last - day]!;
    if (score === null) recovery.score_state = "UNSCORABLE";
    if (score === null) delete recovery.score;
    else recovery.score!.recovery_score = score;
  });
  return world;
}

/** The column of get_daily_metrics behind each metric. */
const COLUMNS: Array<[TrendMetric, keyof DailyRow]> = [
  ["recovery", "recovery_score"],
  ["hrv", "hrv_rmssd_milli"],
  ["rhr", "resting_heart_rate"],
  ["spo2", "spo2_pct"],
  ["skin_temp", "skin_temp_celsius"],
  ["respiratory_rate", "respiratory_rate"],
  ["sleep_duration", "asleep_hours"],
  ["sleep_performance", "sleep_performance_pct"],
  ["strain", "day_strain"],
  ["steps", "steps"],
];

describe("get_trend series", () => {
  it("covers the last 30 local days unless asked otherwise", async () => {
    const { period, dates, values } = await trend(regularWorld(), "recovery");

    expect(period).toEqual({ start: "2026-03-17", end: "2026-04-15", days: 30 });
    expect(values).toHaveLength(30);
    expect([dates[0], dates.at(-1)]).toEqual(["2026-03-17", "2026-04-15"]);
  });

  it("has one value a day for exactly the days asked for, oldest first", async () => {
    const { period, dates, values } = await trend(regularWorld(), "recovery", 7);

    expect(period).toEqual({ start: "2026-04-09", end: "2026-04-15", days: 7 });
    expect(dates).toEqual([
      "2026-04-09",
      "2026-04-10",
      "2026-04-11",
      "2026-04-12",
      "2026-04-13",
      "2026-04-14",
      "2026-04-15",
    ]);
    expect(values).toEqual([29, 90, 55, 82, 38, 64, 71]);
  });

  it.each(COLUMNS)("of %s is the %s column of get_daily_metrics", async (metric, column) => {
    for (const world of [irregularWorld(), farEastWorld(), lateShiftWorld()]) {
      const daily = await getDailyMetrics(createFakeWhoop(world), { days: 14 });
      const { dates, values } = await trend(world, metric, 14);

      const settled = daily.days
        .filter((row) => row[column] !== null)
        // Strain and steps of the open cycle still grow.
        .filter((row) => row.cycle_complete || !["day_strain", "steps"].includes(column))
        .reverse();
      expect(dates).toEqual(settled.map((row) => row.date));
      expect(values).toEqual(settled.map((row) => row[column]));
    }
  });

  it("holds every night of 90 days, however many naps lie between", async () => {
    const { values, data_quality } = await trend(dailyNapsWorld(), "sleep_duration", 90);

    expect(values).toHaveLength(90);
    expect(data_quality.sources.sleep?.truncated).toBe(false);
  });

  it("reads only the collections the metric needs", async () => {
    const client = createFakeWhoop(regularWorld());
    const get = vi.spyOn(client, "get");

    await getTrend(client, { metric: "steps", days: 7 });
    expect(get.mock.calls.some(([path]) => path.startsWith("/v2/recovery"))).toBe(false);
  });
});

describe("get_trend statistics", () => {
  it("describe the values of the period", async () => {
    const { status, statistics, measured_days } = await trend(
      withScores([50, 60, 70, 80, 90, 60, 80]),
      "recovery",
      7
    );

    expect(status).toBe("available");
    expect(measured_days).toBe(7);
    expect(statistics).toEqual({
      mean: 70,
      median: 70,
      std_dev: expect.closeTo(13.0931, 4),
      min: 50,
      max: 90,
    });
  });

  it("name the day of a value far from the others", async () => {
    const { anomalies } = await trend(
      withScores([70, 71, 69, 70, 72, 70, 20, 70, 71, 69]),
      "recovery",
      10
    );

    expect(anomalies).toEqual([
      { date: "2026-04-12", value: 20, deviation_from_mean: expect.closeTo(2.998, 2) },
    ]);
  });
});

describe("get_trend direction", () => {
  it.each<[TrendMetric, string]>([
    ["recovery", "improving"],
    ["hrv", "improving"],
    ["spo2", "improving"],
    ["sleep_performance", "improving"],
    ["steps", "improving"],
    // Fewer beats at rest are better, more breaths are worse.
    ["rhr", "improving"],
    ["respiratory_rate", "declining"],
    // No better direction.
    ["skin_temp", "rising"],
    ["strain", "falling"],
  ])("of %s while it moves steadily is %s", async (metric, direction) => {
    expect((await trend(steadyChangeWorld(), metric)).trend).toMatchObject({
      direction,
      confidence: "high",
    });
  });

  it("of growing sleep is improving, less surely as time awake varies", async () => {
    expect((await trend(steadyChangeWorld(), "sleep_duration")).trend).toMatchObject({
      direction: "improving",
      confidence: "medium",
    });
  });

  it.each([
    ["improving", [50, 55, 60, 65, 70, 75, 80], 5, "high"],
    ["declining", [80, 75, 70, 65, 60, 55, 50], -5, "high"],
    ["stable", [70, 70, 70, 70, 70, 70, 70], 0, "low"],
    ["stable", [60, 70, 60, 70, 60, 70, 60], 0, "low"],
  ])("reads forward in time: %s", async (direction, scores, slope, confidence) => {
    const result = await trend(withScores(scores), "recovery", 7);

    expect(result.trend).toEqual({ direction, slope: expect.closeTo(slope), confidence });
  });

  it("is a change per day, with missing days counted", async () => {
    const result = await trend(withScores([50, 52, null, null, null, 60, 62]), "recovery", 7);

    expect(result.values).toEqual([50, 52, 60, 62]);
    expect(result.trend?.slope).toBeCloseTo(2);
  });
});

describe("get_trend confidence", () => {
  // Whole numbers that fit a line to exactly 0.4 and 0.7; computed, a little more comes out.
  it.each<[number[], Partial<NonNullable<TrendAnalysis["trend"]>>]>([
    [[50, 45, 48, 45], { confidence: "low", direction: "stable" }],
    [[50, 48, 50, 52, 55], { confidence: "medium" }],
  ])("does not rise at the limit itself: %j", async (scores, expected) => {
    const { trend: found } = await trend(withScores(scores), "recovery", scores.length);

    expect(found).toMatchObject(expected);
  });
});

describe("get_trend without enough data", () => {
  it.each([
    ["a new account", emptyWorld(), []],
    ["a single value", withScores([null, null, null, null, null, null, 71]), [71]],
    // The band came off on the 9th, the first of the seven days.
    ["days without the band", bandOffWorld(), [71]],
  ])("answers that there is no trend: %s", async (_, world, values) => {
    expect(await trend(world, "recovery", 7)).toMatchObject({
      status: "insufficient_data",
      values,
      statistics: null,
      trend: null,
      anomalies: [],
    });
  });

  it.each([
    ["two", [null, null, null, null, null, 60, 80], 70],
    ["three", [null, null, null, null, 60, 80, 70], 70],
  ])("describes %s values without calling them a trend", async (_, scores, mean) => {
    const result = await trend(withScores(scores), "recovery", 7);

    expect(result).toMatchObject({
      status: "insufficient_data",
      measured_days: result.values.length,
      statistics: { mean, min: 60, max: 80 },
      trend: null,
      anomalies: [],
    });
    expect(result.dates.at(-1)).toBe("2026-04-15");
  });

  it("speaks of a trend from four values on, by its own rule and saying so", async () => {
    const result = await trend(withScores([null, null, null, 50, 60, 70, 80]), "recovery", 7);

    expect(result).toMatchObject({ status: "available", trend: { direction: "improving" } });
    expect(result.data_quality.limitations).toContain(TREND_RULE);
    expect(TREND_RULE).toContain("this server's rule, not a WHOOP standard");
  });

  it("dates days by their cycles when sleeps cannot be read, and says so", async () => {
    const result = await trend(outageWorld("/v2/activity/sleep"), "recovery", 7);

    expect(result.values).toHaveLength(7);
    expect(result.warnings).toEqual([
      "sleep: the WHOOP request failed, so its values are missing.",
    ]);
    expect(aggregateOutputSchemas.get_trend?.parse(result)).toMatchObject({
      status: "available",
      warnings: result.warnings,
      data_quality: { sources: { sleep: { status: "fetch_failed" } } },
    });
  });

  it.each<[TrendMetric, string]>([
    ["recovery", "/v2/recovery"],
    ["sleep_duration", "/v2/activity/sleep"],
    ["strain", "/v2/cycle"],
  ])("fails with WHOOP's own error when %s itself cannot be read", async (metric, path) => {
    await expect(trend(outageWorld(path), metric)).rejects.toMatchObject({ statusCode: 500 });
  });

  it("gives aggregate mode no single day", async () => {
    const projected = aggregateOutputSchemas.get_trend?.parse(
      await trend(regularWorld(), "recovery")
    );

    for (const key of ["values", "dates", "anomalies"]) expect(projected).not.toHaveProperty(key);
    expect(projected).toHaveProperty("statistics.mean");
    expect(projected).toHaveProperty("measured_days", 30);
  });
});
