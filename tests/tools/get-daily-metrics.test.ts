import { describe, it, expect, vi } from "vitest";
import type { WhoopClient } from "../../src/api/client.js";
import { getDailyMetrics, dailyMetricsOutputSchema } from "../../src/tools/get-daily-metrics.js";
import { createFakeWhoop } from "../helpers/fake-whoop.js";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";

// 10:30 local (+01:00) on 2026-11-20. Bedtime is 22:00 local, before midnight,
// so every cycle starts the evening before the day it covers.
const NOW = new Date("2026-11-20T09:30:00Z");
const DAY = 86_400_000;

interface DayOptions {
  hrv?: number;
  rhr?: number;
  steps?: number | null;
}

/** Records for the cycle you woke up in `daysAgo` days before NOW. */
function dayRecords(
  daysAgo: number,
  options: DayOptions = {}
): {
  cycle: Record<string, unknown>;
  sleep: Record<string, unknown>;
  recovery: Record<string, unknown>;
} {
  const wake = new Date(Date.parse("2026-11-20T06:30:00Z") - daysAgo * DAY);
  const bedtime = new Date(wake.getTime() - 9.5 * 3_600_000); // 21:00Z, 22:00 local
  const nextBedtime = new Date(bedtime.getTime() + DAY);
  const sleepId = `sleep-${daysAgo}`;
  const cycleId = 1000 + daysAgo;
  return {
    cycle: {
      id: cycleId,
      user_id: 1,
      created_at: wake.toISOString(),
      updated_at: wake.toISOString(),
      start: bedtime.toISOString(),
      end: daysAgo === 0 ? null : nextBedtime.toISOString(),
      timezone_offset: "+01:00",
      score_state: "SCORED",
      score: {
        strain: 10 + daysAgo / 10,
        kilojoule: 8368,
        average_heart_rate: 70,
        max_heart_rate: 150,
      },
      step_count: options.steps === undefined ? 8000 + daysAgo : options.steps,
    },
    sleep: {
      id: sleepId,
      cycle_id: cycleId,
      user_id: 1,
      created_at: wake.toISOString(),
      updated_at: wake.toISOString(),
      start: bedtime.toISOString(),
      end: wake.toISOString(),
      timezone_offset: "+01:00",
      nap: false,
      score_state: "SCORED",
      score: {
        stage_summary: {
          total_in_bed_time_milli: 34_200_000,
          total_awake_time_milli: 1_800_000,
          total_no_data_time_milli: 0,
          total_light_sleep_time_milli: 18_000_000,
          total_slow_wave_sleep_time_milli: 7_200_000,
          total_rem_sleep_time_milli: 7_200_000,
          sleep_cycle_count: 5,
          disturbance_count: 3,
        },
        sleep_needed: {
          baseline_milli: 27_000_000,
          need_from_sleep_debt_milli: 1_800_000,
          need_from_recent_strain_milli: 900_000,
          need_from_recent_nap_milli: -900_000,
        },
        respiratory_rate: 16.5,
        sleep_performance_percentage: 80,
        sleep_efficiency_percentage: 95,
        sleep_consistency_percentage: 70,
      },
    },
    recovery: {
      cycle_id: cycleId,
      sleep_id: sleepId,
      user_id: 1,
      created_at: new Date(wake.getTime() + 600_000).toISOString(),
      updated_at: new Date(wake.getTime() + 600_000).toISOString(),
      score_state: "SCORED",
      score: {
        user_calibrating: false,
        recovery_score: 60 + (daysAgo % 5),
        resting_heart_rate: options.rhr ?? 55 + (daysAgo % 2),
        hrv_rmssd_milli: options.hrv ?? 60 + (daysAgo % 2 === 0 ? 2 : -2),
        spo2_percentage: 95,
        skin_temp_celsius: 34,
      },
    },
  };
}

function clientFor(
  count: number,
  overrides: Record<number, DayOptions> = {},
  extra: { workouts?: unknown[]; naps?: unknown[] } = {}
): WhoopClient {
  const days = Array.from({ length: count }, (_, daysAgo) =>
    dayRecords(daysAgo, overrides[daysAgo] ?? {})
  );
  const data: Record<string, unknown[]> = {
    "/v2/cycle": days.map((day) => day.cycle),
    "/v2/activity/sleep": [...days.map((day) => day.sleep), ...(extra.naps ?? [])],
    "/v2/recovery": days.map((day) => day.recovery),
    "/v2/activity/workout": extra.workouts ?? [],
  };
  return {
    get: async <T>(path: string): Promise<T> =>
      ({ records: data[path.split("?")[0]!] ?? [], next_token: null }) as T,
  };
}

describe("getDailyMetrics", () => {
  it("counts a workout on a shared cycle boundary exactly once", async () => {
    const world = regularWorld();
    const start = world.cycles[0]!.start;
    expect(world.cycles[1]!.end).toBe(start);
    world.workouts = [
      { ...world.workouts[0]!, start, end: new Date(Date.parse(start) + 60_000).toISOString() },
    ];
    const { days } = await getDailyMetrics(createFakeWhoop(world), { days: 2 }, GOLDEN_NOW);
    expect(days.map((day) => day.workouts)).toEqual([1, 0]);
  });

  // Regression for the calendar's day shift: grouping by calendar date put a
  // cycle that starts at 22:00 on the previous day's row, away from the sleep
  // and recovery WHOOP links to it. Rows must follow the cycle.
  it("labels each cycle with the local day you woke up, keeping its metrics together", async () => {
    const result = await getDailyMetrics(clientFor(3), { days: 3 }, NOW);

    expect(result.days.map((row) => row.date)).toEqual(["2026-11-20", "2026-11-19", "2026-11-18"]);
    const today = result.days[0]!;
    expect(today).toMatchObject({
      cycle_id: 1000,
      recovery_score: 60,
      recovery_zone: "yellow",
      day_strain: 10,
      steps: 8000,
      energy_kj: 8368,
      energy_kcal: 2000,
      sleep_end: "2026-11-20T06:30:00.000Z",
      asleep_hours: 9,
      time_in_bed_hours: 9.5,
      sleep_need_hours: 8,
    });
    expect(result.days[1]).toMatchObject({ cycle_id: 1001, day_strain: 10.1, steps: 8001 });
  });

  it("flags a metric outside mean ± 2 SD of the previous 30 days", async () => {
    const result = await getDailyMetrics(clientFor(40, { 0: { hrv: 30 } }), { days: 1 }, NOW);

    expect(result.days[0]!.out_of_norm).toEqual({ hrv_rmssd_milli: "low" });
    expect(result.norms.hrv_rmssd_milli?.samples).toBe(30);
  });

  it.each([58.4021, 45.123456, 58.406, 58.405, 61.333333])(
    "never flags a value that is the same every day: %d",
    async (hrv) => {
      const always = Object.fromEntries(Array.from({ length: 40 }, (_, day) => [day, { hrv }]));

      const result = await getDailyMetrics(clientFor(40, always), { days: 7 }, NOW);

      expect(result.days.map((day) => day.out_of_norm.hrv_rmssd_milli)).toEqual(
        Array(7).fill(undefined)
      );
      expect(result.norms.hrv_rmssd_milli).toMatchObject({ sd: 0, samples: 30 });
      expect(result.days[0]?.hrv_rmssd_milli).toBe(hrv);
    }
  );

  describe("judges a value at the edge of its norm as precisely as the norm is told", () => {
    // Thirty days whose bounds have more decimals than the two that are shown.
    const HISTORIES = Array.from({ length: 12 }, (_, turn) =>
      Array.from({ length: 30 }, (_, day) => 50 + ((day * 7) % 11) + turn * 0.0013)
    );

    it.each(HISTORIES.map((history, turn) => [turn, history] as const))(
      "history %i",
      async (_, history) => {
        const mean = history.reduce((sum, value) => sum + value, 0) / 30;
        const spread = Math.sqrt(history.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 30);
        const [low, high] = [mean - 2 * spread, mean + 2 * spread];
        const flagOf = async (today: number): Promise<string | undefined> => {
          const days = Object.fromEntries([today, ...history].map((hrv, day) => [day, { hrv }]));
          const result = await getDailyMetrics(clientFor(31, days), { days: 1 }, NOW);
          return result.days[0]!.out_of_norm.hrv_rmssd_milli;
        };

        expect(await flagOf(high - 0.0001)).toBeUndefined();
        expect(await flagOf(low + 0.0001)).toBeUndefined();
        expect(await flagOf(high + 0.011)).toBe("high");
        expect(await flagOf(low - 0.011)).toBe("low");
      }
    );
  });

  it("does not judge a metric with fewer than 14 prior days", async () => {
    const result = await getDailyMetrics(clientFor(10, { 0: { hrv: 5 } }), { days: 1 }, NOW);

    expect(result.days[0]!.out_of_norm).toEqual({});
    expect(result.norms.hrv_rmssd_milli).toBeNull();
  });

  it("assigns workouts by when they started and counts naps apart from the main sleep", async () => {
    const workout = (id: string, start: string, sport: string): Record<string, unknown> => ({
      id,
      user_id: 1,
      created_at: start,
      updated_at: start,
      start,
      end: new Date(Date.parse(start) + 45 * 60_000).toISOString(),
      timezone_offset: "+01:00",
      sport_name: sport,
      score_state: "SCORED",
      score: null,
    });
    const nap = {
      ...dayRecords(0).sleep,
      id: "nap-0",
      nap: true,
      start: "2026-11-20T08:00:00.000Z",
      end: "2026-11-20T08:30:00.000Z",
    };

    const result = await getDailyMetrics(
      clientFor(
        2,
        {},
        {
          workouts: [
            workout("w-today", "2026-11-20T07:30:00.000Z", "walking"),
            workout("w-yesterday", "2026-11-19T12:00:00.000Z", "weightlifting_msk"),
          ],
          naps: [nap],
        }
      ),
      { days: 2 },
      NOW
    );

    expect(result.days[0]).toMatchObject({
      workouts: 1,
      workout_minutes: 45,
      workout_sports: ["walking"],
      naps: 1,
      nap_hours: 0.5,
      sleep_end: "2026-11-20T06:30:00.000Z",
    });
    expect(result.days[1]).toMatchObject({ workouts: 1, workout_sports: ["weightlifting_msk"] });
  });

  it("reports steps as null when WHOOP sends none", async () => {
    const result = await getDailyMetrics(clientFor(1, { 0: { steps: null } }), { days: 1 }, NOW);

    expect(result.days[0]!.steps).toBeNull();
  });

  // The server returns only what the output contract names; a field missing
  // from it would be silently stripped before reaching the client.
  it("returns output the contract accepts without dropping fields", async () => {
    const result = await getDailyMetrics(clientFor(20), { days: 5 }, NOW);

    expect(dailyMetricsOutputSchema.parse(result)).toEqual(result);
  });
});

describe("daily metric completeness", () => {
  it("distinguishes an empty collection from a failed or invalid source", async () => {
    const base = clientFor(3);
    const available = await getDailyMetrics(base, { days: 1 }, NOW);
    const failing: WhoopClient = {
      get: async <T>(path: string): Promise<T> => {
        if (path.startsWith("/v2/activity/workout?")) throw new Error("offline");
        if (path.startsWith("/v2/activity/sleep?")) return { records: [null] } as T;
        return base.get<T>(path);
      },
    };
    const result = await getDailyMetrics(failing, { days: 1 }, NOW);
    expect(available.days[0]?.workouts).toBe(0);
    expect(result.days[0]?.workouts).toBeNull();
    expect(result.days[0]?.workout_minutes).toBeNull();
    expect(result.days[0]?.naps).toBeNull();
    expect(result.data_quality.sources.workout?.status).toBe("fetch_failed");
    expect(result.data_quality.sources.sleep?.status).toBe("invalid");
  });

  it("reports the state of the days asked for, not of the history behind their norms", async () => {
    const world = regularWorld();
    Object.assign(world.recoveries[0]!, { score_state: "PENDING_SCORE", score: null });
    const ask = (days: number): ReturnType<typeof getDailyMetrics> =>
      getDailyMetrics(createFakeWhoop(world), { days }, GOLDEN_NOW);

    vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
    const [today, week] = [await ask(1), await ask(7)];
    vi.useRealTimers();

    expect(today.days[0]?.recovery_score).toBeNull();
    expect(today.data_quality.sources).toMatchObject({
      recovery: { status: "pending", records_used: 0, exclusions: { pending: 1 } },
      sleep: { status: "available", records_used: 1 },
      cycle: { status: "available", records_used: 1 },
    });
    expect(today.data_quality.sources.recovery!.records_fetched).toBeGreaterThan(30);
    expect(week.data_quality.sources).toMatchObject({
      recovery: { status: "available", records_used: 6, exclusions: { pending: 1 } },
      cycle: { status: "available", records_used: 7 },
    });
  });

  it("reports missing sleep data and the components of sleep need", async () => {
    const result = await getDailyMetrics(clientFor(3), { days: 1 }, NOW);
    expect(result.days[0]).toMatchObject({
      sleep_no_data_hours: 0,
      sleep_need_baseline_hours: 7.5,
      sleep_need_debt_hours: 0.5,
      sleep_need_recent_strain_hours: 0.25,
      sleep_need_recent_nap_hours: -0.25,
    });
  });

  it("does not compare an open cycle's steps or strain to completed days", async () => {
    const result = await getDailyMetrics(clientFor(31, { 0: { steps: 100 } }), { days: 2 }, NOW);
    expect(result.days[0]?.cycle_complete).toBe(false);
    expect(result.days[0]?.out_of_norm.steps).toBeUndefined();
    expect(result.days[0]?.out_of_norm.day_strain).toBeUndefined();
    expect(result.days[1]?.cycle_complete).toBe(true);
  });
});

it("does not silently rename old records as today's requested data", async () => {
  const later = new Date("2026-11-25T09:30:00Z");
  const result = await getDailyMetrics(clientFor(3), { days: 1 }, later);
  expect(result.period).toEqual({ start: "2026-11-25", end: "2026-11-25", days: 0 });
  expect(result.days).toEqual([]);
  expect(result.current_cycle).toBeNull();
  expect(result.data_quality.sources.cycle?.status).toBe("stale");
});

it("bounds a historical query to the requested dates and baseline padding", async () => {
  const base = clientFor(3);
  const requested = new Set<string>();
  const client: WhoopClient = {
    get: async <T>(path: string): Promise<T> => {
      requested.add(new URLSearchParams(path.split("?")[1]).get("end")!);
      return base.get<T>(path);
    },
  };
  const result = await getDailyMetrics(
    client,
    { start: "2026-11-18", days: 1 },
    new Date("2026-12-25T09:30:00Z")
  );
  expect(result.days.map((row) => row.date)).toEqual(["2026-11-18"]);
  expect([...requested]).toEqual(["2026-11-21T00:00:00.000Z"]);
});

it("preserves recovery values when skin temperature is null", async () => {
  const base = clientFor(2);
  const record = dayRecords(0).recovery;
  const client: WhoopClient = {
    get: async <T>(path: string): Promise<T> =>
      path.startsWith("/v2/recovery?")
        ? ({
            records: [
              { ...record, score: { ...(record.score as object), skin_temp_celsius: null } },
              dayRecords(1).recovery,
            ],
          } as T)
        : base.get<T>(path),
  };
  const result = await getDailyMetrics(client, { days: 1 }, NOW);
  expect(result.days[0]).toMatchObject({
    recovery_score: 60,
    hrv_rmssd_milli: 62,
    skin_temp_celsius: null,
  });
  expect(result.data_quality.sources.recovery?.exclusions.invalid ?? 0).toBe(0);
});

it("keeps the active cycle visible across midnight without relabelling sleep", async () => {
  const before = await getDailyMetrics(clientFor(3), { days: 1 }, new Date("2026-11-20T22:30:00Z"));
  const after = await getDailyMetrics(clientFor(3), { days: 1 }, new Date("2026-11-20T23:30:00Z"));
  expect(before.days[0]?.cycle_id).toBe(1000);
  expect(before.current_cycle).toBeNull();
  const longer = await getDailyMetrics(clientFor(3), { days: 2 }, new Date("2026-11-20T23:30:00Z"));
  expect(longer.days.map((row) => row.cycle_id)).toEqual([1000]);
  expect(longer.current_cycle).toBeNull();
  expect(longer.data_quality.sources.cycle?.status).toBe("available");
  expect(after.days).toEqual([]);
  expect(after.current_cycle).toMatchObject({
    date: "2026-11-20",
    cycle_id: 1000,
    cycle_complete: false,
    sleep_end: "2026-11-20T06:30:00.000Z",
  });
  expect(after.data_quality.sources.cycle?.status).toBe("available");
  expect(after.current_cycle?.out_of_norm.steps).toBeUndefined();
  expect(dailyMetricsOutputSchema.parse(after)).toEqual(after);
  const history = await getDailyMetrics(
    clientFor(3),
    { start: "2026-11-18", days: 1 },
    new Date("2026-11-20T23:30:00Z")
  );
  expect(history.current_cycle).toBeNull();
});

it("explains personal norms with correctly encoded plus-minus", async () => {
  const result = await getDailyMetrics(clientFor(1), { days: 1 }, NOW);
  expect(result.method).toContain("mean \u00B1 2 SD");
});
