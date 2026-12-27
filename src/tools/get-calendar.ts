/**
 * Tool: get_calendar
 *
 * One row per local day with recovery, sleep, strain and steps, for a quick look
 * at a week or a month. The values are those of get_daily_metrics.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
import { addDays, asleepHours, dataQualitySchema, daysFrom } from "./analytics-utils.js";
import {
  averageOf,
  daysInRange,
  daysAsked,
  evidence,
  loadDayHistory,
  measuredDays,
  type DayRange,
  type HistoryDay,
} from "./day-history.js";
import { dateEstimatedSchema, round, type DayMetric } from "./day-values.js";
import { mean } from "./stats-utils.js";

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

const value = z.number().finite().nullable();
const count = z.number().int();

const calendarDaySchema = z.object({
  date: z.string(),
  date_estimated: dateEstimatedSchema,
  recovery_score: value,
  recovery_zone: z.enum(["green", "yellow", "red"]).nullable(),
  sleep_hours: value,
  time_in_bed_hours: value,
  sleep_performance_pct: value,
  day_strain: value,
  steps: value,
  cycle_complete: z.boolean().nullable(),
});

export const calendarOutputSchema = z.object({
  period: z.object({ start: z.string(), end: z.string(), days: z.number().int() }),
  days: z.array(calendarDaySchema),
  averages: z.object({ recovery: value, sleep_hours: value, strain: value, steps: value }),
  /** On how many days each average rests. */
  measured_days: z.object({ recovery: count, sleep_hours: count, strain: count, steps: count }),
  warnings: z.array(z.string()).optional(),
  data_quality: dataQualitySchema,
});

export type CalendarDay = z.infer<typeof calendarDaySchema>;
export type CalendarGrid = z.infer<typeof calendarOutputSchema>;

export interface CalendarParams {
  days?: number;
  start?: string;
}

const DEFAULT_DAYS = 7;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Every date of the range, oldest first. */
function datesOf({ start, end }: DayRange): string[] {
  return Array.from({ length: daysFrom(start, end) + 1 }, (_, index) => addDays(start, index));
}

function calendarDay(date: string, day: HistoryDay | undefined): CalendarDay {
  const values = day?.values;
  return {
    date,
    ...(values?.date_estimated && { date_estimated: true as const }),
    recovery_score: values?.recovery_score ?? null,
    recovery_zone: values?.recovery_zone ?? null,
    sleep_hours: values?.asleep_hours ?? null,
    time_in_bed_hours: values?.time_in_bed_hours ?? null,
    sleep_performance_pct: values?.sleep_performance_pct ?? null,
    day_strain: values?.day_strain ?? null,
    steps: values?.steps ?? null,
    cycle_complete: values?.cycle_complete ?? null,
  };
}

function average(days: HistoryDay[], metric: DayMetric): number | null {
  const exact = averageOf(days, metric);
  return exact === null ? null : round(exact, 1);
}

/** From the sleep itself, for the hours of a day are rounded, and rounding twice can miss a step. */
function averageSleep(days: HistoryDay[]): number | null {
  const hours = days.flatMap(({ sleep, values }) =>
    sleep && values.asleep_hours !== null ? [asleepHours(sleep)] : []
  );
  return hours.length ? round(mean(hours), 1) : null;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Get a day-by-day grid: the last days, newest first, or the days from `start`
 * on, oldest first.
 */
export async function getCalendar(
  client: WhoopClient,
  { days = DEFAULT_DAYS, start }: CalendarParams,
  now: Date = new Date()
): Promise<CalendarGrid> {
  const history = await loadDayHistory(
    client,
    {
      rangeFor: daysAsked(start, days),
      sources: ["recovery"],
    },
    now
  );
  const recorded = daysInRange(history);
  const byDate = new Map(recorded.map((day) => [day.date, day]));
  const dates = datesOf(history.range);
  const grid = dates.map((date) => calendarDay(date, byDate.get(date)));

  return {
    period: { ...history.range, days: dates.length },
    days: start ? grid : grid.reverse(),
    averages: {
      recovery: average(recorded, "recovery_score"),
      sleep_hours: averageSleep(recorded),
      strain: average(recorded, "day_strain"),
      steps: average(recorded, "steps"),
    },
    measured_days: {
      recovery: measuredDays(recorded, "recovery_score"),
      sleep_hours: measuredDays(recorded, "asleep_hours"),
      strain: measuredDays(recorded, "day_strain"),
      steps: measuredDays(recorded, "steps"),
    },
    ...evidence(history, "calendar-2"),
  };
}
