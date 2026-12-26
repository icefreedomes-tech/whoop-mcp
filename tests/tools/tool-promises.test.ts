/**
 * What the descriptions and notes of the tools promise, held against what the
 * tools do. An assistant knows a tool by these words only.
 */

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataQuality } from "../../src/tools/analytics-utils.js";
import { comparePeriods } from "../../src/tools/compare-periods.js";
import { RECORDS_USED } from "../../src/tools/day-history.js";
import { getCalendar } from "../../src/tools/get-calendar.js";
import { getDailyMetrics, NORM_METRICS } from "../../src/tools/get-daily-metrics.js";
import { getToday } from "../../src/tools/get-today.js";
import { getTrend } from "../../src/tools/get-trend.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import {
  emptyWorld,
  GOLDEN_NOW,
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

interface Contract {
  name: string;
  description: string;
  inputSchema: { properties: Record<string, { description?: string }> };
}

/** A tool as clients see it; the golden test compares the file with the server. */
function toolOf(name: string): Contract {
  const tools = JSON.parse(readFileSync("tests/golden/tools/standard.json", "utf-8")) as Contract[];
  return tools.find((tool) => tool.name === name)!;
}

const notesOf = ({ data_quality }: { data_quality: DataQuality }): string =>
  data_quality.limitations.join(" ");

describe("get_daily_metrics", () => {
  const { description } = toolOf("get_daily_metrics");

  it("lists cycles, so a day can have two rows, and says that it counts rows", async () => {
    const result = await getDailyMetrics(createFakeWhoop(secondSleepWorld()), { days: 3 });

    expect(result.period).toMatchObject({ start: "2026-04-13", end: "2026-04-15", days: 4 });
    expect(result.days).toHaveLength(4);
    expect(new Set(result.days.map((day) => day.date)).size).toBe(3);
    expect(description).toContain("one row per WHOOP cycle");
    expect(description).not.toContain("one row per day");
    expect(description).toContain("period.days counts rows, not calendar days");
    expect(notesOf(result)).toContain("period.days counts the rows");
  });

  it("counts no row for days without a record", async () => {
    const { period, days } = await getDailyMetrics(createFakeWhoop(emptyWorld()), { days: 3 });

    expect([period.days, days.length]).toEqual([0, 0]);
  });

  it("names every metric that it judges against a norm, and claims no other", async () => {
    const { norms } = await getDailyMetrics(createFakeWhoop(regularWorld()), { days: 1 });

    expect(Object.keys(norms).sort()).toEqual([...NORM_METRICS].sort());
    const [, judged] = /high or low against your own previous 30 days: ([a-z0-9_, ]+)\./.exec(
      description
    )!;
    expect(judged!.split(", ")).toEqual([...NORM_METRICS]);
  });
});

describe("records_used", () => {
  /** Today's cycle, all of it without a score yet, with a workout of 40 minutes. */
  function waitingWorkout(): WhoopWorld {
    const world = pendingWorld();
    const { start } = world.cycles[0]!;
    const at = (minutes: number): string =>
      new Date(Date.parse(start) + 10 * 3_600_000 + minutes * 60_000).toISOString();
    world.workouts = [
      { ...regularWorld().workouts[0]!, start: at(0), end: at(40), score_state: "PENDING_SCORE" },
    ];
    delete world.workouts[0]!.score;
    return world;
  }

  it("counts scored records only, while steps and lengths of workouts are told before", async () => {
    const daily = await getDailyMetrics(createFakeWhoop(waitingWorkout()), { days: 1 });
    const { cycle, sleep, workout } = daily.data_quality.sources;

    expect(daily.days).toEqual([
      expect.objectContaining({
        day_strain: null,
        steps: 1893,
        asleep_hours: null,
        sleep_end: expect.any(String),
        workouts: 1,
        workout_minutes: 40,
      }),
    ]);
    for (const quality of [cycle, sleep, workout])
      expect(quality).toMatchObject({
        status: "pending",
        records_used: 0,
        exclusions: { pending: 1 },
      });
  });

  it("does the same in get_today", async () => {
    const { strain, data_quality } = await getToday(createFakeWhoop(pendingWorld()));

    expect(strain).toMatchObject({ day_strain: null, steps: 1893 });
    expect(data_quality.sources.cycle).toMatchObject({ status: "pending", records_used: 0 });
  });

  it("is explained wherever it is told", async () => {
    const client = createFakeWhoop(pendingWorld());

    for (const answer of [
      await getToday(client),
      await getCalendar(client, { days: 3 }),
      await getDailyMetrics(client, { days: 3 }),
      await getTrend(client, { metric: "steps", days: 7 }),
    ])
      expect(answer.data_quality.limitations).toContain(RECORDS_USED);
  });
});

describe("get_trend", () => {
  /** The last so many days have a recovery score. */
  function measured(days: number): WhoopWorld {
    const world = regularWorld();
    world.recoveries.slice(days).forEach((recovery) => {
      Object.assign(recovery, { score_state: "UNSCORABLE", score: null });
    });
    return world;
  }

  it.each([
    [0, false, false],
    [1, false, false],
    [2, true, false],
    [3, true, false],
    [4, true, true],
  ])("with %i measured days has statistics: %s, a trend: %s", async (days, described, told) => {
    const result = await getTrend(createFakeWhoop(measured(days)), { metric: "recovery", days: 7 });

    expect(result.values).toHaveLength(days);
    expect([result.statistics !== null, result.trend !== null]).toEqual([described, told]);
    expect(notesOf(result)).toContain("Statistics need two measured days");
  });

  it("says from how many days on it has them", () => {
    expect(toolOf("get_trend").description).toContain(
      "the values stay, and from two measured days on their statistics"
    );
  });
});

describe("the end of a period", () => {
  it("closes the day before in compare_periods when it is midnight, and says so", async () => {
    const { period_a, period_b } = await comparePeriods(createFakeWhoop(regularWorld()), {
      period_a_start: "2026-04-06",
      period_a_end: "2026-04-12",
      period_b_start: "2026-04-13T00:00:00Z",
      period_b_end: "2026-04-15T00:00:00Z",
    });

    expect(period_a.end).toBe("2026-04-12");
    expect(period_b).toEqual({ start: "2026-04-13", end: "2026-04-14", days: 2 });
    expect(toolOf("compare_periods").description).toContain(
      "an end at exactly midnight closes the day before"
    );
  });

  it.each([
    "get_recovery_collection",
    "get_sleep_collection",
    "get_workout_collection",
    "get_cycle_collection",
  ])("takes in the last day of a date, but not a given moment, in %s", (name) => {
    expect(toolOf(name).inputSchema.properties.end?.description).toContain(
      "A date or an expression takes in its whole last day; a time is used as given"
    );
  });
});
