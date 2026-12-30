/**
 * One rule of the day in every analytical tool. get_daily_metrics lists the
 * days; sleep debt and baselines must rest on the same ones, wherever and
 * whenever the person sleeps.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WhoopClient } from "../../src/api/client.js";
import type { Workout } from "../../src/api/types.js";
import { addDays } from "../../src/tools/analytics-utils.js";
import { comparePeriods } from "../../src/tools/compare-periods.js";
import { getBaselines } from "../../src/tools/get-baselines.js";
import { getCalendar } from "../../src/tools/get-calendar.js";
import { getDailyMetrics } from "../../src/tools/get-daily-metrics.js";
import { getSleepDebt } from "../../src/tools/get-sleep-debt.js";
import { getToday } from "../../src/tools/get-today.js";
import { getTrend } from "../../src/tools/get-trend.js";
import { getWeeklySummary } from "../../src/tools/get-weekly-summary.js";
import { mean } from "../../src/tools/stats-utils.js";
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

it("diagnoses a missing SCORED payload consistently across snapshot and history", async () => {
  const world = regularWorld();
  const now = GOLDEN_NOW.getTime();
  Object.assign(world.workouts[0]!, {
    start: new Date(now - 3600000).toISOString(),
    end: GOLDEN_NOW.toISOString(),
    updated_at: GOLDEN_NOW.toISOString(),
  });
  for (const records of [world.cycles, world.sleeps, world.recoveries, world.workouts])
    Object.assign(records[0]!, { score_state: "SCORED", score: null });
  const client = createFakeWhoop(world);
  const today = await getToday(client);
  const daily = await getDailyMetrics(client, { days: 1 });
  expect(today.strain?.steps).toBe(1893);
  expect(daily.days[0]).toMatchObject({ steps: 1893, workouts: 1, workout_minutes: 60 });
  expect(daily.warnings).toHaveLength(4);
  expect(daily.warnings).toContain(
    "cycle: 1 record was marked SCORED without a score. Only the score is unavailable."
  );
  for (const name of ["cycle", "sleep", "recovery", "workout"]) {
    for (const result of [today, daily]) {
      expect(result.data_quality.sources[name], name).toMatchObject({
        status: "invalid",
        records_used: 0,
        exclusions: { invalid_score: 1 },
      });
    }
    expect(daily.warnings?.some((message) => message.startsWith(name + ":"))).toBe(true);
  }
  const mixed = await getDailyMetrics(client, { days: 3 });
  expect(mixed.data_quality.sources.recovery).toMatchObject({
    status: "available",
    records_used: 2,
    exclusions: { invalid_score: 1 },
  });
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

describe("the date of a cycle while its sleep cannot be read", () => {
  /** One sleep of a late shift is read, though broken; the others are whole. */
  function oneBrokenSleep(): WhoopWorld {
    const world = lateShiftWorld();
    world.sleeps[4]!.end = world.sleeps[4]!.start;
    return world;
  }

  /** Late shifts whose recovery WHOOP wrote only when the band was synced two days later. */
  function syncedLate(): WhoopWorld {
    const world = { ...lateShiftWorld(), outages: ["/v2/activity/sleep"] };
    world.recoveries[4]!.created_at = "2026-04-12T18:00:00.000Z";
    return world;
  }

  it("reports a missing recovery source needed to date a disputed night", async () => {
    const world = lateShiftWorld();
    world.sleeps.push({ ...world.sleeps[4]!, nap: true });
    world.outages = ["/v2/recovery"];
    const trend = await getTrend(createFakeWhoop(world), { metric: "steps", days: 10 });
    expect(trend.warnings?.join(" ")).toContain("recovery");
    expect(trend.data_quality.sources.recovery?.status).toBe("fetch_failed");
  });

  it("is the day of its start until noon, and the next one from then on", async () => {
    for (const [start, date] of [
      ["2026-04-15T09:59:59.999Z", "2026-04-15"], // 11:59 local
      ["2026-04-15T10:00:00.000Z", "2026-04-16"], // 12:00 local
    ] as const) {
      vi.setSystemTime("2026-04-16T06:00:00.000Z");
      const world = regularWorld();
      Object.assign(world, { sleeps: [], recoveries: [], cycles: world.cycles.slice(0, 1) });
      Object.assign(world.cycles[0]!, { start, end: null });
      const { days } = await getDailyMetrics(createFakeWhoop(world), { days: 2 });
      expect(days).toMatchObject([{ date, date_estimated: true }]);
    }
  });

  it.each<[string, () => WhoopWorld]>([
    ["regular nights", () => outageWorld("/v2/activity/sleep")],
    ["late shift", () => ({ ...lateShiftWorld(), outages: ["/v2/activity/sleep"] })],
    ["late shift, one sleep broken", oneBrokenSleep],
    [
      "late shift, only a broken nap retained",
      () => {
        const world = lateShiftWorld();
        Object.assign(world.sleeps[4]!, { id: "nap-only", nap: true, score_state: "INVALID" });
        return world;
      },
    ],
    [
      "late shift, conflicting nap flags",
      () => {
        const world = lateShiftWorld();
        world.sleeps.push({ ...world.sleeps[4]!, nap: true });
        return world;
      },
    ],
    ["late shift, a recovery written late", syncedLate],
  ])("is the same in every tool: %s", async (_, world) => {
    const range = { start: "2026-04-06", days: 7 };
    const calendar = await getCalendar(createFakeWhoop(world()), range);
    const daily = await getDailyMetrics(createFakeWhoop(world()), range);
    const week = await getWeeklySummary(createFakeWhoop(world()), { week_start: "2026-04-06" });
    const { strain } = await comparePeriods(createFakeWhoop(world()), {
      period_a_start: "2026-04-06",
      period_a_end: "2026-04-12",
      period_b_start: "2026-04-13",
      period_b_end: "2026-04-14",
    });

    const strains = calendar.days.flatMap((day) => day.day_strain ?? []);
    expect(strains.length).toBeGreaterThan(5);
    for (const shown of calendar.days) {
      const cycles = daily.days.filter((day) => day.date === shown.date);
      if (shown.steps === null) expect(cycles, shown.date).toEqual([]);
      else
        expect(cycles, shown.date).toContainEqual(
          expect.objectContaining({ steps: shown.steps, day_strain: shown.day_strain })
        );
    }
    expect(week.strain.average_daily_strain).toBeCloseTo(mean(strains), 9);
    expect(strain.period_a_avg).toBeCloseTo(mean(strains), 9);

    for (const [metric, field] of [
      ["steps", "steps"],
      ["strain", "day_strain"],
    ] as const) {
      const trend = await getTrend(createFakeWhoop(world()), { metric, days: 10 });
      const onDate = new Map(trend.dates.map((date, index) => [date, trend.values[index]]));
      for (const day of calendar.days)
        expect(onDate.get(day.date) ?? null, `${metric} ${day.date}`).toBe(day[field]);
    }
  });
});

describe("a day of two cycles whose night still waits for its score", () => {
  /** Seven hours of the 14th without a score yet, and four of the afternoon with one. */
  function waitingNight(): WhoopWorld {
    const world = secondSleepWorld();
    const night = world.sleeps.find((sleep) => sleep.cycle_id === -5001)!;
    Object.assign(night, { score_state: "PENDING_SCORE", score: null });
    return world;
  }
  const client = (): WhoopClient => createFakeWhoop(waitingNight());

  it("has no sleep yet in get_calendar, and the strain and steps of the night's cycle", async () => {
    const { days } = await getCalendar(client(), { days: 3 });

    expect(days.find((day) => day.date === "2026-04-14")).toMatchObject({
      sleep_hours: null,
      day_strain: 8.0731,
      steps: 7288,
    });
  });

  it("is a gap in get_trend and get_sleep_debt", async () => {
    const { dates } = await getTrend(client(), { metric: "sleep_duration", days: 7 });
    const { nights } = await getSleepDebt(client(), { days: 7 });

    expect(dates).toHaveLength(6);
    expect(dates).not.toContain("2026-04-14");
    expect(nights.map((night) => night.date)).toEqual([...dates].reverse());
  });

  it("counts in no average of sleep", async () => {
    const week = await getWeeklySummary(client(), { week_start: "2026-04-13" });
    const { sleep, strain } = await comparePeriods(client(), {
      period_a_start: "2026-04-14",
      period_a_end: "2026-04-14",
      period_b_start: "2026-04-15",
      period_b_end: "2026-04-15",
    });

    expect(week.measured_days).toMatchObject({ sleep_duration: 2, strain: 2 });
    expect(sleep).toMatchObject({ period_a_avg_hours: null, period_a_measured_days: 0 });
    expect(strain.period_a_avg).toBe(8.0731);
  });

  it("counts in no norm of sleep", async () => {
    const { metrics } = await getBaselines(client(), { baseline_days: 18 });
    const { norms } = await getDailyMetrics(client(), { days: 3 });

    expect(metrics.sleep_hours?.sample_size).toBe(17);
    expect(norms.asleep_hours?.samples).toBe(18);
  });

  it("shows both cycles as they are in get_daily_metrics", async () => {
    const { days } = await getDailyMetrics(client(), { days: 3 });

    expect(
      days.filter((day) => day.date === "2026-04-14").map((day) => [day.cycle_id, day.asleep_hours])
    ).toEqual([
      [-4999, 3.77],
      [-5001, null],
    ]);
  });
});

describe("the order in which WHOOP lists its records", () => {
  /** The night so many days ago a second time: same hours, half an hour less asleep. */
  function twinNight(ago: number, cycle_id: number): WhoopWorld {
    const world = regularWorld();
    const sleep = structuredClone(world.sleeps[ago]!);
    const recovery = structuredClone(world.recoveries[ago]!);
    const id = "ffffffff-0000-4000-8000-000000000001";
    Object.assign(sleep, { id, cycle_id });
    sleep.score!.stage_summary.total_light_sleep_time_milli -= 30 * 60_000;
    Object.assign(recovery, { sleep_id: id, cycle_id });
    recovery.score!.recovery_score = 11;
    world.sleeps.push(sleep);
    if (cycle_id !== world.cycles[ago]!.id) world.recoveries.push(recovery);
    return world;
  }

  const turned = (world: WhoopWorld): WhoopWorld => ({
    ...world,
    cycles: [...world.cycles].reverse(),
    sleeps: [...world.sleeps].reverse(),
    recoveries: [...world.recoveries].reverse(),
  });

  const answers = async (world: WhoopWorld): Promise<Record<string, unknown>> => {
    const client = createFakeWhoop(world);
    return {
      get_today: await getToday(client),
      get_calendar: await getCalendar(client, { days: 7 }),
      get_daily_metrics: await getDailyMetrics(client, { days: 7 }),
      get_trend: await getTrend(client, { metric: "sleep_duration", days: 7 }),
      get_sleep_debt: await getSleepDebt(client, { days: 7 }),
      get_baselines: await getBaselines(client, { baseline_days: 14 }),
      get_weekly_summary: await getWeeklySummary(client, { week_start: "2026-04-13" }),
      compare_periods: await comparePeriods(client, {
        period_a_start: "2026-04-14",
        period_a_end: "2026-04-14",
        period_b_start: "2026-04-15",
        period_b_end: "2026-04-15",
      }),
    };
  };

  const cyclesUnread = (world: WhoopWorld): WhoopWorld => ({ ...world, outages: ["/v2/cycle"] });

  /** Two cycles that began together, and no sleep to tell them apart. */
  function twinCycles(): WhoopWorld {
    const world = regularWorld();
    const twin = structuredClone(world.cycles[1]!);
    Object.assign(twin, { id: -4_999, step_count: 2750 });
    world.cycles.push(twin);
    world.sleeps.splice(1, 1);
    return world;
  }

  it.each<[string, () => WhoopWorld]>([
    ["two sleeps of one cycle, last night", () => twinNight(0, regularWorld().cycles[0]!.id)],
    ["two sleeps of one cycle, the night before", () => twinNight(1, -5_001)],
    [
      "sleeps of two cycles that cannot be read, last night",
      () => cyclesUnread(twinNight(0, -4_999)),
    ],
    [
      "sleeps of two cycles that cannot be read, the night before",
      () => cyclesUnread(twinNight(1, -4_999)),
    ],
    ["two cycles without a sleep", twinCycles],
  ])("changes no answer: %s", async (_, world) => {
    const [listed, reversed] = [await answers(world()), await answers(turned(world()))];

    for (const [tool, answer] of Object.entries(listed))
      expect(reversed[tool], tool).toEqual(answer);
  });

  it("leaves get_today and get_calendar with the same night of two alike", async () => {
    const client = createFakeWhoop(cyclesUnread(twinNight(0, -6_000)));

    const { recovery } = await getToday(client);
    const { days } = await getCalendar(client, { days: 1 });

    expect(recovery?.score).toBe(71);
    expect(days.map((day) => day.recovery_score)).toEqual([71]);
  });
});

describe("a day that is only an estimate", () => {
  it.each([
    ["get_calendar", getCalendar],
    ["get_daily_metrics", getDailyMetrics],
  ])("says so in the row that rests on it: %s", async (_, tool) => {
    const world = regularWorld();
    // Asleep from 00:15, so all of that night was on the 14th; the one before began at 23:30.
    for (const sleep of [world.sleeps[1]!, world.sleeps[2]!]) sleep.end = sleep.start;

    const { days } = await tool(createFakeWhoop(world), { days: 3 });

    expect(days.map((day) => [day.date, day.recovery_score, day.date_estimated])).toEqual([
      ["2026-04-15", 71, undefined],
      ["2026-04-14", 64, undefined],
      ["2026-04-13", 38, true],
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

  it("uses a disputed workout's place regardless of how its update time is written", async () => {
    vi.setSystemTime(PAST_MIDNIGHT);
    const world = afterFlight();
    const walk = world.workouts[0]!;
    const twin = structuredClone(walk);
    twin.score!.strain = 18;
    twin.updated_at = walk.updated_at.replace("Z", "+00:00");
    world.workouts.push(twin);
    expect((await getToday(createFakeWhoop(world))).date).toBe("2026-04-15");
    expect((await getCalendar(createFakeWhoop(world), {})).period.end).toBe("2026-04-15");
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

  it.each([
    "outage",
    "invalid",
    "loop",
    "unlocated",
    "no offset",
    "no id",
    "bad interval",
  ] as const)("reports a clock source %s even without workout metrics", async (failure) => {
    vi.setSystemTime(PAST_MIDNIGHT);
    const origin = createFakeWhoop(afterFlight());
    const client: WhoopClient = {
      async get<T>(path: string): Promise<T> {
        if (!path.includes("/workout")) return origin.get<T>(path);
        if (failure === "bad interval" || failure === "no id") {
          const [walk] = afterFlight().workouts;
          const broken = failure === "no id" ? { id: null } : { end: walk!.start };
          return { records: [{ ...walk, ...broken }] } as T;
        }
        if (failure === "no offset") {
          const [walk, older] = afterFlight().workouts;
          return { records: [{ ...walk, timezone_offset: undefined }, older] } as T;
        }
        if (failure === "unlocated") return { records: [{ unusable: true }] } as T;
        if (failure === "outage") throw new Error("offline");
        return { records: failure === "invalid" ? "bad" : [], next_token: "again" } as T;
      },
    };
    for (const result of await Promise.all([
      getCalendar(client, {}),
      getTrend(client, { metric: "steps" }),
      getBaselines(client),
      getSleepDebt(client),
    ])) {
      expect(result.warnings?.join(" ")).toContain("workout");
      expect(result.data_quality.sources.workout).toMatchObject(
        failure === "loop"
          ? { truncated: true }
          : { status: failure === "outage" ? "fetch_failed" : "invalid" }
      );
    }
  });

  it("keeps the clock limitation when only the second period needs the newest offset", async () => {
    vi.setSystemTime("2026-04-15T09:00:00Z");
    const world = { ...afterFlight(), outages: ["/v2/activity/workout"] };
    const result = await comparePeriods(createFakeWhoop(world), {
      period_a_start: "2026-04-04",
      period_a_end: "2026-04-08",
      period_b_start: "2026-04-15",
      period_b_end: "2026-04-15",
    });
    expect(result.warnings?.join(" ")).toContain("period_b_workout");
    expect(result.data_quality.limitations.join(" ")).toContain("time zone");
  });

  it("keeps the clock limitation with the custom daily metrics notes", async () => {
    vi.setSystemTime(PAST_MIDNIGHT);
    const origin = createFakeWhoop(afterFlight());
    const client: WhoopClient = {
      async get<T>(path: string): Promise<T> {
        if (path.includes("/workout?limit=")) throw new Error("offline");
        return origin.get<T>(path);
      },
    };
    const result = await getDailyMetrics(client, { start: "last 20 days", days: 3 });
    expect(result.warnings?.join(" ")).toContain("date_workout");
    expect(result.data_quality.limitations.join(" ")).toContain("time zone");
  });

  it("is told by cycles and sleeps while workouts cannot be read", async () => {
    vi.setSystemTime(PAST_MIDNIGHT);
    const world = { ...afterFlight(), outages: ["/v2/activity/workout"] };

    expect((await getCalendar(createFakeWhoop(world), {})).period.end).toBe("2026-04-16");
  });
});

describe("today after days without synchronisation", () => {
  type State = "closed" | "open" | "unread";

  /** Records end with the night that ended on this day; its cycle is in this state. */
  function silentSince(day: string, state: State, whole: WhoopWorld): WhoopWorld {
    const until = Date.parse(`${addDays(day, 1)}T00:00:00.000Z`);
    const sleeps = whole.sleeps.filter((sleep) => Date.parse(sleep.end) < until);
    const nights = new Set(sleeps.map((sleep) => sleep.cycle_id));
    const cycles = whole.cycles.filter((cycle) => nights.has(cycle.id));
    const [last] = cycles;
    last!.end = state === "open" ? null : `${day}T21:00:00.000Z`;
    return {
      ...whole,
      cycles,
      sleeps,
      recoveries: whole.recoveries.filter((recovery) => nights.has(recovery.cycle_id)),
      workouts: whole.workouts.filter((workout) => Date.parse(workout.end) < until),
      outages: state === "unread" ? ["/v2/cycle"] : [],
    };
  }

  function movedTo(timezone_offset: string, world: WhoopWorld): WhoopWorld {
    for (const record of [...world.cycles, ...world.sleeps, ...world.workouts])
      record.timezone_offset = timezone_offset;
    return world;
  }

  /** The day that each tool takes for today, asked by itself and when today is named. */
  async function todays(world: WhoopWorld, named: string): Promise<Record<string, string>> {
    const client = createFakeWhoop(world);
    const start = named;
    const period = { period_a_start: "2026-03-10", period_a_end: "2026-03-11" };
    return {
      get_today: (await getToday(client)).date,
      get_calendar: (await getCalendar(client, { days: 1 })).period.end,
      get_daily_metrics: (await getDailyMetrics(client, { days: 1 })).period.end,
      get_trend: (await getTrend(client, { metric: "recovery", days: 7 })).period.end,
      get_sleep_debt: (await getSleepDebt(client, { days: 3 })).period.end,
      get_baselines: (await getBaselines(client, { baseline_days: 14 })).data_quality
        .requested_period.end,
      "get_calendar from today": (await getCalendar(client, { days: 1, start })).period.end,
      "get_daily_metrics from today": (await getDailyMetrics(client, { days: 1, start })).period
        .end,
      "get_sleep_debt from today": (await getSleepDebt(client, { days: 3, start })).period.end,
      "get_weekly_summary from today": (await getWeeklySummary(client, { week_start: start }))
        .week_start,
      "compare_periods with today": (
        await comparePeriods(client, { ...period, period_b_start: start, period_b_end: start })
      ).period_b.end,
    };
  }

  const STATES: State[] = ["closed", "open", "unread"];
  const PLACES: Array<[string, string, string, () => WhoopWorld]> = [
    // name, day of the last night, time in UTC that is another day there, records
    ["far east", "2026-04-14", "T20:00:00.000Z", farEastWorld],
    ["Madrid, all in summer time", "2026-04-06", "T22:30:00.000Z", regularWorld],
    ["Madrid, clocks changed since", "2026-03-27", "T23:30:00.000Z", regularWorld],
    ["New York", "2026-04-06", "T03:30:00.000Z", () => movedTo("-05:00", regularWorld())],
  ];

  it.each(
    PLACES.flatMap(([name, lastDay, time, world]) =>
      STATES.flatMap((state) =>
        [1, 2, 3, 6, 9, 35].map((gap) => ({ name, lastDay, time, world, state, gap }))
      )
    )
  )(
    "is one day in every tool: $name, last cycle $state, $gap days later",
    async ({ name, lastDay, time, world, state, gap }) => {
      const utcDay = addDays(lastDay, gap);
      vi.setSystemTime(new Date(`${utcDay}${time}`));
      const today = addDays(utcDay, name === "New York" ? -1 : 1);

      const told = await todays(silentSince(lastDay, state, world()), today);

      expect(told).toEqual(Object.fromEntries(Object.keys(told).map((tool) => [tool, today])));
    }
  );

  it.each(STATES)("keeps the last known clock until WHOOP tells a new one: %s", async (state) => {
    // 00:30 in Madrid by summer time, which no record knows of yet: 23:30 by the last one.
    vi.setSystemTime(new Date("2026-04-02T22:30:00.000Z"));
    const world = silentSince("2026-03-27", state, regularWorld());

    const told = await todays(world, "2026-04-02");

    expect(told).toEqual(Object.fromEntries(Object.keys(told).map((tool) => [tool, "2026-04-02"])));
    await expect(getCalendar(createFakeWhoop(world), { start: "2026-04-03" })).rejects.toThrow(
      "which has not come yet"
    );
  });

  it("follows a nap after a flight, not the cycle that was opened before it", async () => {
    // 21 April in Madrid, where the cycle began; still the 20th in New York, where the nap was.
    vi.setSystemTime(new Date("2026-04-20T23:00:00.000Z"));
    const world = silentSince("2026-04-15", "open", regularWorld());
    world.sleeps.unshift({
      ...structuredClone(world.sleeps[0]!),
      id: "00000000-0000-4000-8000-000000009002",
      nap: true,
      start: "2026-04-15T20:00:00.000Z",
      end: "2026-04-15T21:00:00.000Z",
      timezone_offset: "-04:00",
    });

    const told = await todays(world, "2026-04-20");

    expect(told).toEqual(Object.fromEntries(Object.keys(told).map((tool) => [tool, "2026-04-20"])));
  });

  it("follows a workout after a flight when a day is named that has come only in some places", async () => {
    // 16 April in Sydney after the flight, the 15th in Madrid and in UTC.
    vi.setSystemTime(new Date("2026-04-15T20:00:00.000Z"));
    const world = regularWorld();
    world.workouts.unshift({
      ...structuredClone(world.workouts[0]!),
      id: "00000000-0000-4000-8000-000000009003",
      start: "2026-04-15T17:00:00.000Z",
      end: "2026-04-15T18:00:00.000Z",
      timezone_offset: "+10:00",
    });

    const told = await todays(world, "2026-04-16");

    expect(told).toEqual(Object.fromEntries(Object.keys(told).map((tool) => [tool, "2026-04-16"])));
  });

  describe("when a measurement of the newest record is broken", () => {
    // 23:30 in London, where every older record was made; already the 16th in Madrid.
    const NOW = new Date("2026-04-15T23:30:00.000Z");
    const MADRID = "+02:00";

    /** An account in London whose newest record was made in Madrid, and that record. */
    function arrivedInMadrid(kind: "cycle" | "sleep" | "workout"): [WhoopWorld, Arrival] {
      const world = movedTo("+00:00", regularWorld());
      const at = { timezone_offset: MADRID, start: "2026-04-15T20:00:00.000Z" };
      const end = "2026-04-15T21:00:00.000Z";
      if (kind === "cycle") {
        world.cycles[0]!.end = at.start;
        const cycle = { ...structuredClone(world.cycles[0]!), ...at, id: 6_000, end: null };
        world.cycles.unshift(cycle);
        return [world, cycle as unknown as Arrival];
      }
      const id = "00000000-0000-4000-8000-000000009004";
      if (kind === "sleep") {
        const nap = { ...structuredClone(world.sleeps[0]!), ...at, end, id, nap: true };
        world.sleeps.unshift(nap);
        return [world, nap as unknown as Arrival];
      }
      const workout = { ...structuredClone(world.workouts[0]!), ...at, end, id };
      world.workouts.unshift(workout);
      return [world, workout as unknown as Arrival];
    }

    type Arrival = Record<string, unknown> & { score: Record<string, unknown> };
    const BREAKS: Array<[string, "cycle" | "sleep" | "workout", (record: Arrival) => void]> = [
      ["nothing", "cycle", () => undefined],
      ["the strain of a cycle", "cycle", ({ score }) => (score["strain"] = 22)],
      ["the steps of a cycle", "cycle", (record) => (record["step_count"] = -1)],
      ["the rate of a sleep", "sleep", ({ score }) => (score["respiratory_rate"] = -1)],
      ["the state of a sleep", "sleep", (record) => (record["score_state"] = "LOST")],
      ["the strain of a workout", "workout", ({ score }) => (score["strain"] = 22)],
      ["the sport of a workout", "workout", (record) => (record["sport_name"] = null)],
    ];

    it.each(BREAKS)("still follows its offset: %s", async (_, kind, damage) => {
      vi.setSystemTime(NOW);
      const [world, record] = arrivedInMadrid(kind);
      damage(record);

      const told = await todays(world, "2026-04-16");

      expect(told).toEqual(
        Object.fromEntries(Object.keys(told).map((tool) => [tool, "2026-04-16"]))
      );
    });

    /** The account whose newest record is a workout with a broken strain, with one source down. */
    function brokenWalkWithout(endpoint: string): WhoopWorld {
      const [world, record] = arrivedInMadrid("workout");
      record.score["strain"] = 22;
      return { ...world, outages: [endpoint] };
    }

    it("still follows its offset while cycles cannot be read", async () => {
      vi.setSystemTime(NOW);

      const told = await todays(brokenWalkWithout("/v2/cycle"), "2026-04-16");

      expect(told).toEqual(
        Object.fromEntries(Object.keys(told).map((tool) => [tool, "2026-04-16"]))
      );
    });

    // Without sleeps get_sleep_debt has nothing to tell, so it reports the error of WHOOP.
    it("still follows its offset while sleeps cannot be read", async () => {
      vi.setSystemTime(NOW);
      const client = createFakeWhoop(brokenWalkWithout("/v2/activity/sleep"));

      expect((await getToday(client)).date).toBe("2026-04-16");
      expect((await getCalendar(client, { days: 1 })).period.end).toBe("2026-04-16");
      expect((await getDailyMetrics(client, { days: 1 })).period.end).toBe("2026-04-16");
      expect((await getTrend(client, { metric: "strain", days: 7 })).period.end).toBe("2026-04-16");
      await expect(getSleepDebt(client)).rejects.toThrow("500");
    });

    it("takes no figure from it and counts it as invalid", async () => {
      vi.setSystemTime(NOW);
      const [world, record] = arrivedInMadrid("cycle");
      record.score["strain"] = 22;

      const { days, data_quality } = await getCalendar(createFakeWhoop(world), { days: 3 });

      const strains = days.map((day) => day.day_strain);
      expect(strains).not.toContain(22);
      expect(strains).toContain(8.0731);
      expect(data_quality.sources.cycle?.exclusions).toMatchObject({ invalid: 1 });
    });

    it.each<[string, (record: Arrival) => void]>([
      ["its offset is broken too", (record) => (record["timezone_offset"] = "Madrid")],
      [
        "it says it was written tomorrow",
        (record) => (record["updated_at"] = "2026-04-17T00:00:00.000Z"),
      ],
      ["it ends before it starts", (record) => (record["end"] = "2026-04-15T19:00:00.000Z")],
      ["it has not ended yet", (record) => (record["end"] = "2026-04-16T03:00:00.000Z")],
    ])("does not follow it when %s", async (_, damage) => {
      vi.setSystemTime(NOW);
      const [world, record] = arrivedInMadrid("workout");
      record.score["strain"] = 22;
      damage(record);

      const told = await todays(world, "2026-04-15");

      expect(told).toEqual(
        Object.fromEntries(Object.keys(told).map((tool) => [tool, "2026-04-15"]))
      );
    });
  });

  it.each([
    ["forward", "2026-03-29", "+01:00", "+02:00"],
    ["back", "2026-04-08", "+02:00", "+01:00"],
  ])("loses and doubles no day when the clocks go %s", async (_, changed, before, after) => {
    const world = regularWorld();
    for (const sleep of world.sleeps)
      sleep.timezone_offset = sleep.end.slice(0, 10) < changed ? before : after;
    for (const cycle of world.cycles)
      cycle.timezone_offset = cycle.start.slice(0, 10) < changed ? before : after;
    const range = { start: addDays(changed, -3), days: 7 };

    const { days } = await getCalendar(createFakeWhoop(world), range);
    const daily = await getDailyMetrics(createFakeWhoop(world), range);

    const dates = Array.from({ length: 7 }, (_, day) => addDays(range.start, day));
    expect(days.map((day) => day.date)).toEqual(dates);
    expect(days.every((day) => day.sleep_hours !== null && day.steps !== null)).toBe(true);
    expect(daily.days.map((day) => day.date).sort()).toEqual(dates);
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

describe("get_daily_metrics evidence", () => {
  /** Night shifts with two workouts since waking yesterday evening, one not scored yet. */
  function trainedAtNight(): WhoopWorld {
    const world = lateShiftWorld();
    const [walk] = regularWorld().workouts;
    const at = (id: string, hour: string, day: string): Workout => ({
      ...structuredClone(walk!),
      id,
      start: `${day}T${hour}:00:00.000Z`,
      end: `${day}T${hour}:40:00.000Z`,
      updated_at: `${day}T${hour}:50:00.000Z`,
    });
    world.workouts = [
      { ...at("pending", "02", "2026-04-15"), score_state: "PENDING_SCORE", score: null },
      at("evening", "20", "2026-04-14"),
      at("last-week", "20", "2026-04-07"),
    ];
    return world;
  }

  it("counts the workouts of current_cycle, which stands outside the table", async () => {
    const { days, current_cycle, data_quality } = await getDailyMetrics(
      createFakeWhoop(trainedAtNight()),
      { days: 1 }
    );

    expect(days).toEqual([]);
    expect(current_cycle).toMatchObject({ date: "2026-04-14", workouts: 2 });
    expect(data_quality.sources.workout).toMatchObject({
      status: "available",
      records_used: 1,
      exclusions: { pending: 1 },
    });
  });

  it("counts a workout of the table and of current_cycle once", async () => {
    const { data_quality } = await getDailyMetrics(createFakeWhoop(trainedAtNight()), { days: 9 });

    expect(data_quality.sources.workout).toMatchObject({
      records_used: 2,
      exclusions: { pending: 1 },
    });
  });
});

describe("the night of a cycle that is still open", () => {
  it("counts in every tool, though its strain and steps do not yet", async () => {
    const ask = (): WhoopClient => createFakeWhoop(regularWorld());
    const today = { period_b_start: "2026-04-15", period_b_end: "2026-04-15" };
    const week = await getWeeklySummary(ask(), {});
    const { recovery, sleep, strain } = await comparePeriods(ask(), {
      period_a_start: "2026-04-14",
      period_a_end: "2026-04-14",
      ...today,
    });
    const trend = await getTrend(ask(), { metric: "recovery", days: 7 });
    const debt = await getSleepDebt(ask(), { days: 7 });
    const { metrics } = await getBaselines(ask());

    expect(week.measured_days).toMatchObject({ recovery: 3, sleep_duration: 3, strain: 2 });
    expect(recovery).toMatchObject({ period_b_avg: 71, period_b_measured_days: 1 });
    expect(sleep.period_b_measured_days).toBe(1);
    expect(strain).toMatchObject({ period_b_avg: null, period_b_measured_days: 0 });
    expect(trend.dates.at(-1)).toBe("2026-04-15");
    expect(debt.nights[0]?.date).toBe("2026-04-15");
    expect(metrics.recovery_score).toMatchObject({ latest: 71, latest_date: "2026-04-15" });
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
