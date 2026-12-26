/**
 * The rules every analytical tool shares: which local days a request means,
 * which records belong to a day, and what is said when some are missing.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { WhoopClient } from "../../src/api/client.js";
import {
  averageOf,
  daysInRange,
  evidence,
  lastDays,
  loadDayHistory,
  pointsOf,
  workoutsInRange,
  type DayHistory,
  type DayRange,
  type DaySource,
  type HistoryDay,
  type HistoryRequest,
} from "../../src/tools/day-history.js";
import { addDays } from "../../src/tools/analytics-utils.js";
import { byMainSleep, type SleepRecord } from "../../src/tools/daily-rows.js";
import { resolveDateExpression } from "../../src/tools/date-utils.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import {
  bandOffWorld,
  dailyNapsWorld,
  emptyWorld,
  farEastWorld,
  GOLDEN_NOW,
  lateShiftWorld,
  outageWorld,
  regularWorld,
  secondSleepWorld,
} from "../helpers/golden-worlds.js";

const ALL: DaySource[] = ["recovery", "workout"];

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function history(
  world: WhoopWorld,
  { days = 7, now = GOLDEN_NOW }: { days?: number; now?: Date } = {}
): Promise<DayHistory> {
  vi.setSystemTime(now);
  return loadDayHistory(
    createFakeWhoop(world),
    { rangeFor: (localNow) => lastDays(localNow, days), sources: ALL },
    now
  );
}

/** Date, recovery and strain of each day, enough to see values on a wrong day. */
function outline(loaded: DayHistory): unknown[] {
  return daysInRange(loaded).map(({ date, values }) => [
    date,
    values.recovery_score,
    values.day_strain,
  ]);
}

describe("the day a cycle belongs to", () => {
  it("is the local day its main sleep ended, east of UTC too", async () => {
    expect(outline(await history(farEastWorld(), { days: 3 }))).toEqual([
      ["2026-04-15", 71, 2.3517],
      ["2026-04-14", 64, 8.0731],
      ["2026-04-13", 38, 14.6619],
    ]);
  });

  it("stays the wake day when someone sleeps from noon to evening", async () => {
    expect(outline(await history(lateShiftWorld(), { days: 3 }))).toEqual([
      ["2026-04-14", 71, 2.3517],
      ["2026-04-13", 64, 8.0731],
    ]);
  });

  it("falls back to the start of the cycle only when its sleep is unknown", async () => {
    const loaded = await history(outageWorld("/v2/activity/sleep"), { days: 2 });

    expect(outline(loaded)).toEqual([
      ["2026-04-15", 71, 2.3517],
      ["2026-04-14", 64, 8.0731],
    ]);
  });

  it("is no later than the day its recovery was written when the sleep is unknown", async () => {
    // The sleep ended at 20:30 on the 14th; twelve hours after its start is already the 15th.
    const world = { ...lateShiftWorld(), outages: ["/v2/activity/sleep"] };

    expect(outline(await history(world, { days: 3 }))).toEqual([
      ["2026-04-14", 71, 2.3517],
      ["2026-04-13", 64, 8.0731],
    ]);
  });

  it("is not moved by a recovery that was written days later", async () => {
    const world = outageWorld("/v2/activity/sleep");
    world.recoveries[1]!.created_at = "2026-04-15T10:00:00.000Z";

    expect(outline(await history(world, { days: 2 }))[1]).toEqual(["2026-04-14", 64, 8.0731]);
  });

  it("is told by the longest sleep when a day holds two cycles", async () => {
    const loaded = await history(secondSleepWorld(), { days: 2 });

    expect(outline(loaded)).toEqual([
      ["2026-04-15", 71, 2.3517],
      ["2026-04-14", 64, 8.0731],
    ]);
    const { data_quality } = evidence(loaded, "test-1");
    expect(data_quality.sources.cycle?.exclusions.second_cycle_same_day).toBe(1);
  });

  describe("when WHOOP opened two cycles on it", () => {
    /** The night of the 14th in this state, and four hours of the afternoon with a score. */
    function nightInState(score_state: "PENDING_SCORE" | "UNSCORABLE"): WhoopWorld {
      const world = secondSleepWorld();
      const night = world.sleeps.find((sleep) => sleep.cycle_id === -5001)!;
      Object.assign(night, { score_state, score: null });
      return world;
    }
    const the14th = (loaded: DayHistory): HistoryDay | undefined =>
      daysInRange(loaded).find((day) => day.date === "2026-04-14");

    it("waits for the longer sleep while WHOOP is still scoring it", async () => {
      const loaded = await history(nightInState("PENDING_SCORE"), { days: 2 });

      expect(the14th(loaded)?.values).toMatchObject({
        cycle_id: -5001,
        asleep_hours: null,
        sleep_need_hours: null,
        day_strain: 8.0731,
      });
      expect(evidence(loaded, "test-1").data_quality.sources).toMatchObject({
        cycle: { exclusions: { second_cycle_same_day: 1 } },
        sleep: { records_used: 1, exclusions: { pending: 1 } },
      });
    });

    it("is told by the scored sleep when WHOOP will never score the longer one", async () => {
      const loaded = await history(nightInState("UNSCORABLE"), { days: 2 });

      expect(the14th(loaded)?.values).toMatchObject({ cycle_id: -4999, asleep_hours: 3.77 });
    });

    it("is not held up by a shorter sleep that waits for its score", async () => {
      const world = secondSleepWorld();
      const afternoon = world.sleeps.find((sleep) => sleep.cycle_id === -4999)!;
      Object.assign(afternoon, { score_state: "PENDING_SCORE", score: null });

      expect(the14th(await history(world, { days: 2 }))?.values).toMatchObject({
        cycle_id: -5001,
        asleep_hours: 6.88,
      });
    });

    // Without its sleep the cycle of the afternoon counts for the 15th, as does the next night.
    it.each([
      ["by the one whose sleep is known", [-4999], 7.23],
      ["by the later one when neither sleep is known", [-4999, -5000], null],
    ])("is told %s", async (_, unknown, asleep_hours) => {
      const world = secondSleepWorld();
      world.sleeps = world.sleeps.filter((sleep) => !unknown.includes(sleep.cycle_id));

      const loaded = await history(world, { days: 2 });

      expect(loaded.days.map((day) => [day.date, day.cycleId]).slice(0, 3)).toEqual([
        ["2026-04-15", -5000],
        ["2026-04-15", -4999],
        ["2026-04-14", -5001],
      ]);
      const [today, yesterday] = daysInRange(loaded);
      expect(today?.values).toMatchObject({ cycle_id: -5000, asleep_hours });
      expect(yesterday?.values).toMatchObject({ cycle_id: -5001, asleep_hours: 6.88 });
    });

    it("measures sleeps by their length, as within one cycle", async () => {
      const world = secondSleepWorld();
      const night = world.sleeps.find((sleep) => sleep.cycle_id === -5001)!;
      // Six hours of it awake: less sleep than in the afternoon, but still the night.
      Object.assign(night.score!.stage_summary, {
        total_light_sleep_time_milli: 3_600_000,
        total_slow_wave_sleep_time_milli: 0,
        total_rem_sleep_time_milli: 0,
      });

      expect(the14th(await history(world, { days: 2 }))?.values).toMatchObject({
        cycle_id: -5001,
        asleep_hours: 1,
      });
    });
  });
});

describe("the records of a day", () => {
  it.each([
    ["before", 1],
    ["after", 2],
  ])("come once, in the later version, when an older one is listed %s it", async (_, place) => {
    const world = regularWorld();
    const older = structuredClone(world.cycles[1]!);
    older.updated_at = older.created_at;
    older.score!.strain = 1;
    world.cycles.splice(place, 0, older);

    const loaded = await history(world, { days: 2 });

    expect(loaded.days.filter((day) => day.date === "2026-04-14")).toHaveLength(1);
    expect(outline(loaded)[1]).toEqual(["2026-04-14", 64, 8.0731]);
  });

  it("keep sleep and recovery when the cycle record itself is broken", async () => {
    const world = regularWorld();
    world.cycles[1]!.score!.strain = -1;

    const [, yesterday] = daysInRange(await history(world, { days: 2 }));

    expect(yesterday?.values).toMatchObject({
      date: "2026-04-14",
      cycle_id: -5001,
      cycle_complete: null,
      recovery_score: 64,
      asleep_hours: 6.88,
      day_strain: null,
      steps: null,
    });
  });

  it("keep the recovery WHOOP ties to the shorter part of a split night", async () => {
    const world = regularWorld();
    const whole = world.sleeps[1]!;
    const awakening = new Date(Date.parse(whole.start) + 2 * 3_600_000).toISOString();
    world.sleeps.push({ ...structuredClone(whole), id: "second-part", start: awakening });
    whole.end = awakening;

    expect(outline(await history(world, { days: 2 }))[1]).toEqual(["2026-04-14", 64, 8.0731]);
  });

  /** Yesterday's night in two parts: seven hours without a score, then a scored hour and a half. */
  function brokenNight(state: "UNSCORABLE" | "PENDING_SCORE"): WhoopWorld {
    const world = regularWorld();
    const whole = world.sleeps[1]!;
    const again = new Date(Date.parse(whole.end) - 1.5 * 3_600_000).toISOString();
    const short = { ...structuredClone(whole), id: "short-part", start: again };
    Object.assign(short.score!.stage_summary, {
      total_light_sleep_time_milli: 45 * 60_000,
      total_slow_wave_sleep_time_milli: 15 * 60_000,
      total_rem_sleep_time_milli: 15 * 60_000,
    });
    world.sleeps.push(short);
    Object.assign(whole, { end: again, score_state: state, score: null });
    return world;
  }

  it("are of the longest sleep WHOOP could score, not of one it never will", async () => {
    const [, yesterday] = daysInRange(await history(brokenNight("UNSCORABLE"), { days: 2 }));

    expect(yesterday?.sleep?.id).toBe("short-part");
    expect(yesterday?.values.asleep_hours).toBe(1.25);
    expect(yesterday?.values.recovery_score).toBe(64);
  });

  it("wait for the longest sleep while WHOOP is still scoring it", async () => {
    const loaded = await history(brokenNight("PENDING_SCORE"), { days: 2 });

    // The short part would pass for the whole night, and the rest for sleep debt.
    expect(daysInRange(loaded)[1]?.values.asleep_hours).toBeNull();
    expect(evidence(loaded, "test-1").data_quality.sources.sleep).toMatchObject({
      records_used: 1,
      exclusions: { pending: 1 },
    });
  });

  it("do not include a recovery without its sleep when all sleeps were read", async () => {
    const world = regularWorld();
    // Recoveries are found by their sleep, so it has to exist somewhere: as a nap.
    world.sleeps[1]!.nap = true;

    expect(outline(await history(world, { days: 2 }))[1]).toEqual(["2026-04-14", null, 8.0731]);
  });

  it("do not include a recovery whose sleep belongs to no cycle that was read", async () => {
    const world = regularWorld();
    world.recoveries[1]!.sleep_id = world.sleeps[2]!.id;

    expect(outline(await history(world, { days: 2 }))[1]).toEqual(["2026-04-14", null, 8.0731]);
  });
});

describe("records from the future", () => {
  const TOMORROW = "2026-04-16T06:00:00.000Z";

  it("do not close a cycle before its end has come", async () => {
    const world = regularWorld();
    world.cycles[0]!.end = TOMORROW;

    const days = daysInRange(await history(world, { days: 2 }));

    expect(days[0]?.values.cycle_complete).toBe(false);
    expect(pointsOf(days, "steps")).toEqual([{ date: "2026-04-14", value: 7288 }]);
  });

  it("are left out and counted, whichever collection they are in", async () => {
    const world = regularWorld();
    const [cycle, sleep, workout] = [world.cycles[0]!, world.sleeps[0]!, world.workouts[0]!];
    const ahead = { start: "2026-04-15T12:00:00.000Z", end: TOMORROW };
    world.cycles.push({ ...cycle, id: 7001, start: TOMORROW, end: null });
    world.sleeps.push({ ...sleep, id: "ahead", cycle_id: 7001, ...ahead });
    world.workouts.push({ ...workout, id: "ahead", ...ahead });
    // The live API keeps such records to itself, so the request must not filter them here.
    const client: WhoopClient = {
      get: async <T>(path: string): Promise<T> => {
        vi.setSystemTime(Date.parse(TOMORROW) + 60_000);
        const wide = path.replace(/end=[^&]*/, `end=${encodeURIComponent("2026-04-17T00:00:00Z")}`);
        return createFakeWhoop(world).get<T>(wide);
      },
    };

    const loaded = await loadDayHistory(
      client,
      { rangeFor: (localNow) => lastDays(localNow, 2), sources: ALL },
      GOLDEN_NOW
    );
    const expected = await history(regularWorld(), { days: 2 });

    expect(outline(loaded)).toEqual(outline(expected));
    expect(workoutsInRange(loaded)).toEqual(workoutsInRange(expected));
    for (const source of ["cycle", "sleep", "workout"] as const)
      expect(loaded.sources[source]?.exclusions, source).toEqual({ future: 1 });
  });

  it("are left out when they are recoveries, and counted", async () => {
    const world = regularWorld();
    world.recoveries[0]!.created_at = TOMORROW;
    world.recoveries[0]!.updated_at = TOMORROW;

    const loaded = await history(world, { days: 2 });

    expect(outline(loaded)).toEqual([
      ["2026-04-15", null, 2.3517],
      ["2026-04-14", 64, 8.0731],
    ]);
    expect(loaded.sources.recovery?.exclusions).toEqual({ future: 1 });
  });

  it("do not replace the version of a record that holds now", async () => {
    const world = regularWorld();
    const ahead = <T extends { updated_at: string }>(record: T, changed: Partial<T>): T => ({
      ...structuredClone(record),
      ...changed,
      updated_at: TOMORROW,
    });
    const [cycle, sleep, recovery, workout] = [
      world.cycles[1]!,
      world.sleeps[1]!,
      world.recoveries[1]!,
      world.workouts[0]!,
    ];
    world.cycles.push(ahead(cycle, { score: { ...cycle.score!, strain: 20 } }));
    world.sleeps.push(ahead(sleep, { score_state: "UNSCORABLE", score: null }));
    world.recoveries.push(ahead(recovery, { score: { ...recovery.score!, recovery_score: 1 } }));
    world.workouts.push(ahead(workout, { sport_name: "later" }));

    const loaded = await history(world, { days: 2 });
    const expected = await history(regularWorld(), { days: 2 });

    expect(daysInRange(loaded)).toEqual(daysInRange(expected));
    expect(workoutsInRange(loaded)).toEqual(workoutsInRange(expected));
    for (const source of ["cycle", "sleep", "recovery", "workout"] as const)
      expect(loaded.sources[source]?.exclusions, source).toEqual({ future: 1 });
  });

  it("are not seen in a record written while the clocks differ by a minute", async () => {
    const world = regularWorld();
    const aMinuteAhead = new Date(GOLDEN_NOW.getTime() + 60_000).toISOString();
    world.cycles[0]!.updated_at = aMinuteAhead;
    world.recoveries[0]!.created_at = aMinuteAhead;
    world.recoveries[0]!.updated_at = aMinuteAhead;

    expect(outline(await history(world, { days: 1 }))).toEqual([["2026-04-15", 71, 2.3517]]);
  });
});

describe("intervals that cannot be", () => {
  /** The time between start and end of the second latest night, day and workout. */
  type Broken = (record: { start: string; end?: string | null }) => void;
  const NONE: Broken = (record) => {
    record.end = record.start;
  };
  const NEGATIVE: Broken = (record) => {
    record.end = new Date(Date.parse(record.start) - 3_600_000).toISOString();
  };

  it.each([
    ["no time", NONE],
    ["negative time", NEGATIVE],
  ])("are left out and counted as invalid: %s", async (_, breakInterval) => {
    const world = regularWorld();
    breakInterval(world.cycles[1]!);
    breakInterval(world.sleeps[1]!);
    breakInterval(world.workouts[0]!);

    const loaded = await history(world, { days: 7 });

    for (const source of ["cycle", "sleep", "workout"] as const)
      expect(loaded.sources[source], source).toMatchObject({
        status: "available",
        exclusions: { invalid: 1 },
      });
    expect(outline(loaded).slice(0, 3)).toEqual([
      ["2026-04-15", 71, 2.3517],
      ["2026-04-13", 38, 14.6619],
      ["2026-04-12", 82, 5.4402],
    ]);
    expect(evidence(loaded, "test-1").warnings).toEqual(
      ["cycle", "sleep", "workout"].map(
        (source) => `${source}: 1 record did not match WHOOP's documented format and was left out.`
      )
    );
  });

  it("leave the recovery of a night whose sleep is one of them", async () => {
    const world = regularWorld();
    NONE(world.sleeps[1]!);

    const loaded = await history(world, { days: 2 });

    expect(outline(loaded)[1]).toEqual(["2026-04-14", 64, 8.0731]);
    expect(daysInRange(loaded)[1]?.values).toMatchObject({ asleep_hours: null, naps: null });
  });
});

describe("averages and trends", () => {
  it("leave out strain and steps of the open cycle, but not its sleep and recovery", async () => {
    const days = daysInRange(await history(regularWorld(), { days: 2 }));

    expect(pointsOf(days, "day_strain")).toEqual([{ date: "2026-04-14", value: 8.0731 }]);
    expect(pointsOf(days, "steps")).toEqual([{ date: "2026-04-14", value: 7288 }]);
    // Oldest first, as a trend reads them.
    expect(pointsOf(days, "recovery_score")).toEqual([
      { date: "2026-04-14", value: 64 },
      { date: "2026-04-15", value: 71 },
    ]);
    expect(averageOf(days, "asleep_hours")).toBeCloseTo((7.23 + 6.88) / 2);
  });

  it("have no average without a value", async () => {
    expect(averageOf(daysInRange(await history(emptyWorld())), "asleep_hours")).toBeNull();
  });

  it("find every night of 90 days when each day has a nap as well", async () => {
    const days = daysInRange(await history(dailyNapsWorld(), { days: 90 }));

    expect(pointsOf(days, "asleep_hours")).toHaveLength(90);
  });
});

describe("today", () => {
  // 19:30 UTC on Sunday is 05:30 on Monday in Sydney: a new day and a new week.
  const SYDNEY_MONDAY = new Date("2026-04-12T19:30:00.000Z");

  it("follows the offset of the latest record, not UTC", async () => {
    const loaded = await history(farEastWorld(), { days: 1, now: SYDNEY_MONDAY });

    expect(loaded.today).toBe("2026-04-13");
    expect(loaded.range).toEqual({ start: "2026-04-13", end: "2026-04-13" });
  });

  // Monday 05:00 UTC is still Sunday evening on Hawaii.
  const HAWAII_SUNDAY = new Date("2026-04-13T05:00:00.000Z");

  it.each([
    ["last week", "+10:00", SYDNEY_MONDAY],
    ["this week", "-10:00", HAWAII_SUNDAY],
  ])("decides which seven days %s means at %s", async (expression, offset, now) => {
    vi.setSystemTime(now);
    const world = farEastWorld();
    for (const record of [...world.cycles, ...world.sleeps]) record.timezone_offset = offset;

    const loaded = await loadDayHistory(
      createFakeWhoop(world),
      {
        rangeFor: (localNow) => {
          const start = resolveDateExpression(expression, localNow).start.slice(0, 10);
          return { start, end: addDays(start, 6) };
        },
      },
      now
    );

    expect(loaded.range).toEqual({ start: "2026-04-06", end: "2026-04-12" });
    expect(daysInRange(loaded)).toHaveLength(7);
  });

  describe("in a journey", () => {
    // 23:30 UTC on the 15th is the 16th in Madrid, where the open cycle began.
    const LATE = new Date("2026-04-15T23:30:00.000Z");
    const NEW_YORK = "-04:00";

    it("follows a sleep recorded after the cycle began", async () => {
      const world = regularWorld();
      world.sleeps[0]!.timezone_offset = NEW_YORK;

      expect((await history(world, { now: LATE })).today).toBe("2026-04-15");
    });

    it("follows a workout recorded after both", async () => {
      const world = regularWorld();
      const workout = structuredClone(world.workouts[0]!);
      Object.assign(workout, {
        id: "00000000-0000-4000-8000-000000009001",
        start: "2026-04-15T18:00:00.000Z",
        end: "2026-04-15T19:00:00.000Z",
        timezone_offset: NEW_YORK,
      });
      world.workouts.unshift(workout);

      expect((await history(world, { now: LATE })).today).toBe("2026-04-15");
    });

    it("does not return to the offset of an older sleep once a new cycle began", async () => {
      const world = regularWorld();
      world.sleeps[0]!.timezone_offset = NEW_YORK;
      world.cycles[0]!.end = "2026-04-15T21:00:00.000Z";
      world.cycles.unshift({
        ...world.cycles[0]!,
        id: 6_000,
        start: "2026-04-15T21:00:00.000Z",
        end: null,
      });

      expect((await history(world, { now: LATE })).today).toBe("2026-04-16");
    });
  });

  it("is a UTC day while an account has no records", async () => {
    expect((await history(emptyWorld())).today).toBe("2026-04-15");
  });
});

describe("workouts", () => {
  it("belong to the cycle they started in, otherwise to their own local day", async () => {
    const world = regularWorld();
    const loaded = await history(world, { days: 2 });
    const dates = workoutsInRange(loaded).map((workout) => workout.start.slice(0, 10));
    expect(dates).toEqual(["2026-04-14"]);

    const withoutCycles = await history({ ...world, outages: ["/v2/cycle"] }, { days: 2 });
    expect(workoutsInRange(withoutCycles)).toHaveLength(1);
  });

  it("come once, in the later version", async () => {
    const world = regularWorld();
    const latest = world.workouts[0]!;
    const older = { ...latest, updated_at: latest.created_at, sport_name: "activity" };
    world.workouts.splice(1, 0, older);

    const workouts = workoutsInRange(await history(world, { days: 2 }));

    expect(workouts.map((workout) => workout.sport_name)).toEqual([latest.sport_name]);
  });

  it("after midnight still count for the day that is not over", async () => {
    const world = regularWorld();
    const late = structuredClone(world.workouts[0]!);
    // Yesterday's cycle ends at 23:50 local; make it end at 02:00 and train at 00:30.
    world.cycles[1]!.end = "2026-04-15T00:00:00.000Z";
    world.cycles[0]!.start = "2026-04-15T00:00:00.000Z";
    Object.assign(late, {
      id: "late",
      start: "2026-04-14T22:30:00.000Z",
      end: "2026-04-14T23:00:00.000Z",
    });
    world.workouts = [late];

    expect(workoutsInRange(await history(world, { days: 1 }))).toEqual([]);
    expect(workoutsInRange(await history(world, { days: 2 }))).toHaveLength(1);
  });
});

describe("missing data", () => {
  it("is said in plain words, without WHOOP's own error text", async () => {
    const loaded = await history(outageWorld("/v2/activity/sleep", "/v2/activity/workout"));

    const { warnings, data_quality } = evidence(loaded, "test-1");

    expect(warnings).toEqual([
      "sleep: the WHOOP request failed, so its values are missing.",
      "workout: the WHOOP request failed, so its values are missing.",
    ]);
    expect(data_quality.sources.sleep?.status).toBe("fetch_failed");
  });

  it("is counted anew each time it is asked about", async () => {
    const loaded = await history(regularWorld());
    const first = JSON.stringify(evidence(loaded, "test-1"));

    expect(JSON.stringify(evidence(loaded, "test-1"))).toBe(first);
  });

  it("names records that broke the contract and history that was cut", async () => {
    const world = regularWorld();
    world.cycles[1]!.score!.strain = -1;
    const whole = createFakeWhoop(world);
    // A cursor that never moves on: the server must notice and say so.
    const client: WhoopClient = {
      get: async <T>(path: string): Promise<T> => {
        const page = await whole.get<Record<string, unknown>>(path.replace(/&nextToken=.*/, ""));
        return (path.startsWith("/v2/recovery") ? { ...page, next_token: "x" } : page) as T;
      },
    };

    const loaded = await loadDayHistory(
      client,
      { rangeFor: (localNow) => lastDays(localNow, 7), sources: ["recovery"] },
      GOLDEN_NOW
    );

    expect(evidence(loaded, "test-1").warnings).toEqual([
      "cycle: 1 record did not match WHOOP's documented format and was left out.",
      "recovery: not all of the history could be read, so days may be missing.",
    ]);
  });

  it("is not claimed when everything was read", async () => {
    const { warnings, data_quality } = evidence(await history(regularWorld()), "test-1");

    expect(warnings).toBeUndefined();
    expect(data_quality).toMatchObject({
      requested_period: { start: "2026-04-09", end: "2026-04-15" },
      observed_period: { start: "2026-04-09", end: "2026-04-15" },
      method_version: "test-1",
      sources: {
        cycle: { status: "available", records_used: 6, exclusions: { open_cycle: 1 } },
        sleep: { status: "available", records_used: 7 },
        recovery: { status: "available", records_used: 7 },
        workout: { status: "available", records_used: 5 },
      },
    });
  });

  it("still allows an answer without cycles, from the sleeps", async () => {
    const loaded = await history(outageWorld("/v2/cycle"), { days: 2 });

    expect(outline(loaded)).toEqual([
      ["2026-04-15", 71, null],
      ["2026-04-14", 64, null],
    ]);
  });

  it("is an error when nothing can date a day, and the error is WHOOP's own", async () => {
    await expect(history(outageWorld("/v2/cycle", "/v2/activity/sleep"))).rejects.toMatchObject({
      name: "WhoopApiError",
      statusCode: 500,
    });
  });
});

describe("requests", () => {
  it("are not made for days that have not come: the answer says so", async () => {
    const get = vi.fn();

    await expect(
      loadDayHistory(
        { get },
        { rangeFor: () => ({ start: "2026-05-01", end: "2026-05-07" }) },
        GOLDEN_NOW
      )
    ).rejects.toThrow("The period starts on 2026-05-01, which has not come yet.");
    expect(get).not.toHaveBeenCalled();
  });

  it("know that tomorrow in UTC may be today where the person is", async () => {
    const range = { start: "2026-04-16", end: "2026-04-16" };
    const EVENING = new Date("2026-04-15T21:00:00.000Z");
    const ask = (world: WhoopWorld): Promise<DayHistory> =>
      loadDayHistory(createFakeWhoop(world), { rangeFor: () => range }, EVENING);

    expect((await ask(farEastWorld())).today).toBe("2026-04-16");
    await expect(ask(regularWorld())).rejects.toThrow("which has not come yet");
  });

  /** What is asked of WHOOP for some days; whole pages are the ones get_today shares. */
  async function asked(
    request: Partial<HistoryRequest>,
    { world = regularWorld(), now = GOLDEN_NOW }: { world?: WhoopWorld; now?: Date } = {}
  ): Promise<string[]> {
    vi.setSystemTime(now);
    const whoop = createFakeWhoop(world);
    const get = vi.fn((path: string) => whoop.get(path)) as unknown as WhoopClient["get"] & Mock;
    const rangeFor = (localNow: Date): DayRange => lastDays(localNow, 7);
    await loadDayHistory({ get }, { rangeFor, ...request }, now);
    return get.mock.calls
      .map(([path]) => String(path))
      .map((path) => (path.includes("start=") ? path.split("?")[0]! : path))
      .sort();
  }

  it("ask only for the collections a tool needs, and where the person is", async () => {
    expect(await asked({})).toEqual([
      "/v2/activity/sleep",
      "/v2/activity/workout?limit=25",
      "/v2/cycle",
    ]);
    expect(await asked({ sources: ["workout"] })).toEqual([
      "/v2/activity/sleep",
      "/v2/activity/workout",
      "/v2/cycle",
    ]);
  });

  it("ask for the newest pages when the days that were read are after the last record", async () => {
    const world = regularWorld();
    world.cycles[0]!.end = "2026-04-15T21:00:00.000Z";
    const now = new Date("2026-05-20T12:00:00.000Z");

    expect(new Set(await asked({}, { world, now }))).toEqual(
      new Set([
        "/v2/activity/sleep",
        "/v2/activity/sleep?limit=25",
        "/v2/activity/workout?limit=25",
        "/v2/cycle",
        "/v2/cycle?limit=25",
      ])
    );
  });

  it("ask where the person is for a named day that has come only in some places", async () => {
    const today = { start: "2026-04-15", end: "2026-04-15" };
    const yesterday = { start: "2026-04-14", end: "2026-04-14" };
    const now = new Date("2026-04-15T09:00:00.000Z");

    expect(await asked({ rangeFor: () => today }, { now })).toContain(
      "/v2/activity/workout?limit=25"
    );
    expect(await asked({ rangeFor: () => yesterday }, { now })).toEqual([
      "/v2/activity/sleep",
      "/v2/cycle",
    ]);
  });

  it("ask for recoveries unasked only to date the cycles whose sleep is unknown", async () => {
    const asked = async (world: WhoopWorld): Promise<[string[], DayHistory]> => {
      const paths: string[] = [];
      const whoop = createFakeWhoop(world);
      const client: WhoopClient = {
        get: <T>(path: string): Promise<T> => {
          paths.push(path.split("?")[0]!);
          return whoop.get<T>(path);
        },
      };
      const loaded = await loadDayHistory(
        client,
        { rangeFor: (localNow) => lastDays(localNow, 3) },
        GOLDEN_NOW
      );
      return [paths, loaded];
    };

    const [whole] = await asked(lateShiftWorld());
    const [partial, loaded] = await asked({
      ...lateShiftWorld(),
      outages: ["/v2/activity/sleep"],
    });

    expect(whole).not.toContain("/v2/recovery");
    expect(partial.filter((path) => path === "/v2/recovery")).toHaveLength(1);
    expect(daysInRange(loaded).map(({ date }) => date)).toEqual(["2026-04-14", "2026-04-13"]);
    // Nobody asked for them, so they are neither shown nor counted.
    expect(Object.keys(loaded.sources)).toEqual(["cycle", "sleep"]);
  });

  it("do not ask where the person is for a period that means the same days everywhere", async () => {
    const range = { start: "2026-03-02", end: "2026-03-08" };

    expect(await asked({ rangeFor: () => range })).toEqual(["/v2/activity/sleep", "/v2/cycle"]);
  });

  it("do not count a cycle that stayed open for days as the current one", async () => {
    const loaded = await history(bandOffWorld(), { days: 7 });

    expect(pointsOf(daysInRange(loaded), "day_strain")).toEqual([]);
  });
});

describe("the main sleep of several", () => {
  const night = regularWorld().sleeps[0]!;
  const sleep = (id: string, from: number, to: number, score_state = "SCORED"): SleepRecord =>
    ({
      ...night,
      id,
      score_state,
      start: `2026-04-15T0${from}:00:00.000Z`,
      end: `2026-04-15T0${to}:00:00.000Z`,
    }) as SleepRecord;

  it("is the longest that can have a score, then the one that ended last, then by id", () => {
    const inOrder = [
      sleep("f", 0, 7, "PENDING_SCORE"),
      sleep("e", 2, 8),
      sleep("a", 1, 7),
      sleep("b", 1, 7),
      sleep("c", 0, 9, "UNSCORABLE"),
      undefined,
    ];

    for (let turn = 0; turn < inOrder.length; turn++) {
      const turned = [...inOrder.slice(turn), ...inOrder.slice(0, turn)];
      for (const listed of [turned, [...turned].reverse()]) {
        // sort() keeps undefined at the end by itself, so the sleeps are wrapped
        const sorted = listed.map((value) => ({ value }));
        sorted.sort((left, right) => byMainSleep(left.value, right.value));
        expect(sorted.map(({ value }) => value?.id)).toEqual(inOrder.map((value) => value?.id));
      }
    }
  });
});
