/**
 * Invented WHOOP accounts for the golden responses. Nobody's real data: every
 * number comes from the short lists below, so a figure in a golden file can be
 * traced back by hand.
 *
 * Nights are numbered backwards: night 0 is the latest one.
 */

import type { Cycle, Recovery, Sleep, Workout } from "../../src/api/types.js";
import { PROFILE, type WhoopWorld } from "./fake-whoop.js";

/** The moment every golden response is asked for: a Wednesday, 15:00 in Madrid. */
export const GOLDEN_NOW = new Date("2026-04-15T13:00:00.000Z");

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;

/** Where and when someone sleeps. Clock times are minutes after local midnight of the wake day. */
interface Rhythm {
  nights: number;
  /** Local date of the latest awakening. */
  lastWakeDay: string;
  /** Negative when they fall asleep the evening before. */
  asleepAt: number;
  awakeAt: number;
  /** Minutes by which each night starts earlier than the one before. */
  earlierEachNight?: number;
  offsetOn: (day: string) => string;
}

/** Everything WHOOP recorded for one night and the day after it. */
interface Night {
  cycle: Cycle;
  sleep: Sleep;
  recovery: Recovery;
}

// Lists of different lengths, so no two nights of a month look the same.
const BEDTIME_SHIFT = [0, 25, -20, 50, 10, -35, 70];
const WAKE_SHIFT = [0, 15, -25, 40, 5];
const RECOVERY = [71, 64, 38, 82, 55, 90, 29, 67, 76, 47, 85];
const HRV = [58.4021, 52.7718, 41.0593, 66.3127, 49.8804, 71.2456, 36.5179, 60.0382, 55.6613];
const RESTING_HR = [51, 53, 58, 48, 55, 47, 61, 52];
const SPO2 = [96.125, 95.5, 94.875, 97, 95.8333, 96.6667, 93.25];
const SKIN_TEMP = [33.4125, 33.8667, 34.2, 33.1, 33.6333];
const RESPIRATORY = [15.8203, 16.1133, 16.5527, 15.3809, 15.9668, 16.2598];
const PERFORMANCE = [88, 79, 63, 94, 81, 70, 97, 85];
const EFFICIENCY = [94.3125, 91.7708, 88.4583, 96.0417, 92.625];
const CONSISTENCY = [74, 69, 58, 81, 77, 62, 71];
const DISTURBANCES = [9, 12, 17, 6, 11, 8];
const STRAIN = [11.2458, 8.0731, 14.6619, 5.4402, 12.9187, 9.7753, 16.3304, 7.1126, 10.5891];
const KILOJOULE = [9120.55, 8433.2, 10874.9, 7650.125, 9988.4, 8821.75, 11930.6];
const STEPS = [10412, 7288, 14903, 4120, 11876, 8650, 17231, 6045];

function pick(values: number[], night: number): number {
  return values[night % values.length]!;
}

function uuid(kind: number, night: number): string {
  return `00000000-0000-4000-8000-${String(kind * 1_000 + night).padStart(12, "0")}`;
}

/** WHOOP switched to negative cycle ids at some point; the latest five have them. */
function cycleId(night: number): number {
  return night < 5 ? -(5_000 + night) : 5_000 + night;
}

function offsetMinutes(offset: string): number {
  const minutes = Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6));
  return offset.startsWith("-") ? -minutes : minutes;
}

function instant(day: string, localMinutes: number, offset: string): string {
  const utcMinutes = localMinutes - offsetMinutes(offset);
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + utcMinutes * MINUTE).toISOString();
}

function later(timestamp: string, milliseconds: number): string {
  return new Date(Date.parse(timestamp) + milliseconds).toISOString();
}

/** Split the time in bed into stages that add up to it exactly. */
function stages(inBed: number, night: number): NonNullable<Sleep["score"]>["stage_summary"] {
  const awake = Math.round(inBed * (1 - pick(EFFICIENCY, night) / 100));
  const deep = Math.round(inBed * 0.19);
  const rem = Math.round(inBed * 0.22);
  return {
    total_in_bed_time_milli: inBed,
    total_awake_time_milli: awake,
    total_no_data_time_milli: 0,
    total_light_sleep_time_milli: inBed - awake - deep - rem,
    total_slow_wave_sleep_time_milli: deep,
    total_rem_sleep_time_milli: rem,
    sleep_cycle_count: 3 + (night % 3),
    disturbance_count: pick(DISTURBANCES, night),
  };
}

function buildSleep(rhythm: Rhythm, night: number): Sleep {
  const wakeDay = later(`${rhythm.lastWakeDay}T00:00:00.000Z`, -night * DAY).slice(0, 10);
  const offset = rhythm.offsetOn(wakeDay);
  const drift = (rhythm.nights - night) * (rhythm.earlierEachNight ?? 0);
  const start = instant(wakeDay, rhythm.asleepAt + pick(BEDTIME_SHIFT, night) - drift, offset);
  const end = instant(wakeDay, rhythm.awakeAt + pick(WAKE_SHIFT, night), offset);
  return {
    id: uuid(1, night),
    cycle_id: cycleId(night),
    user_id: PROFILE.user_id,
    created_at: later(end, 6 * MINUTE),
    updated_at: later(end, 8 * MINUTE),
    start,
    end,
    timezone_offset: offset,
    nap: false,
    score_state: "SCORED",
    score: {
      stage_summary: stages(Date.parse(end) - Date.parse(start), night),
      sleep_needed: {
        baseline_milli: 7.75 * HOUR,
        need_from_sleep_debt_milli: (night % 4) * 15 * MINUTE,
        need_from_recent_strain_milli: (night % 3) * 6 * MINUTE,
        need_from_recent_nap_milli: 0,
      },
      respiratory_rate: pick(RESPIRATORY, night),
      sleep_performance_percentage: pick(PERFORMANCE, night),
      sleep_consistency_percentage: pick(CONSISTENCY, night),
      sleep_efficiency_percentage: pick(EFFICIENCY, night),
    },
  };
}

function buildNight(rhythm: Rhythm, night: number): Night {
  const sleep = buildSleep(rhythm, night);
  const recovery: Recovery = {
    cycle_id: sleep.cycle_id,
    sleep_id: sleep.id,
    user_id: sleep.user_id,
    created_at: later(sleep.end, 7 * MINUTE),
    updated_at: later(sleep.end, 8 * MINUTE),
    score_state: "SCORED",
    score: {
      user_calibrating: false,
      recovery_score: pick(RECOVERY, night),
      resting_heart_rate: pick(RESTING_HR, night),
      hrv_rmssd_milli: pick(HRV, night),
      spo2_percentage: pick(SPO2, night),
      skin_temp_celsius: pick(SKIN_TEMP, night),
    },
  };
  // A cycle runs from falling asleep to falling asleep again. The latest one
  // is still open and holds only the strain and steps collected so far.
  const open = night === 0;
  const cycle: Cycle = {
    id: sleep.cycle_id,
    user_id: sleep.user_id,
    created_at: sleep.created_at,
    updated_at: later(sleep.end, 5 * HOUR),
    start: sleep.start,
    end: open ? null : buildSleep(rhythm, night - 1).start,
    timezone_offset: sleep.timezone_offset,
    score_state: "SCORED",
    score: {
      strain: open ? 2.3517 : pick(STRAIN, night),
      kilojoule: open ? 3105.4 : pick(KILOJOULE, night),
      average_heart_rate: 62 + (night % 6),
      max_heart_rate: 128 + (night % 9) * 5,
    },
    step_count: open ? 1893 : pick(STEPS, night),
  };
  return { cycle, sleep, recovery };
}

function buildNights(rhythm: Rhythm): Night[] {
  return Array.from({ length: rhythm.nights }, (_, night) => buildNight(rhythm, night));
}

function toWorld(nights: Night[], extra: Partial<WhoopWorld> = {}): WhoopWorld {
  return {
    cycles: nights.map((night) => night.cycle),
    sleeps: nights.map((night) => night.sleep),
    recoveries: nights.map((night) => night.recovery),
    workouts: [],
    ...extra,
  };
}

/** Half an hour of daytime sleep, eight hours after waking. */
function napAfter({ sleep }: Night, night: number): Sleep {
  const start = later(sleep.end, 8 * HOUR);
  const inBed = 35 * MINUTE;
  const end = later(start, inBed);
  return {
    ...sleep,
    id: uuid(2, night),
    created_at: later(end, 6 * MINUTE),
    updated_at: later(end, 8 * MINUTE),
    start,
    end,
    nap: true,
    score: { ...sleep.score!, stage_summary: stages(inBed, night) },
  };
}

/** Walking is recorded with distance, strength training with null distance. */
function workoutAfter(
  { sleep }: Night,
  night: number,
  sport: "walking" | "weightlifting"
): Workout {
  const strength = sport === "weightlifting";
  const start = later(sleep.end, (strength ? 10 : 4) * HOUR);
  const end = later(start, (strength ? 55 : 40 + (night % 4) * 10) * MINUTE);
  const zoneTotal = Date.parse(end) - Date.parse(start);
  return {
    id: uuid(strength ? 4 : 3, night),
    user_id: sleep.user_id,
    created_at: later(end, 2 * MINUTE),
    updated_at: later(end, 3 * MINUTE),
    start,
    end,
    timezone_offset: sleep.timezone_offset,
    sport_name: sport,
    sport_id: strength ? 45 : 63,
    score_state: "SCORED",
    score: {
      strain: strength ? 8.4163 : 4.2051 + (night % 4) * 0.75,
      average_heart_rate: strength ? 112 : 98,
      max_heart_rate: strength ? 158 : 127,
      kilojoule: strength ? 1350.5 : 720.25 + (night % 4) * 90,
      percent_recorded: strength ? 0.9991 : 1,
      zone_durations: {
        zone_zero_milli: 2 * MINUTE,
        zone_one_milli: zoneTotal - 10 * MINUTE,
        zone_two_milli: 6 * MINUTE,
        zone_three_milli: 2 * MINUTE,
        zone_four_milli: 0,
        zone_five_milli: 0,
      },
      distance_meter: strength ? null : 3150.75,
      altitude_gain_meter: strength ? null : 24.5,
      altitude_change_meter: strength ? null : -1.25,
    },
  };
}

// ---------------------------------------------------------------------------
// Rhythms
// ---------------------------------------------------------------------------

/** Clocks in Madrid moved forward on 29 March 2026. */
const madrid = (day: string): string => (day < "2026-03-29" ? "+01:00" : "+02:00");

/** To bed around midnight, up around 07:30. 45 nights need two pages of 25. */
const REGULAR: Rhythm = {
  nights: 45,
  lastWakeDay: "2026-04-15",
  asleepAt: -10,
  awakeAt: 7.5 * 60,
  offsetOn: madrid,
};

// ---------------------------------------------------------------------------
// Worlds
// ---------------------------------------------------------------------------

/** An ordinary life in Madrid with walks, strength training and naps. */
export function regularWorld(): WhoopWorld {
  const nights = buildNights(REGULAR);
  const on = (first: number, every: number): number[] =>
    nights.map((_, night) => night).filter((night) => night % every === first);
  return toWorld(nights, {
    sleeps: [
      ...nights.map((night) => night.sleep),
      ...[3, 10].map((night) => napAfter(nights[night]!, night)),
    ],
    workouts: [
      ...on(1, 2).map((night) => workoutAfter(nights[night]!, night, "walking")),
      ...on(2, 4).map((night) => workoutAfter(nights[night]!, night, "weightlifting")),
    ],
  });
}

/** Over three months with a nap every day, so every second sleep record is a nap. */
export function dailyNapsWorld(): WhoopWorld {
  const nights = buildNights({ ...REGULAR, nights: 95 });
  return toWorld(nights, {
    sleeps: nights.flatMap((night, n) => [night.sleep, napAfter(night, n)]),
  });
}

/** Sydney: waking at 07:30 there is still the previous evening in UTC. */
export function farEastWorld(): WhoopWorld {
  return toWorld(buildNights({ ...REGULAR, nights: 20, offsetOn: () => "+10:00" }));
}

/** Asleep from about 13:00 to 20:30 after night shifts; today's sleep has only begun. */
export function lateShiftWorld(): WhoopWorld {
  return toWorld(
    buildNights({
      ...REGULAR,
      nights: 20,
      lastWakeDay: "2026-04-14",
      asleepAt: 13 * 60,
      awakeAt: 20.5 * 60,
    })
  );
}

/** Awake, but WHOOP has not scored last night yet. Steps are already counted. */
export function pendingWorld(): WhoopWorld {
  const nights = buildNights({ ...REGULAR, nights: 20 });
  for (const record of Object.values(nights[0]!)) {
    record.score_state = "PENDING_SCORE";
    delete record.score;
  }
  return toWorld(nights);
}

/** Slept again yesterday afternoon, long enough for WHOOP to open a second cycle that day. */
export function secondSleepWorld(): WhoopWorld {
  const nights = buildNights({ ...REGULAR, nights: 20 });
  const afternoon = { ...REGULAR, lastWakeDay: "2026-04-14", asleepAt: 14 * 60, awakeAt: 18 * 60 };
  const again = buildNight(afternoon, 0);
  const ids = { sleep_id: uuid(5, 1), cycle_id: -4_999 };
  Object.assign(again.sleep, { id: ids.sleep_id, cycle_id: ids.cycle_id });
  Object.assign(again.recovery, ids);
  Object.assign(again.cycle, { id: ids.cycle_id, end: nights[0]!.cycle.start, step_count: 2750 });
  again.recovery.score!.recovery_score = 44;
  again.cycle.score!.strain = 4.6102;
  nights[1]!.cycle.end = again.cycle.start;
  return toWorld([...nights, again]);
}

/** The band came off six days ago and the last cycle was never closed. */
export function bandOffWorld(): WhoopWorld {
  return toWorld(buildNights({ ...REGULAR, nights: 20, lastWakeDay: "2026-04-09" }));
}

/**
 * Thirty nights on which every metric moves steadily, so that trends have a
 * direction. All five words occur: respiratory rate climbs, which is worse.
 */
export function steadyChangeWorld(): WhoopWorld {
  const nights = buildNights({ ...REGULAR, nights: 30, asleepAt: 90, earlierEachNight: 6 });
  nights.forEach(({ cycle, sleep, recovery }, night) => {
    const elapsed = nights.length - night;
    Object.assign(recovery.score!, {
      recovery_score: 40 + elapsed,
      hrv_rmssd_milli: 42.5 + elapsed * 0.8,
      resting_heart_rate: 64 - elapsed * 0.5,
      spo2_percentage: 93.5 + elapsed * 0.125,
      skin_temp_celsius: 33 + elapsed * 0.0625,
    });
    Object.assign(sleep.score!, {
      respiratory_rate: 14.25 + elapsed * 0.125,
      sleep_performance_percentage: 60 + elapsed,
    });
    cycle.score!.strain = 17 - elapsed * 0.25;
    cycle.step_count = 3000 + elapsed * 250;
  });
  return toWorld(nights);
}

/** A new account without a single record. */
export function emptyWorld(): WhoopWorld {
  return toWorld([]);
}

/** One irregularity per night: most were seen live, the rest guard against a broken page. */
export function irregularWorld(): WhoopWorld {
  const nights = buildNights({ ...REGULAR, nights: 40 });
  const at = (night: number): Night => nights[night]!;

  // Night 1: scored, yet the optional measurements are null.
  Object.assign(at(1).recovery.score!, { spo2_percentage: null, skin_temp_celsius: null });
  Object.assign(at(1).sleep.score!, {
    respiratory_rate: null,
    sleep_performance_percentage: null,
    sleep_consistency_percentage: null,
    sleep_efficiency_percentage: null,
  });
  at(1).cycle.step_count = null;

  // Night 2: WHOOP could not score the sleep and the recovery.
  for (const record of [at(2).sleep, at(2).recovery]) {
    record.score_state = "UNSCORABLE";
    record.score = null;
  }

  // Night 4: woke up for two hours, so WHOOP holds two main sleeps for one cycle.
  const whole = at(4).sleep;
  const awakening = later(whole.start, 3 * HOUR);
  const secondHalf: Sleep = {
    ...whole,
    id: uuid(5, 4),
    start: later(awakening, 2 * HOUR),
    score: {
      ...whole.score!,
      stage_summary: stages(Date.parse(whole.end) - Date.parse(awakening) - 2 * HOUR, 4),
    },
  };
  whole.end = awakening;
  whole.score!.stage_summary = stages(3 * HOUR, 4);

  // Night 5: the band was still calibrating. Night 7: a day without one step.
  // Night 9: far more steps than usual.
  at(5).recovery.score!.user_calibrating = true;
  at(7).cycle.step_count = 0;
  at(9).cycle.step_count = 41_250;

  // Night 3 is listed twice. Night 6 has no recovery. Night 8 breaks the contract.
  const world = toWorld([...nights, structuredClone(at(3))]);
  world.sleeps.push(secondHalf);
  world.recoveries = world.recoveries.filter((record) => record.cycle_id !== at(6).cycle.id);
  at(8).cycle.score!.strain = -1;
  return world;
}

/** The regular month while some WHOOP endpoints answer 500. */
export function outageWorld(...outages: string[]): WhoopWorld {
  return { ...toWorld(buildNights({ ...REGULAR, nights: 20 })), outages };
}
