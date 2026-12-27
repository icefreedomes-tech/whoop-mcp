/** An argument that was given is used or refused: an empty date is not a date left out. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { comparePeriods } from "../../src/tools/compare-periods.js";
import { getCalendar } from "../../src/tools/get-calendar.js";
import { getCycleCollection } from "../../src/tools/get-cycle.js";
import { getDailyMetrics } from "../../src/tools/get-daily-metrics.js";
import { getRecoveryCollection } from "../../src/tools/get-recovery.js";
import { getSleepCollection } from "../../src/tools/get-sleep.js";
import { getSleepDebt } from "../../src/tools/get-sleep-debt.js";
import { getWeeklySummary } from "../../src/tools/get-weekly-summary.js";
import { getWorkoutCollection } from "../../src/tools/get-workout.js";
import type { WhoopClient } from "../../src/api/client.js";
import { InvalidDateExpression } from "../../src/tools/date-utils.js";
import { createFakeWhoop } from "../helpers/fake-whoop.js";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const PERIODS = {
  period_a_start: "2026-04-02",
  period_a_end: "2026-04-08",
  period_b_start: "2026-04-09",
  period_b_end: "2026-04-15",
};

type Call = (client: WhoopClient, date: string) => Promise<unknown>;

const CALLS: Array<[string, Call]> = [
  ["get_calendar start", (client, start) => getCalendar(client, { start })],
  ["get_daily_metrics start", (client, start) => getDailyMetrics(client, { start })],
  ["get_sleep_debt start", (client, start) => getSleepDebt(client, { start })],
  [
    "get_weekly_summary week_start",
    (client, week_start) => getWeeklySummary(client, { week_start }),
  ],
  ...Object.keys(PERIODS).map((name): [string, Call] => [
    `compare_periods ${name}`,
    (client, date) => comparePeriods(client, { ...PERIODS, [name]: date }),
  ]),
  ...(["start", "end"] as const).flatMap(
    (name): Array<[string, Call]> => [
      [
        `get_cycle_collection ${name}`,
        (client, date) => getCycleCollection(client, { [name]: date }),
      ],
      [
        `get_recovery_collection ${name}`,
        (client, date) => getRecoveryCollection(client, { [name]: date }),
      ],
      [
        `get_sleep_collection ${name}`,
        (client, date) => getSleepCollection(client, { [name]: date }),
      ],
      [
        `get_workout_collection ${name}`,
        (client, date) => getWorkoutCollection(client, { [name]: date }),
      ],
    ]
  ),
];

describe.each(CALLS)("%s", (_, call) => {
  it.each([
    ["empty", ""],
    ["blank", " "],
  ])("refuses an %s date instead of taking the default", async (_what, date) => {
    await expect(call(createFakeWhoop(regularWorld()), date)).rejects.toThrow(
      InvalidDateExpression
    );
  });
});
