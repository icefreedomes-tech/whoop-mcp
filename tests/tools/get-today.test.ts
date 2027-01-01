/**
 * Tests for get-today.ts - get_today composite tool.
 *
 * Covers: all succeed, one fails (partial), all fail, summary generation,
 * no workout case, null recovery/sleep.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WhoopApiError, type WhoopClient } from "../../src/api/client.js";
import { getCalendar } from "../../src/tools/get-calendar.js";
import { getDailyMetrics } from "../../src/tools/get-daily-metrics.js";
import { getToday } from "../../src/tools/get-today.js";
import type { Recovery, Sleep, Cycle, Workout } from "../../src/api/types.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import {
  bandOffWorld,
  farEastWorld,
  GOLDEN_NOW,
  lateShiftWorld,
  regularWorld,
} from "../helpers/golden-worlds.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FIXED_NOW = new Date("2026-03-15T12:00:00.000Z");

const mockRecovery: Recovery = {
  cycle_id: 1001,
  sleep_id: "sleep-1",
  user_id: 42,
  created_at: "2026-03-15T06:00:00.000Z",
  updated_at: "2026-03-15T06:00:00.000Z",
  score_state: "SCORED",
  score: {
    user_calibrating: false,
    recovery_score: 72,
    resting_heart_rate: 55,
    hrv_rmssd_milli: 45.2,
    spo2_percentage: 97,
    skin_temp_celsius: 33.5,
  },
};

const mockSleep: Sleep = {
  id: "sleep-1",
  cycle_id: 1001,
  user_id: 42,
  created_at: "2026-03-15T06:00:00.000Z",
  updated_at: "2026-03-15T06:00:00.000Z",
  start: "2026-03-14T22:30:00.000Z",
  end: "2026-03-15T06:00:00.000Z",
  timezone_offset: "-05:00",
  nap: false,
  score_state: "SCORED",
  score: {
    stage_summary: {
      total_in_bed_time_milli: 27000000, // 7.5h
      total_awake_time_milli: 1800000, // 0.5h
      total_no_data_time_milli: 0,
      total_light_sleep_time_milli: 10800000, // 3h
      total_slow_wave_sleep_time_milli: 5400000, // 1.5h
      total_rem_sleep_time_milli: 7200000, // 2h
      sleep_cycle_count: 4,
      disturbance_count: 2,
    },
    sleep_needed: {
      baseline_milli: 28800000,
      need_from_sleep_debt_milli: 0,
      need_from_recent_strain_milli: 0,
      need_from_recent_nap_milli: 0,
    },
    respiratory_rate: 15.2,
    sleep_performance_percentage: 85,
    sleep_efficiency_percentage: 92,
  },
};

const mockCycle: Cycle = {
  id: 1001,
  user_id: 42,
  created_at: "2026-03-15T06:00:00.000Z",
  updated_at: "2026-03-15T12:00:00.000Z",
  start: "2026-03-15T06:00:00.000Z",
  timezone_offset: "-05:00",
  score_state: "SCORED",
  score: {
    strain: 8.4,
    kilojoule: 1200,
    average_heart_rate: 68,
    max_heart_rate: 155,
  },
};

const mockWorkout: Workout = {
  id: "workout-1",
  user_id: 42,
  created_at: "2026-03-15T08:00:00.000Z",
  updated_at: "2026-03-15T09:00:00.000Z",
  start: "2026-03-15T08:00:00.000Z",
  end: "2026-03-15T09:00:00.000Z",
  timezone_offset: "-05:00",
  sport_name: "Running",
  score_state: "SCORED",
  score: {
    strain: 12.5,
    average_heart_rate: 145,
    max_heart_rate: 172,
    kilojoule: 800,
    percent_recorded: 0.9991369,
    zone_durations: {
      zone_zero_milli: 0,
      zone_one_milli: 60000,
      zone_two_milli: 120000,
      zone_three_milli: 1800000,
      zone_four_milli: 600000,
      zone_five_milli: 0,
    },
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockClient(responses: Record<string, unknown>): WhoopClient {
  const get = vi.fn().mockImplementation((path: string) => {
    for (const [key, value] of Object.entries(responses)) {
      if (path.includes(key)) {
        if (value instanceof Error) {
          return Promise.reject(value);
        }
        return Promise.resolve(value);
      }
    }
    return Promise.reject(new Error(`Unexpected path: ${path}`));
  });
  return { get } as unknown as WhoopClient;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("getToday", () => {
  it("accepts an open cycle with a null end and classifies null pending scores", async () => {
    const result = await getToday(
      createMockClient({
        "/v2/recovery": { records: [mockRecovery] },
        "/v2/cycle": { records: [{ ...mockCycle, end: null }] },
        "/v2/activity/sleep": {
          records: [{ ...mockSleep, score_state: "PENDING_SCORE", score: null }],
        },
        "/v2/activity/workout": { records: [] },
      })
    );
    expect(result.strain?.day_strain).toBe(8.4);
    expect(result.sleep).toBeNull();
    expect(result.data_quality.sources.sleep?.status).toBe("pending");
  });

  it("does not substitute older sleep when the newest primary sleep has an invalid score", async () => {
    const result = await getToday(
      createMockClient({
        "/v2/recovery": { records: [mockRecovery] },
        "/v2/cycle": { records: [mockCycle] },
        "/v2/activity/sleep": {
          records: [
            {
              ...mockSleep,
              id: "newest",
              end: "2026-03-15T07:00:00Z",
              score: { ...mockSleep.score, respiratory_rate: NaN },
            },
            mockSleep,
          ],
        },
        "/v2/activity/workout": { records: [] },
      })
    );
    expect(result.sleep).toBeNull();
    // It names the other part of the same night.
    expect(result.recovery?.score).toBe(72);
    expect(result.data_quality.sources.sleep?.status).toBe("invalid");
  });

  it.each([
    {
      label: "mismatched sleep",
      recovery: { ...mockRecovery, sleep_id: "other" },
      cycle: mockCycle,
    },
    { label: "mismatched cycle", recovery: { ...mockRecovery, cycle_id: 999 }, cycle: mockCycle },
    {
      // Yesterday's cycle, closed with its own night a day ago.
      label: "stale cycle",
      recovery: mockRecovery,
      cycle: { ...mockCycle, start: "2026-03-13T22:30:00Z", end: "2026-03-14T22:30:00Z" },
      sleep: { ...mockSleep, start: "2026-03-13T22:30:00Z", end: "2026-03-14T06:00:00Z" },
    },
  ])("suppresses recovery for $label", async ({ recovery, cycle, sleep = mockSleep }) => {
    const result = await getToday(
      createMockClient({
        "/v2/recovery": { records: [recovery] },
        "/v2/cycle": { records: [cycle] },
        "/v2/activity/sleep": { records: [sleep] },
        "/v2/activity/workout": { records: [] },
      })
    );
    expect(result.recovery).toBeNull();
  });

  it("skips a latest nap and exposes separate sleep durations and evidence", async () => {
    const result = await getToday(
      createMockClient({
        "/v2/recovery": { records: [mockRecovery] },
        "/v2/cycle": { records: [mockCycle] },
        "/v2/activity/sleep": {
          records: [{ ...mockSleep, id: "nap", nap: true }, mockSleep],
          next_token: "more",
        },
        "/v2/activity/workout": { records: [mockWorkout] },
      })
    );
    expect(result.sleep).toMatchObject({
      total_hours: 7.5,
      time_in_bed_hours: 7.5,
      asleep_hours: 6.5,
    });
    expect(result.data_quality.sources.sleep).toMatchObject({
      truncated: true,
      fetched_at: null,
      cache_status: "unknown",
    });
    expect(result.strain?.last_workout).toMatchObject({ occurred_at: mockWorkout.start });
  });

  // Regression: a WHOOP cycle opens when you fall asleep, so it normally starts
  // the previous evening in local time. get_today matched the cycle by its local
  // start day, found none, and reported cycle "stale" and recovery "missing"
  // while both were available. It only ever worked when bedtime fell after local
  // midnight.
  it("uses the open cycle that began yesterday evening in local time", async () => {
    const eveningCycle: Cycle = {
      ...mockCycle,
      start: "2026-03-14T22:00:00.000Z", // 17:00 local on the 14th
      end: null,
    };
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: null },
      "/v2/activity/sleep": { records: [mockSleep], next_token: null },
      "/v2/cycle": { records: [eveningCycle], next_token: null },
      "/v2/activity/workout": { records: [mockWorkout], next_token: null },
    });

    const result = await getToday(client);

    expect(result.data_quality.sources.cycle?.status).toBe("available");
    expect(result.data_quality.sources.recovery?.status).toBe("available");
    expect(result.recovery?.score).toBe(72);
    expect(result.strain?.day_strain).toBe(8.4);
  });

  it("reports a cycle that already closed before now as stale", async () => {
    const closedCycle: Cycle = {
      ...mockCycle,
      start: "2026-03-14T22:00:00.000Z",
      end: "2026-03-15T09:00:00.000Z", // ended three hours before now
    };
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: null },
      "/v2/activity/sleep": { records: [mockSleep], next_token: null },
      "/v2/cycle": { records: [closedCycle], next_token: null },
      "/v2/activity/workout": { records: [mockWorkout], next_token: null },
    });

    const result = await getToday(client);

    expect(result.data_quality.sources.cycle?.status).toBe("stale");
    expect(result.strain).toMatchObject({ day_strain: null, energy_burned_kj: null, steps: null });
  });

  // WHOOP added step_count to the cycle on 2026-09-23, under the existing
  // read:cycles scope. It is null when the cycle has no step data.
  it("reports the cycle's step count, and null when WHOOP sends none", async () => {
    async function stepsFor(cycle: Cycle): Promise<number | null> {
      const client = createMockClient({
        "/v2/recovery": { records: [mockRecovery], next_token: null },
        "/v2/activity/sleep": { records: [mockSleep], next_token: null },
        "/v2/cycle": { records: [cycle], next_token: null },
        "/v2/activity/workout": { records: [mockWorkout], next_token: null },
      });
      return (await getToday(client)).strain?.steps ?? null;
    }

    expect(await stepsFor({ ...mockCycle, step_count: 4322 })).toBe(4322);
    expect(await stepsFor({ ...mockCycle, step_count: null })).toBeNull();
    expect(await stepsFor(mockCycle)).toBeNull();
  });

  it("uses the recorded offset near local midnight", async () => {
    vi.setSystemTime(new Date("2026-03-16T01:00:00Z"));
    const result = await getToday(
      createMockClient({
        "/v2/recovery": { records: [mockRecovery] },
        "/v2/cycle": { records: [mockCycle] },
        "/v2/activity/sleep": { records: [mockSleep] },
        "/v2/activity/workout": { records: [] },
      })
    );
    expect(result.recovery?.score).toBe(72);
  });

  it("reports absent optional values as null and excludes invalid scores", async () => {
    const result = await getToday(
      createMockClient({
        "/v2/recovery": {
          records: [{ ...mockRecovery, score: { ...mockRecovery.score, hrv_rmssd_milli: NaN } }],
        },
        "/v2/cycle": { records: [mockCycle] },
        "/v2/activity/sleep": {
          records: [
            {
              ...mockSleep,
              score: { ...mockSleep.score, sleep_performance_percentage: undefined },
            },
          ],
        },
        "/v2/activity/workout": { records: [] },
      })
    );
    expect(result.sleep?.performance_pct).toBeNull();
    expect(result.recovery).toBeNull();
    expect(result.data_quality.sources.recovery?.exclusions.invalid).toBe(1);
  });

  it("shows a recovery that WHOOP scored before its sleep", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery] },
      "/v2/activity/sleep": { records: [{ ...mockSleep, score_state: "PENDING_SCORE" }] },
      "/v2/cycle": { records: [mockCycle] },
      "/v2/activity/workout": { records: [] },
    });
    const result = await getToday(client);
    expect(result.recovery?.score).toBe(72);
    expect(result.sleep).toBeNull();
    expect(result.data_quality.sources.recovery).toMatchObject({
      status: "available",
      records_used: 1,
    });
    expect(result.summary).toBe(
      "Recovery 72% (green), strain 8.4. sleep: pending, workout: missing"
    );
  });

  it("does not take a recovery for today's because older sleeps were not read", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery] },
      // The newest page is whole, and no sleep of the current cycle is on it.
      "/v2/activity/sleep": {
        records: [
          {
            ...mockSleep,
            id: "older",
            cycle_id: 1000,
            start: "2026-03-13T22:30:00.000Z",
            end: "2026-03-14T06:00:00.000Z",
          },
        ],
        next_token: "older pages",
      },
      "/v2/cycle": { records: [mockCycle] },
      "/v2/activity/workout": { records: [] },
    });

    expect((await getToday(client)).recovery).toBeNull();
  });

  it("tells the newest of several workouts, wherever WHOOP lists it", async () => {
    const at = (hour: number): Workout => ({
      ...mockWorkout,
      id: `workout-${hour}`,
      start: `2026-03-15T0${hour}:00:00.000Z`,
      end: `2026-03-15T0${hour}:30:00.000Z`,
    });
    for (const hours of [
      [7, 8, 9],
      [9, 8, 7],
      [8, 9, 7],
    ]) {
      const { strain } = await getToday(
        createMockClient({
          "/v2/recovery": { records: [mockRecovery] },
          "/v2/activity/sleep": { records: [mockSleep] },
          "/v2/cycle": { records: [mockCycle] },
          "/v2/activity/workout": { records: hours.map(at) },
        })
      );
      expect(strain?.last_workout?.occurred_at).toBe("2026-03-15T09:00:00.000Z");
    }
  });

  it("ignores records from the future", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery] },
      "/v2/activity/sleep": {
        records: [{ ...mockSleep, id: "future", end: "2026-03-15T20:00:00.000Z" }, mockSleep],
      },
      "/v2/cycle": {
        records: [{ ...mockCycle, id: 1002, start: "2026-03-15T18:00:00.000Z" }, mockCycle],
      },
      "/v2/activity/workout": { records: [] },
    });

    const result = await getToday(client);

    expect(result.strain?.day_strain).toBe(8.4);
    expect(result.data_quality.observed_period).toEqual({
      start: mockCycle.start,
      end: mockSleep.end,
    });
  });

  it("marks a recovery scored while WHOOP was still calibrating", async () => {
    const client = createMockClient({
      "/v2/recovery": {
        records: [{ ...mockRecovery, score: { ...mockRecovery.score!, user_calibrating: true } }],
      },
      "/v2/activity/sleep": { records: [mockSleep] },
      "/v2/cycle": { records: [mockCycle] },
      "/v2/activity/workout": { records: [] },
    });

    const result = await getToday(client);

    expect(result.recovery?.score).toBe(72);
    expect(result.summary).toContain("recovery: calibrating");
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a complete snapshot when all endpoints succeed", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.timestamp).toBe("2026-03-15T12:00:00.000Z");
    expect(result.recovery).not.toBeNull();
    expect(result.recovery!.score).toBe(72);
    expect(result.recovery!.hrv_rmssd_milli).toBe(45.2);
    expect(result.recovery!.resting_heart_rate).toBe(55);
    expect(result.recovery!.spo2_pct).toBe(97);
    expect(result.recovery!.skin_temp_celsius).toBe(33.5);

    expect(result.sleep).not.toBeNull();
    expect(result.sleep!.total_hours).toBeCloseTo(7.5, 1);
    expect(result.sleep!.rem_hours).toBeCloseTo(2.0, 1);
    expect(result.sleep!.deep_hours).toBeCloseTo(1.5, 1);
    expect(result.sleep!.light_hours).toBeCloseTo(3.0, 1);
    expect(result.sleep!.awake_hours).toBeCloseTo(0.5, 1);
    expect(result.sleep!.performance_pct).toBe(85);
    expect(result.sleep!.efficiency_pct).toBe(92);
    expect(result.sleep!.respiratory_rate).toBe(15.2);

    expect(result.strain).not.toBeNull();
    expect(result.strain!.day_strain).toBe(8.4);
    expect(result.strain!.energy_burned_kj).toBe(1200);
    expect(result.strain!.last_workout).not.toBeNull();
    expect(result.strain!.last_workout!.sport_name).toBe("Running");
    expect(result.strain!.last_workout!.strain).toBe(12.5);
  });

  // Regression: WHOOP sends percent_recorded as a 0-1 fraction. get_today passed
  // it through under a "percent" name, so a fully recorded workout read as 1%.
  it("reports the last workout's recorded share as a percentage", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: null },
      "/v2/activity/sleep": { records: [mockSleep], next_token: null },
      "/v2/cycle": { records: [mockCycle], next_token: null },
      "/v2/activity/workout": { records: [mockWorkout], next_token: null },
    });

    const result = await getToday(client);

    expect(result.strain!.last_workout!.percent_recorded).toBeCloseTo(99.91369, 4);
  });

  it("accepts WHOOP OpenAPI percentage data without multiplying it again", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery] },
      "/v2/activity/sleep": { records: [mockSleep] },
      "/v2/cycle": { records: [mockCycle] },
      "/v2/activity/workout": {
        records: [{ ...mockWorkout, score: { ...mockWorkout.score, percent_recorded: 97 } }],
      },
    });
    expect((await getToday(client)).strain?.last_workout?.percent_recorded).toBe(97);
  });

  it("includes a human-readable summary", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.summary).toContain("72%");
    expect(result.summary).toContain("6.5h sleep");
    expect(result.summary).toContain("8.4");
  });

  it("returns null recovery when recovery endpoint fails", async () => {
    const client = createMockClient({
      "/v2/recovery": new Error("API timeout"),
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.recovery).toBeNull();
    expect(result.sleep).not.toBeNull();
    expect(result.strain).not.toBeNull();
  });

  it("finds recovery by its cycle when the sleep endpoint fails", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": new Error("API timeout"),
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.recovery?.score).toBe(72);
    expect(result.sleep).toBeNull();
    expect(result.strain).not.toBeNull();
    expect(result.data_quality.sources.recovery?.status).toBe("available");
    expect(result.summary).toContain("sleep: fetch_failed");
  });

  it("does not pass yesterday's recovery for today's when the sleep endpoint fails", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery] },
      "/v2/activity/sleep": new Error("API timeout"),
      // Open for 32 hours: it covers the 14th, and it is the morning of the 15th.
      "/v2/cycle": { records: [{ ...mockCycle, start: "2026-03-14T04:00:00.000Z" }] },
      "/v2/activity/workout": { records: [] },
    });

    const result = await getToday(client);

    expect(result.recovery).toBeNull();
    expect(result.strain?.day_strain).toBe(8.4);
    expect(result.data_quality.sources.recovery?.status).toBe("stale");
    expect(result.last_recorded_night).toMatchObject({
      date: "2026-03-14",
      date_estimated: true,
      recovery_status: "available",
      recovery: { score: 72 },
      sleep_status: "fetch_failed",
      sleep: null,
    });
  });

  it("does not call a cycle left open by a band taken off the current one", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery] },
      "/v2/activity/sleep": { records: [] },
      "/v2/cycle": { records: [{ ...mockCycle, start: "2026-03-13T11:00:00.000Z", end: null }] },
      "/v2/activity/workout": { records: [] },
    });

    const result = await getToday(client);

    expect(result.strain).toBeNull();
    expect(result.data_quality.sources.cycle?.status).toBe("stale");
    expect(result.summary).toContain("No data available yet today");
  });

  it.each(["first", "second"])(
    "shows the longer part of a broken night, with recovery from the %s part",
    async (part) => {
      const longer = {
        ...mockSleep,
        id: "first",
        start: "2026-03-15T02:00:00.000Z",
        end: "2026-03-15T07:30:00.000Z",
      };
      const shorter = {
        ...mockSleep,
        id: "second",
        start: "2026-03-15T08:30:00.000Z",
        end: "2026-03-15T10:00:00.000Z",
        score: {
          ...mockSleep.score!,
          stage_summary: { ...mockSleep.score!.stage_summary, total_in_bed_time_milli: 5_400_000 },
        },
      };
      const client = createMockClient({
        "/v2/recovery": { records: [{ ...mockRecovery, sleep_id: part }] },
        "/v2/activity/sleep": { records: [shorter, longer] },
        "/v2/cycle": { records: [mockCycle] },
        "/v2/activity/workout": { records: [] },
      });

      const result = await getToday(client);

      expect(result.sleep?.time_in_bed_hours).toBe(7.5);
      expect(result.recovery?.score).toBe(72);
    }
  );

  it("returns null strain when cycle endpoint fails", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": new Error("API timeout"),
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    // It names the sleep that ended today, so it is today's.
    expect(result.recovery?.score).toBe(72);
    expect(result.sleep).not.toBeNull();
  });

  it.each([
    ["fails", new Error("API timeout"), "fetch_failed"],
    [
      "holds no open cycle",
      { records: [{ ...mockCycle, end: "2026-03-15T09:00:00.000Z" }] },
      "stale",
    ],
  ])("keeps the last workout when the cycle endpoint %s", async (_, answer, status) => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery] },
      "/v2/activity/sleep": { records: [mockSleep] },
      "/v2/cycle": answer,
      "/v2/activity/workout": { records: [mockWorkout] },
    });

    const result = await getToday(client);

    expect(result.strain).toEqual({
      day_strain: null,
      energy_burned_kj: null,
      steps: null,
      last_workout: {
        sport_name: "Running",
        strain: 12.5,
        occurred_at: mockWorkout.start,
        percent_recorded: expect.closeTo(99.91369, 4) as number,
      },
    });
    expect(result.data_quality.sources).toMatchObject({
      cycle: { status },
      workout: { status: "available" },
    });
    expect(result.summary).toBe(`Recovery 72% (green), 6.5h sleep. cycle: ${status}`);
  });

  it("returns null strain when neither a cycle nor a workout is known", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery] },
      "/v2/activity/sleep": { records: [mockSleep] },
      "/v2/cycle": new Error("API timeout"),
      "/v2/activity/workout": { records: [] },
    });

    expect((await getToday(client)).strain).toBeNull();
  });

  it("throws WHOOP's own error when ALL endpoints fail", async () => {
    const outage = new Error("WHOOP answers 500");
    const client = createMockClient({
      "/v2/recovery": outage,
      "/v2/activity/sleep": outage,
      "/v2/cycle": outage,
      "/v2/activity/workout": outage,
    });

    await expect(getToday(client)).rejects.toBe(outage);
  });

  it("throws when all 3 primary endpoints fail (even if workout succeeds)", async () => {
    const client = createMockClient({
      "/v2/recovery": new Error("fail 1"),
      "/v2/activity/sleep": new Error("fail 2"),
      "/v2/cycle": new Error("fail 3"),
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    await expect(getToday(client)).rejects.toThrow("fail 3");
  });

  it("returns null recovery when no recovery records exist", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [], next_token: undefined },
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.recovery).toBeNull();
    expect(result.sleep).not.toBeNull();
    expect(result.strain).not.toBeNull();
  });

  it("returns null sleep when no sleep records exist", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": { records: [], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.sleep).toBeNull();
  });

  it("returns null last_workout when no workouts exist", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.strain).not.toBeNull();
    expect(result.strain!.last_workout).toBeNull();
  });

  it("returns null last_workout when workout endpoint fails (but cycle succeeds)", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": new Error("workout API failed"),
    });

    const result = await getToday(client);

    expect(result.strain).not.toBeNull();
    expect(result.strain!.last_workout).toBeNull();
  });

  it("handles unscored recovery (no score field)", async () => {
    const unscoredRecovery: Recovery = {
      ...mockRecovery,
      score_state: "PENDING_SCORE",
      score: undefined,
    };
    const client = createMockClient({
      "/v2/recovery": { records: [unscoredRecovery], next_token: undefined },
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.recovery).toBeNull();
  });

  it("handles unscored sleep (no score field)", async () => {
    const unscoredSleep: Sleep = {
      ...mockSleep,
      score_state: "PENDING_SCORE",
      score: undefined,
    };
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": { records: [unscoredSleep], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.sleep).toBeNull();
  });

  it("handles unscored cycle (no score field)", async () => {
    const unscoredCycle: Cycle = {
      ...mockCycle,
      score_state: "PENDING_SCORE",
      score: undefined,
    };
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": { records: [unscoredCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.strain).toMatchObject({ day_strain: null, energy_burned_kj: null, steps: null });
    // Nothing of the cycle is on show, so it does not widen the observed time.
    expect(result.data_quality.observed_period?.start).toBe(mockSleep.end);
  });

  it("shows the steps already counted while the cycle waits for its score", async () => {
    const pendingCycle = {
      ...mockCycle,
      score_state: "PENDING_SCORE",
      score: null,
      step_count: 1893,
    };
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery] },
      "/v2/activity/sleep": { records: [mockSleep] },
      "/v2/cycle": { records: [pendingCycle] },
      "/v2/activity/workout": { records: [mockWorkout] },
    });

    const result = await getToday(client);

    expect(result.strain).toMatchObject({
      day_strain: null,
      energy_burned_kj: null,
      steps: 1893,
      last_workout: { sport_name: "Running" },
    });
    expect(result.summary).toContain("1893 steps");
    expect(result.summary).toContain("cycle: pending");
  });

  it("does not summarize unverifiable recovery without sleep and cycle context", async () => {
    const client = createMockClient({
      "/v2/recovery": { records: [mockRecovery], next_token: undefined },
      "/v2/activity/sleep": new Error("fail"),
      "/v2/cycle": new Error("fail"),
      "/v2/activity/workout": new Error("fail"),
    });

    const result = await getToday(client);

    expect(result.recovery).toBeNull();
    expect(result.summary).not.toContain("72%");
  });

  it("generates summary with sleep missing spo2 and skin_temp", async () => {
    const recoveryNoExtras: Recovery = {
      ...mockRecovery,
      score: {
        ...mockRecovery.score!,
        spo2_percentage: undefined,
        skin_temp_celsius: undefined,
      },
    };
    const client = createMockClient({
      "/v2/recovery": { records: [recoveryNoExtras], next_token: undefined },
      "/v2/activity/sleep": { records: [mockSleep], next_token: undefined },
      "/v2/cycle": { records: [mockCycle], next_token: undefined },
      "/v2/activity/workout": { records: [mockWorkout], next_token: undefined },
    });

    const result = await getToday(client);

    expect(result.recovery!.spo2_pct).toBeNull();
    expect(result.recovery!.skin_temp_celsius).toBeNull();
  });

  it("makes all API calls in parallel", async () => {
    const callOrder: string[] = [];
    const get = vi.fn().mockImplementation((path: string) => {
      callOrder.push(path);
      if (path.includes("/v2/recovery")) {
        return Promise.resolve({ records: [mockRecovery] });
      }
      if (path.includes("/v2/activity/sleep")) {
        return Promise.resolve({ records: [mockSleep] });
      }
      if (path.includes("/v2/cycle")) {
        return Promise.resolve({ records: [mockCycle] });
      }
      if (path.includes("/v2/activity/workout")) {
        return Promise.resolve({ records: [mockWorkout] });
      }
      return Promise.reject(new Error(`Unexpected: ${path}`));
    });
    const client = { get } as unknown as WhoopClient;

    await getToday(client);

    // All 4 calls should have been made
    expect(get).toHaveBeenCalledTimes(4);
    // Verify the paths called
    expect(callOrder.some((p) => p.includes("/v2/recovery"))).toBe(true);
    expect(callOrder.some((p) => p.includes("/v2/activity/sleep"))).toBe(true);
    expect(callOrder.some((p) => p.includes("/v2/cycle"))).toBe(true);
    expect(callOrder.some((p) => p.includes("/v2/activity/workout"))).toBe(true);
  });
});

describe("getToday around midnight", () => {
  // Madrid is two hours ahead of UTC; the last night of this world ended on the 15th.
  const HALF_PAST_MIDNIGHT = new Date("2026-04-15T22:30:00.000Z");
  const HALF_PAST_ELEVEN = new Date("2026-04-15T21:30:00.000Z");

  /** The account once WHOOP has opened the next cycle, at 23:00 in Madrid. */
  function nextCycleOpened(): WhoopWorld {
    const world = regularWorld();
    const last = world.cycles[0]!;
    last.end = "2026-04-15T21:00:00.000Z";
    world.cycles.unshift({
      ...last,
      id: -4_999,
      start: "2026-04-15T21:00:00.000Z",
      end: null,
      score: { ...last.score!, strain: 0.4 },
    });
    return world;
  }

  const at = (world: WhoopWorld, now: Date): ReturnType<typeof getToday> => {
    vi.setSystemTime(now);
    return getToday(createFakeWhoop(world));
  };

  it("keeps the last night, under its own date, until the next sleep", async () => {
    const day = await at(regularWorld(), GOLDEN_NOW);
    const night = await at(regularWorld(), HALF_PAST_MIDNIGHT);

    expect(day).toMatchObject({ date: "2026-04-15", last_recorded_night: null });
    expect(night).toMatchObject({ date: "2026-04-16", recovery: null, sleep: null });
    expect(night.strain).toEqual(day.strain);
    expect(night.last_recorded_night).toEqual({
      date: "2026-04-15",
      date_estimated: false,
      recovery_status: "available",
      recovery: day.recovery,
      sleep_status: "available",
      sleep: day.sleep,
    });
    expect(night.data_quality.sources).toMatchObject({
      recovery: { status: "stale", records_used: 0 },
      sleep: { status: "stale", records_used: 0 },
      cycle: { status: "available" },
    });
    expect(night.summary).toContain("Last recorded night (2026-04-15): Recovery 71% (green), ");
  });

  it("keeps today's night today when the next cycle opens before midnight", async () => {
    const day = await at(regularWorld(), GOLDEN_NOW);
    const evening = await at(nextCycleOpened(), HALF_PAST_ELEVEN);

    expect(evening).toMatchObject({ date: "2026-04-15", last_recorded_night: null });
    expect(evening.recovery).toEqual(day.recovery);
    expect(evening.sleep).toEqual(day.sleep);
    expect(evening.strain?.day_strain).toBe(0.4);
  });

  it("does not give the next cycle the night of the one before", async () => {
    const night = await at(nextCycleOpened(), HALF_PAST_MIDNIGHT);

    expect(night).toMatchObject({ date: "2026-04-16", recovery: null, sleep: null });
    expect(night.strain?.day_strain).toBe(0.4);
    expect(night.last_recorded_night).toMatchObject({
      date: "2026-04-15",
      recovery: { score: 71 },
    });
  });

  it("does not go back to an older night while this one waits for its scores", async () => {
    const world = regularWorld();
    for (const record of [world.sleeps[0]!, world.recoveries[0]!]) {
      record.score_state = "PENDING_SCORE";
      delete record.score;
    }

    const day = await at(structuredClone(world), GOLDEN_NOW);
    const night = await at(world, HALF_PAST_MIDNIGHT);

    expect(day).toMatchObject({ recovery: null, sleep: null, last_recorded_night: null });
    expect(day.data_quality.sources.sleep?.status).toBe("pending");
    expect(night.last_recorded_night).toEqual({
      date: "2026-04-15",
      date_estimated: false,
      recovery_status: "pending",
      recovery: null,
      sleep_status: "pending",
      sleep: null,
    });
    expect(night.summary).not.toContain("Last recorded night");
  });

  it("keeps a sleep that is over today, though its approximate date is tomorrow", async () => {
    const world = regularWorld();
    // Slept from 14:00 in Madrid; without the sleep its cycle is dated by 02:00 the next day.
    world.cycles[0]!.start = "2026-04-15T12:00:00.000Z";
    world.outages = ["/v2/activity/sleep"];

    const result = await at(world, HALF_PAST_ELEVEN);

    expect(result).toMatchObject({
      date: "2026-04-15",
      recovery: { score: 71 },
      last_recorded_night: null,
    });
  });

  it("does not take last evening's recovery for today's when no sleep can be read", async () => {
    const world = { ...lateShiftWorld(), outages: ["/v2/activity/sleep"] };

    const result = await at(world, GOLDEN_NOW);

    expect(result).toMatchObject({
      date: "2026-04-15",
      recovery: null,
      last_recorded_night: { date: "2026-04-14", recovery: { score: 71 } },
    });
    expect(result.summary).toContain("Last recorded night (2026-04-14): ");
  });

  it("does not give a recovery as today's while its day is only an estimate", async () => {
    const outage = { ...regularWorld(), outages: ["/v2/activity/sleep"] };

    const result = await at(outage, GOLDEN_NOW);

    expect(result).toMatchObject({
      date: "2026-04-15",
      recovery: null,
      last_recorded_night: {
        date: "2026-04-15",
        date_estimated: true,
        recovery_status: "available",
        recovery: { score: 71 },
        sleep_status: "fetch_failed",
        sleep: null,
      },
    });
    expect(result.data_quality.sources.recovery?.status).toBe("stale");
    expect(result.summary).toContain(
      "strain 2.3517. Last recorded night (2026-04-15, day estimated): Recovery 71% (green)"
    );
  });

  it("does not take a recovery that WHOOP wrote today for today's either", async () => {
    // Slept until 20:30 yesterday; the band was synced this morning, and the sleep is unknown.
    const world = { ...lateShiftWorld(), outages: ["/v2/activity/sleep"] };
    world.recoveries[0]!.created_at = "2026-04-15T09:00:00.000Z";
    world.recoveries[0]!.updated_at = "2026-04-15T09:00:00.000Z";

    expect(await at(world, GOLDEN_NOW)).toMatchObject({
      date: "2026-04-15",
      recovery: null,
      last_recorded_night: { date_estimated: true, recovery: { score: 71 } },
    });
  });

  it("knows the day of a recovery without its sleep when all of it was today", async () => {
    const world = { ...regularWorld(), outages: ["/v2/activity/sleep"] };
    // Asleep from half past midnight; the recovery was written at 07:37.
    world.cycles[0]!.start = "2026-04-14T22:30:00.000Z";

    expect(await at(world, GOLDEN_NOW)).toMatchObject({
      recovery: { score: 71 },
      last_recorded_night: null,
    });
  });

  describe("after a journey west across the date line", () => {
    // Up on the 15th in Sydney; in Honolulu, where the walk was, it is the 14th again.
    const EVENING_IN_HONOLULU = new Date("2026-04-15T09:00:00.000Z");

    function acrossTheDateLine(): WhoopWorld {
      const world = farEastWorld();
      world.workouts.push({
        ...structuredClone(regularWorld().workouts[0]!),
        start: "2026-04-15T07:00:00.000Z",
        end: "2026-04-15T08:00:00.000Z",
        updated_at: "2026-04-15T08:05:00.000Z",
        timezone_offset: "-10:00",
      });
      return world;
    }

    it("keeps the dates of the nights, as the other tools do", async () => {
      const result = await at(acrossTheDateLine(), EVENING_IN_HONOLULU);
      const calendar = await getCalendar(createFakeWhoop(acrossTheDateLine()), { days: 1 });
      const daily = await getDailyMetrics(createFakeWhoop(acrossTheDateLine()), { days: 1 });

      expect(calendar.days).toMatchObject([{ date: "2026-04-14", recovery_score: 64 }]);
      expect(daily.current_cycle).toMatchObject({ date: "2026-04-15", recovery_score: 71 });
      expect(result).toMatchObject({
        date: "2026-04-14",
        recovery: { score: 64 },
        last_recorded_night: {
          date: "2026-04-15",
          date_estimated: false,
          recovery: { score: 71 },
        },
      });
      expect(result.summary).toMatch(
        /^Recovery 64% .* Last recorded night \(2026-04-15\): Recovery 71%/
      );
    });

    it("asks for both recoveries when the page holds neither", async () => {
      const world = acrossTheDateLine();
      const whoop = createFakeWhoop(world);
      const client: WhoopClient = {
        get: async <T>(path: string): Promise<T> =>
          path.startsWith("/v2/recovery") ? ({ records: [] } as T) : whoop.get<T>(path),
      };
      vi.setSystemTime(EVENING_IN_HONOLULU);

      expect(await getToday(client)).toMatchObject({
        recovery: { score: 64 },
        last_recorded_night: { recovery: { score: 71 } },
      });
    });
  });

  it("tells the day by a workout recorded after a flight", async () => {
    const world = regularWorld();
    world.workouts.unshift({
      ...structuredClone(world.workouts[0]!),
      id: "00000000-0000-4000-8000-000000009001",
      start: "2026-04-15T20:00:00.000Z",
      end: "2026-04-15T21:00:00.000Z",
      timezone_offset: "-04:00",
    });

    // Past midnight in Madrid, still the evening of the 15th in New York.
    expect(await at(world, HALF_PAST_MIDNIGHT)).toMatchObject({
      date: "2026-04-15",
      recovery: { score: 71 },
    });
  });

  it("dates the last night before the band came off", async () => {
    const result = await at(bandOffWorld(), GOLDEN_NOW);

    expect(result.strain).toBeNull();
    expect(result.recovery).toBeNull();
    expect(result.last_recorded_night?.date).toMatch(/^2026-04-(0\d|1[0-3])$/);
    expect(result.last_recorded_night?.recovery).not.toBeNull();
  });
});

// The first page is not promised to hold the recovery of the cycle on show.
describe("get_today and a recovery that is not on the first page", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const LATEST = "/v2/cycle/-5000/recovery";

  /** An account whose recovery pages leave some cycles out. */
  function withoutOnPage(
    world: WhoopWorld,
    hidden: number[],
    byCycle?: (path: string) => unknown
  ): { client: WhoopClient; asked: string[] } {
    const whoop = createFakeWhoop(world);
    const asked: string[] = [];
    const get = async <T>(path: string): Promise<T> => {
      if (/^\/v2\/cycle\/-?\d+\/recovery$/.test(path)) {
        asked.push(path);
        if (byCycle) return byCycle(path) as T;
      }
      const answer = await whoop.get<{ records: Recovery[] }>(path);
      if (path.startsWith("/v2/recovery"))
        answer.records = answer.records.filter((record) => !hidden.includes(record.cycle_id));
      return answer as T;
    };
    return { client: { get }, asked };
  }

  it("asks for it by its cycle", async () => {
    const expected = await getToday(createFakeWhoop(regularWorld()), GOLDEN_NOW);
    const { client, asked } = withoutOnPage(regularWorld(), [-5000]);

    const today = await getToday(client, GOLDEN_NOW);

    expect(asked).toEqual([LATEST]);
    // withoutOnPage drops 1 item from page 1 before direct lookup re-adds it.
    expected.data_quality.sources.recovery!.records_fetched =
      today.data_quality.sources.recovery!.records_fetched;
    expect(today).toEqual(expected);
    expect(today.recovery).not.toBeNull();
  });

  it("does not ask when the page is complete and holds it, and verifies when truncated", async () => {
    const completeWorld = regularWorld();
    completeWorld.recoveries = completeWorld.recoveries.slice(0, 10);
    const complete = withoutOnPage(completeWorld, []);

    await getToday(complete.client, GOLDEN_NOW);
    expect(complete.asked).toEqual([]);

    const truncated = withoutOnPage(regularWorld(), []);
    await getToday(truncated.client, GOLDEN_NOW);
    expect(truncated.asked).toEqual([LATEST]);
  });

  it("takes a 404 as no recovery yet, not as a failure", async () => {
    const world = regularWorld();
    world.recoveries = world.recoveries.filter((record) => record.cycle_id !== -5000);
    const { client, asked } = withoutOnPage(world, []);

    const today = await getToday(client, GOLDEN_NOW);

    expect(asked).toEqual([LATEST]);
    expect(today.recovery).toBeNull();
    expect(today.data_quality.sources.recovery!.status).toBe("missing");
  });

  it("says so when asking fails", async () => {
    const { client } = withoutOnPage(regularWorld(), [-5000], () => {
      throw new WhoopApiError(500, "Internal Server Error", null);
    });

    const today = await getToday(client, GOLDEN_NOW);

    expect(today.recovery).toBeNull();
    expect(today.sleep).not.toBeNull();
    expect(today.data_quality.sources.recovery!.status).toBe("fetch_failed");
    expect(today.summary).toContain("recovery: fetch_failed");
  });

  it("says so too when only an earlier recovery is known", async () => {
    const world = { ...regularWorld(), outages: ["/v2/activity/sleep"] };
    const fake = createFakeWhoop(world);
    const { client } = withoutOnPage(world, [-5000], (path) => {
      if (path === LATEST) throw new WhoopApiError(500, "Internal Server Error", null);
      return fake.get(path);
    });

    const today = await getToday(client, GOLDEN_NOW);

    expect(today.recovery).toBeNull();
    expect(today.last_recorded_night?.recovery).not.toBeNull();
    expect(today.data_quality.sources.recovery!.status).toBe("fetch_failed");
  });

  it("does not show an answer that is not a recovery", async () => {
    const { client } = withoutOnPage(regularWorld(), [-5000], () => ({ cycle_id: -5000 }));

    const today = await getToday(client, GOLDEN_NOW);

    expect(today.recovery).toBeNull();
    expect(today.data_quality.sources.recovery!.status).toBe("invalid");
  });

  it("asks for the open cycle too when no sleep could be read", async () => {
    const world = { ...regularWorld(), outages: ["/v2/activity/sleep"] };
    const expected = await getToday(createFakeWhoop(world), GOLDEN_NOW);
    const { client, asked } = withoutOnPage(world, [-5000]);

    const today = await getToday(client, GOLDEN_NOW);

    expect(asked).toContain(LATEST);
    // withoutOnPage drops 1 item from page 1 before direct lookup re-adds it.
    expected.data_quality.sources.recovery!.records_fetched =
      today.data_quality.sources.recovery!.records_fetched;
    expect(today).toEqual(expected);
    expect(today.last_recorded_night?.recovery).toMatchObject({ score: 71 });
  });

  it("asks for the last recorded night while none has ended today", async () => {
    const world = bandOffWorld();
    const expected = await getToday(createFakeWhoop(world), GOLDEN_NOW);
    const night = expected.last_recorded_night!;
    const cycle = world.sleeps.find((sleep) => sleep.end.startsWith(night.date) && !sleep.nap)!;
    const { client, asked } = withoutOnPage(world, [cycle.cycle_id]);

    const today = await getToday(client, GOLDEN_NOW);

    expect(asked).toContain(`/v2/cycle/${cycle.cycle_id}/recovery`);
    expect(today.last_recorded_night).toEqual(night);
  });

  it("withholds an unconfirmed last_recorded_night recovery when direct lookup fails on truncated history", async () => {
    const world = regularWorld();
    const halfPastMidnight = new Date("2026-04-15T22:30:00.000Z");
    const { client } = withoutOnPage(world, [], (path) => {
      if (path === LATEST) throw new WhoopApiError(500, "Internal Server Error", null);
      return createFakeWhoop(world).get(path);
    });

    const today = await getToday(client, halfPastMidnight);

    expect(today.recovery).toBeNull();
    expect(today.last_recorded_night?.recovery).toBeNull();
    expect(today.last_recorded_night?.recovery_status).toBe("fetch_failed");
    expect(today.summary).toContain("recovery: not all of the history could be read");
  });

  it("does not ask one by one while recoveries cannot be read at all", async () => {
    const { client, asked } = withoutOnPage({ ...regularWorld(), outages: ["/v2/recovery"] }, []);

    const today = await getToday(client, GOLDEN_NOW);

    expect(asked).toEqual([]);
    expect(today.data_quality.sources.recovery!.status).toBe("fetch_failed");
  });
});
