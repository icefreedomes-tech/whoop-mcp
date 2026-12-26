/**
 * One rule of the day in every analytical tool. get_daily_metrics lists the
 * days; sleep debt and baselines must rest on the same ones, wherever and
 * whenever the person sleeps.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WhoopClient } from "../../src/api/client.js";
import { addDays } from "../../src/tools/analytics-utils.js";
import { comparePeriods } from "../../src/tools/compare-periods.js";
import { getBaselines } from "../../src/tools/get-baselines.js";
import { getCalendar } from "../../src/tools/get-calendar.js";
import { getDailyMetrics } from "../../src/tools/get-daily-metrics.js";
import { getSleepDebt } from "../../src/tools/get-sleep-debt.js";
import { getToday } from "../../src/tools/get-today.js";
import { getTrend } from "../../src/tools/get-trend.js";
import { getWeeklySummary } from "../../src/tools/get-weekly-summary.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import {
  bandOffWorld,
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

const WORLDS: Array<[string, () => WhoopWorld]> = [
  ["regular", regularWorld],
  ["far east", farEastWorld],
  ["late shift", lateShiftWorld],
  ["second sleep on one day", secondSleepWorld],
  ["irregular", irregularWorld],
];

describe("get_sleep_debt nights", () => {
  it.each(WORLDS)("are the nights of get_daily_metrics: %s", async (_, world) => {
    for (const range of [
      { days: 7 },
      { days: 7, start: "2026-04-06" },
      { days: 3, start: "last week" },
    ]) {
      const daily = await getDailyMetrics(createFakeWhoop(world()), range);
      const debt = await getSleepDebt(createFakeWhoop(world()), range);

      const asleep = new Map<string, number>();
      for (const { date, asleep_hours } of daily.days) {
        if (asleep_hours !== null) asleep.set(date, Math.max(asleep_hours, asleep.get(date) ?? 0));
      }
      expect(debt.period).toEqual({ start: daily.period.start, end: daily.period.end });
      expect(debt.nights.map((night) => night.date).sort()).toEqual([...asleep.keys()].sort());
      for (const night of debt.nights)
        expect(night.achieved_hours).toBeCloseTo(asleep.get(night.date)!, 1);
    }
  });

  it("are as many as the days asked for, at whatever hour one wakes", async () => {
    const world = regularWorld();
    // Slept in a week ago; today WHOOP has only just written the night down.
    world.sleeps[7]!.end = "2026-04-08T09:00:00.000Z";
    vi.setSystemTime(Date.parse(world.sleeps[0]!.updated_at));

    const { nights } = await getSleepDebt(createFakeWhoop(world), { days: 7 });

    expect(nights.map((night) => night.date)).toEqual([
      "2026-04-15",
      "2026-04-14",
      "2026-04-13",
      "2026-04-12",
      "2026-04-11",
      "2026-04-10",
      "2026-04-09",
    ]);
  });
});

describe("today", () => {
  // Past midnight in Madrid, still the evening of the 15th in New York.
  const PAST_MIDNIGHT = new Date("2026-04-15T22:30:00.000Z");

  /** A walk in New York after the flight: the only record with the new offset. */
  function afterFlight(): WhoopWorld {
    const world = regularWorld();
    world.workouts.unshift({
      ...structuredClone(world.workouts[0]!),
      id: "00000000-0000-4000-8000-000000009001",
      start: "2026-04-15T20:00:00.000Z",
      end: "2026-04-15T21:00:00.000Z",
      timezone_offset: "-04:00",
    });
    return world;
  }

  it.each<[string, (client: WhoopClient) => Promise<{ end: string }>]>([
    ["get_daily_metrics", async (client) => (await getDailyMetrics(client)).period],
    ["get_calendar", async (client) => (await getCalendar(client, {})).period],
    ["get_trend", async (client) => (await getTrend(client, { metric: "hrv" })).period],
    ["get_sleep_debt", async (client) => (await getSleepDebt(client)).period],
    ["get_baselines", async (client) => (await getBaselines(client)).data_quality.requested_period],
    ["get_today", async (client) => ({ end: (await getToday(client)).date })],
  ])("is the same day after a flight: %s", async (_, periodOf) => {
    vi.setSystemTime(PAST_MIDNIGHT);

    expect((await periodOf(createFakeWhoop(afterFlight()))).end).toBe("2026-04-15");
  });

  it("dates an older period by where the person is now, too", async () => {
    vi.setSystemTime(PAST_MIDNIGHT);

    const { period } = await getCalendar(createFakeWhoop(afterFlight()), {
      start: "last 20 days",
      days: 3,
    });
    const { period: atHome } = await getCalendar(createFakeWhoop(regularWorld()), {
      start: "last 20 days",
      days: 3,
    });

    expect(addDays(period.start, 1)).toBe(atHome.start);
  });

  it("is told by cycles and sleeps while workouts cannot be read", async () => {
    vi.setSystemTime(PAST_MIDNIGHT);
    const world = { ...afterFlight(), outages: ["/v2/activity/workout"] };

    expect((await getCalendar(createFakeWhoop(world), {})).period.end).toBe("2026-04-16");
  });
});

describe("a period that has not come", () => {
  const FUTURE = "2026-05-01";

  it.each<[string, (client: WhoopClient) => Promise<unknown>]>([
    ["get_calendar", (client) => getCalendar(client, { start: FUTURE })],
    ["get_daily_metrics", (client) => getDailyMetrics(client, { start: FUTURE })],
    ["get_sleep_debt", (client) => getSleepDebt(client, { start: FUTURE })],
    ["get_weekly_summary", (client) => getWeeklySummary(client, { week_start: FUTURE })],
    [
      "compare_periods",
      (client) =>
        comparePeriods(client, {
          period_a_start: "2026-04-06",
          period_a_end: "2026-04-12",
          period_b_start: FUTURE,
          period_b_end: "2026-05-07",
        }),
    ],
  ])("is refused in the same words by %s", async (_, ask) => {
    await expect(ask(createFakeWhoop(regularWorld()))).rejects.toThrow(
      "The period starts on 2026-05-01, which has not come yet."
    );
  });
});

describe("get_daily_metrics norms", () => {
  it("count a day with two cycles once", async () => {
    const usual = await getDailyMetrics(createFakeWhoop(outageWorld()), { days: 1 });
    const twice = await getDailyMetrics(createFakeWhoop(secondSleepWorld()), { days: 1 });

    expect(twice.norms.recovery_score).toEqual(usual.norms.recovery_score);
  });

  it("flag a day by the same norm", async () => {
    const world = secondSleepWorld();
    world.recoveries[0]!.score!.hrv_rmssd_milli = 100;
    // One absurd reading after the afternoon sleep would hide every other outlier.
    world.recoveries.find((record) => record.cycle_id === -4_999)!.score!.hrv_rmssd_milli = 900;

    const { days } = await getDailyMetrics(createFakeWhoop(world), { days: 1 });

    expect(days[0]?.out_of_norm.hrv_rmssd_milli).toBe("high");
  });
});

describe("get_baselines", () => {
  it.each([
    ...WORLDS,
    ["last night not scored yet", pendingWorld],
    ["band off for six days", bandOffWorld],
  ] satisfies typeof WORLDS)("rest on the get_daily_metrics norms: %s", async (_, world) => {
    const { norms } = await getDailyMetrics(createFakeWhoop(world()), { days: 1 });
    const { metrics } = await getBaselines(createFakeWhoop(world()));

    for (const [metric, norm] of [
      ["hrv", norms.hrv_rmssd_milli],
      ["rhr", norms.resting_heart_rate],
      ["recovery_score", norms.recovery_score],
      ["sleep_hours", norms.asleep_hours],
      ["respiratory_rate", norms.respiratory_rate],
    ] as const) {
      expect(metrics[metric]?.sample_size, metric).toBe(norm!.samples);
      expect(metrics[metric]?.mean, metric).toBeCloseTo(norm!.mean, 1);
    }
  });

  it("count the 30 days before today", async () => {
    const { metrics, period } = await getBaselines(createFakeWhoop(regularWorld()));

    expect(period).toEqual({ start: "2026-03-16", end: "2026-04-14" });
    expect(metrics.recovery_score).toMatchObject({
      sample_size: 30,
      latest: 71,
      latest_date: "2026-04-15",
    });
  });

  it("date an older latest value and do not compare it with itself", async () => {
    const world = regularWorld();
    for (const record of [world.sleeps[0]!, world.recoveries[0]!]) {
      record.score_state = "PENDING_SCORE";
      delete record.score;
    }
    world.recoveries[1]!.score!.hrv_rmssd_milli = 200;

    const { metrics } = await getBaselines(createFakeWhoop(world));

    expect(metrics.hrv).toMatchObject({
      sample_size: 30,
      latest: 200,
      latest_date: "2026-04-14",
      latest_percentile: 100,
    });
  });

  it("tie recoveries to their sleeps when cycles cannot be read, and say so", async () => {
    const whole = await getBaselines(createFakeWhoop(outageWorld()));
    const partial = await getBaselines(createFakeWhoop(outageWorld("/v2/cycle")));

    expect(partial.metrics).toEqual(whole.metrics);
    expect(partial.metrics.hrv).not.toBeNull();
    expect(partial.warnings).toEqual([
      "cycle: the WHOOP request failed, so its values are missing.",
    ]);
  });
});
