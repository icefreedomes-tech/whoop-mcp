/**
 * Tool: get_calendar
 *
 * One row per local day with recovery, sleep, strain and steps, for a quick look
 * at a week or a month. The values are those of get_daily_metrics.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
import { addDays, dataQualitySchema, daysFrom } from "./analytics-utils.js";
import {
  daysInRange,
  daysSince,
  evidence,
  lastDays,
  loadDayHistory,
  measured,
  type DayRange,
  type HistoryDay,
} from "./day-history.js";
import type { DayMetric } from "./day-values.js";
import { mean } from "./stats-utils.js";

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

const value = z.number().finite().nullable();

const calendarDaySchema = z.object({
  date: z.string(),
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

/** Every date of the range, oldest first; none when it starts after today. */
function datesOf({ start, end }: DayRange): string[] {
  const length = Math.max(0, daysFrom(start, end) + 1);
  return Array.from({ length }, (_, index) => addDays(start, index));
}

function calendarDay(date: string, day: HistoryDay | undefined): CalendarDay {
  const values = day?.values;
  return {
    date,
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
  const values = measured(days, metric);
  return values.length ? Math.round(mean(values) * 10) / 10 : null;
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
      rangeFor: (localNow) => (start ? daysSince(start, days, localNow) : lastDays(localNow, days)),
      sources: ["recovery"],
    },
    now
  );
  const recorded = daysInRange(history);
  const byDate = new Map(recorded.map((day) => [day.date, day]));
  const dates = datesOf(history.range);
  const grid = dates.map((date) => calendarDay(date, byDate.get(date)));

  return {
    period: {
      start: history.range.start,
      end: dates.at(-1) ?? history.range.start,
      days: dates.length,
    },
    days: start ? grid : grid.reverse(),
    averages: {
      recovery: average(recorded, "recovery_score"),
      sleep_hours: average(recorded, "asleep_hours"),
      strain: average(recorded, "day_strain"),
      steps: average(recorded, "steps"),
    },
    ...evidence(history, "calendar-2"),
  };
}
