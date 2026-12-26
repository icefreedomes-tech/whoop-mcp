/**
 * Aggregate mode shows no figure that rests on fewer than a few days: the average
 * of a period of one day is that day's own value, whatever it is called.
 */

import type { PeriodComparison } from "./compare-periods.js";
import type { SleepDebtReport } from "./get-sleep-debt.js";
import type { TrendAnalysis } from "./get-trend.js";
import type { WeeklySummary } from "./get-weekly-summary.js";

const MIN_AGGREGATE_DAYS = 4;

/** A fixed sentence, so it may stand in every answer and description of the mode. */
export const AGGREGATE_RULE = `Aggregate mode lists no single days, neither their dates nor their values, and a figure that rests on fewer than ${MIN_AGGREGATE_DAYS} measured days, nights or scored workouts is null; how many were measured is still told. This is data reduction, not anonymity: a highest or lowest value is still that of one day, the figures of a few days taken together can give back the value of each, and answers for overlapping periods can be compared.`;

function isEnough(measured: number | null): boolean {
  return (measured ?? 0) >= MIN_AGGREGATE_DAYS;
}

/** The section with these fields null, unless enough was measured for them. */
function withhold<Section extends object>(
  section: Section,
  fields: Array<keyof Section>,
  measured: number | null
): Section {
  if (isEnough(measured)) return section;
  return { ...section, ...Object.fromEntries(fields.map((field) => [field, null])) };
}

type AggregateWeek = Omit<WeeklySummary, "workouts" | "data_quality"> & {
  workouts: Omit<WeeklySummary["workouts"], "sport_breakdown">;
};

export function withholdWeek<Week extends AggregateWeek>(week: Week): Week {
  const { measured_days: days, workouts } = week;
  let { recovery, sleep } = week;
  recovery = withhold(
    recovery,
    ["average_score", "min_score", "max_score", "trend"],
    days.recovery
  );
  recovery = withhold(recovery, ["average_hrv"], days.hrv);
  recovery = withhold(recovery, ["average_rhr"], days.rhr);
  sleep = withhold(sleep, ["average_duration_hours"], days.sleep_duration);
  sleep = withhold(sleep, ["average_time_in_bed_hours"], days.time_in_bed);
  sleep = withhold(sleep, ["average_performance_pct"], days.sleep_performance);
  sleep = withhold(sleep, ["average_efficiency_pct"], days.sleep_efficiency);
  return {
    ...week,
    recovery,
    sleep,
    strain: withhold(week.strain, ["average_daily_strain", "max_daily_strain"], days.strain),
    // Without a scored workout the figures are zero or null already and tell of none.
    workouts: workouts.scored_count
      ? withhold(
          workouts,
          ["average_strain", "max_strain", "total_calories_kj"],
          workouts.scored_count
        )
      : workouts,
  };
}

interface MeasuredPeriods {
  period_a_measured_days: number;
  period_b_measured_days: number;
}

/** Hides the average of a short period, and the change, which would give it away. */
function withholdPeriods<Section extends MeasuredPeriods>(
  section: Section,
  averages: { a: keyof Section; b: keyof Section },
  change: Array<keyof Section>
): Section {
  const { period_a_measured_days: a, period_b_measured_days: b } = section;
  const withoutA = withhold(section, [averages.a], a);
  const withoutB = withhold(withoutA, [averages.b], b);
  return withhold(withoutB, change, Math.min(a, b));
}

export function withholdComparison<Comparison extends Omit<PeriodComparison, "data_quality">>(
  comparison: Comparison
): Comparison {
  const { recovery, sleep, strain } = comparison;
  const averages = { a: "period_a_avg", b: "period_b_avg" } as const;
  const hours = { a: "period_a_avg_hours", b: "period_b_avg_hours" } as const;
  return {
    ...comparison,
    recovery: withholdPeriods(recovery, averages, ["change_pct", "direction"]),
    sleep: withholdPeriods(sleep, hours, ["change_pct", "direction"]),
    strain: withholdPeriods(strain, averages, ["change_points", "direction"]),
  };
}

export function withholdTrend<Trend extends Pick<TrendAnalysis, "measured_days" | "statistics">>(
  trend: Trend
): Trend {
  return withhold(trend, ["statistics"], trend.measured_days);
}

type AggregateDebt = Pick<
  SleepDebtReport,
  "nights_analyzed" | "status" | "total_debt_hours" | "avg_nightly_debt_hours" | "consistency"
>;

export function withholdSleepDebt<Debt extends AggregateDebt>(debt: Debt): Debt {
  const nights = debt.nights_analyzed;
  if (isEnough(nights)) return debt;
  return {
    ...withhold(debt, ["total_debt_hours", "avg_nightly_debt_hours"], nights),
    status: "insufficient_data",
    consistency: withhold(
      debt.consistency,
      ["bedtime_std_dev_minutes", "waketime_std_dev_minutes", "social_jetlag_minutes"],
      nights
    ),
  };
}
