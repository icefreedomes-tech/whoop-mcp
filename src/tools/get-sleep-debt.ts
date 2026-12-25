/**
 * Tool: get_sleep_debt
 *
 * Observed nightly sleep deficits and how regular the nights are, over the days
 * get_daily_metrics shows.
 */

import { z } from "zod";
import type { WhoopClient } from "../api/client.js";
import {
  asleepHours,
  dataQualitySchema,
  DISCLAIMER,
  exclude,
  finishQuality,
  HOUR_MS,
  localTime,
  periodSchema,
} from "./analytics-utils.js";
import type { SleepRecord } from "./daily-rows.js";
import {
  daysInRange,
  daysSince,
  evidence,
  lastDays,
  loadDayHistory,
  type DayHistory,
} from "./day-history.js";
import { circularStats, mean } from "./stats-utils.js";

/** Nights echoed in the answer; all of them are counted. */
const MAX_NIGHTS = 30;

const LIMITATIONS = [
  "One recorded offset cannot reconstruct within-sleep DST changes.",
  "Deficit totals do not predict recovery or prescribe repayment.",
];

export const sleepDebtInputSchema = z.object({
  days: z.number().int().min(3).max(90).optional(),
  start: z.string().max(100).optional(),
});
const nightSchema = z.object({
  date: z.string(),
  needed_hours: z.number(),
  achieved_hours: z.number(),
  debt_hours: z.number(),
});
export const sleepDebtOutputSchema = z.object({
  period: periodSchema,
  nights_analyzed: z.number().int(),
  status: z.enum(["available", "insufficient_data"]),
  total_debt_hours: z.number().nullable(),
  avg_nightly_debt_hours: z.number().nullable(),
  standing_debt_hours: z.number().nullable(),
  standing_debt_date: z.string().nullable(),
  consistency: z.object({
    bedtime_std_dev_minutes: z.number().nullable(),
    waketime_std_dev_minutes: z.number().nullable(),
    social_jetlag_minutes: z.number().nullable(),
  }),
  nights: z.array(nightSchema).max(MAX_NIGHTS),
  output_capped: z.boolean(),
  truncated: z.boolean(),
  summary: z.string(),
  warnings: z.array(z.string()).optional(),
  disclaimer: z.string(),
  data_quality: dataQualitySchema,
});
export type SleepDebtReport = z.infer<typeof sleepDebtOutputSchema>;

type Night = z.infer<typeof nightSchema>;

/** Sleep WHOOP says was needed that night, without the debt it carries over. */
function neededMilli({ sleep_needed: need }: SleepScore): number {
  return need.baseline_milli + need.need_from_recent_strain_milli + need.need_from_recent_nap_milli;
}

function nightOf({ date, sleep, score }: ScoredNight): Night {
  const needed = neededMilli(score) / HOUR_MS;
  const achieved = asleepHours(sleep);
  return {
    date,
    needed_hours: needed,
    achieved_hours: achieved,
    debt_hours: Math.max(0, needed - achieved),
  };
}

type SleepScore = NonNullable<SleepRecord["score"]>;
interface ScoredNight {
  date: string;
  sleep: SleepRecord;
  score: SleepScore;
}

/** The scored main sleep of each day, newest first. */
function scoredNights(history: DayHistory): ScoredNight[] {
  return daysInRange(history).flatMap(({ date, sleep }) =>
    sleep?.score_state === "SCORED" && sleep.score ? [{ date, sleep, score: sleep.score }] : []
  );
}

/** How regular the local bed and wake times are, and how far weekends shift them. */
function consistencyOf(sleeps: SleepRecord[]): SleepDebtReport["consistency"] {
  const minutes = (time: Date): number =>
    time.getUTCHours() * 60 + time.getUTCMinutes() + time.getUTCSeconds() / 60;
  const clock = sleeps.map((sleep) => {
    const bedtime = minutes(localTime(sleep.start, sleep.timezone_offset));
    const wake = localTime(sleep.end, sleep.timezone_offset);
    const half = (Date.parse(sleep.end) - Date.parse(sleep.start)) / 120_000;
    return {
      bedtime,
      waketime: minutes(wake),
      midpoint: (bedtime + half) % 1440,
      weekend: wake.getUTCDay() === 0 || wake.getUTCDay() === 6,
    };
  });
  const midpointOf = (weekend: boolean): number | null =>
    circularStats(clock.filter((night) => night.weekend === weekend).map((night) => night.midpoint))
      .mean;
  const [weekday, weekend] = [midpointOf(false), midpointOf(true)];
  const distance = weekday === null || weekend === null ? null : Math.abs(weekday - weekend);
  return {
    bedtime_std_dev_minutes: circularStats(clock.map((night) => night.bedtime)).sd,
    waketime_std_dev_minutes: circularStats(clock.map((night) => night.waketime)).sd,
    social_jetlag_minutes: distance === null ? null : Math.min(distance, 1440 - distance),
  };
}

/** What the nights rest on, those left out by this tool's own rules included. */
function debtEvidence(
  history: DayHistory,
  used: ScoredNight[],
  invalidNeeds: number
): ReturnType<typeof evidence> {
  const { data_quality, ...rest } = evidence(history, "sleep-debt-2");
  const quality = data_quality.sources.sleep;
  if (quality) {
    const naps = daysInRange(history).reduce((count, day) => count + day.naps.length, 0);
    exclude(quality, "nap", naps);
    exclude(quality, "invalid_need", invalidNeeds);
    finishQuality(
      quality,
      used.map((night) => night.sleep)
    );
  }
  const limitations = [...data_quality.limitations, ...LIMITATIONS];
  return { ...rest, data_quality: { ...data_quality, limitations } };
}

/**
 * Nightly sleep deficits over local days, today included.
 *
 * @throws WHOOP's error when sleeps cannot be read, RangeError for a future start
 */
export async function getSleepDebt(
  client: WhoopClient,
  params: z.infer<typeof sleepDebtInputSchema> = {},
  now: Date = new Date()
): Promise<SleepDebtReport> {
  const { days = 14, start } = sleepDebtInputSchema.parse(params);
  const history = await loadDayHistory(
    client,
    {
      rangeFor: (localNow) => (start ? daysSince(start, days, localNow) : lastDays(localNow, days)),
      essential: "sleep",
    },
    now
  );
  if (history.range.start > history.today)
    throw new RangeError("Sleep window must begin before the evaluation time.");

  const scored = scoredNights(history);
  const used = scored.filter(({ score }) => neededMilli(score) >= 0);
  const nights = used.map(nightOf);
  const sufficient = nights.length >= 3;
  const debts = nights.map((night) => night.debt_hours);
  const support = debtEvidence(history, used, scored.length - used.length);
  const truncated = support.data_quality.sources.sleep?.truncated ?? false;
  return {
    period: history.range,
    nights_analyzed: nights.length,
    status: sufficient ? "available" : "insufficient_data",
    total_debt_hours: sufficient ? debts.reduce((total, debt) => total + debt, 0) : null,
    avg_nightly_debt_hours: sufficient ? mean(debts) : null,
    standing_debt_hours: used[0]
      ? used[0].score.sleep_needed.need_from_sleep_debt_milli / HOUR_MS
      : null,
    standing_debt_date: used[0]?.date ?? null,
    consistency: sufficient
      ? consistencyOf(used.map((night) => night.sleep))
      : {
          bedtime_std_dev_minutes: null,
          waketime_std_dev_minutes: null,
          social_jetlag_minutes: null,
        },
    nights: nights.slice(0, MAX_NIGHTS),
    output_capped: nights.length > MAX_NIGHTS,
    truncated,
    summary: `${sufficient ? "Sum of observed nightly deficits, not outstanding debt." : "Insufficient data: at least three scored main sleeps are required."} Social jetlag is a circular midpoint heuristic.${truncated ? " Partial history: pagination limit reached." : ""}`,
    disclaimer: DISCLAIMER,
    ...support,
  };
}
