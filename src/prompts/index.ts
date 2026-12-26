/**
 * MCP Prompts — pre-built conversation starters for health queries.
 *
 * Provides 5 prompts that guide users toward the most valuable health
 * conversations. Prompts are static message templates that reference
 * tools and resources for the AI client to resolve.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { dailyMetricsInputSchema } from "../tools/get-daily-metrics.js";

// ---------------------------------------------------------------------------
// Prompt definitions
// ---------------------------------------------------------------------------

/** get_trend takes no fewer days. */
const MIN_TREND_DAYS = 7;

/** Every day of the review in one answer, so that the figures of a day stay together. */
function dailyTable(days: string): string {
  return `**get_daily_metrics** with days ${days}: recovery, sleep, day strain and workouts of each day in one table`;
}

function trends(metrics: string[], days: string): string {
  const named = metrics.map((metric) => `"${metric}"`).join(", ");
  return `**get_trend** with days ${days}, once for each metric: ${named}`;
}

/**
 * The two weeks of a table of fourteen days. A list of workouts would begin at a
 * midnight in UTC, so it could hold a day too many or lack one.
 */
const WORKOUTS_OF_BOTH_WEEKS =
  `**get_weekly_summary** twice, with week_start the first day of that table (its period.start) ` +
  `and the date seven days later: number and sports of the workouts, and their average and highest strain`;

/** Whether get_daily_metrics takes this number of days; an argument of a prompt is always text. */
function isDayCount(text: string): boolean {
  return (
    /^[1-9]\d*$/.test(text) && dailyMetricsInputSchema.safeParse({ days: Number(text) }).success
  );
}

function numbered(steps: string[]): string {
  return steps.map((step, index) => `${index + 1}. ${step}\n`).join("");
}

const SAY_WHAT_IS_MISSING =
  `When an answer has warnings, or a day has no value, say what is missing ` +
  `and draw no conclusion from it.`;

/**
 * Register all MCP prompts on the server.
 */
export function registerPrompts(server: McpServer): void {
  // -------------------------------------------------------------------------
  // Prompt 1: weekly_health_review
  // -------------------------------------------------------------------------
  server.registerPrompt(
    "weekly_health_review",
    {
      description:
        "Comprehensive review of recovery, sleep, and workouts from a specified number of days. Provides insights into overall health trends.",
      argsSchema: {
        days: z
          .string()
          .refine(isDayCount, "days must be a whole number from 1 to 90")
          .optional()
          .describe("Number of days to review, 1 to 90 (default: 7)"),
      },
    },
    (args) => {
      const days = args.days ?? "7";
      const hasTrend = Number(days) >= MIN_TREND_DAYS;
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text:
                `Please provide a comprehensive health review for the past ${days} days. ` +
                `Use the following tools to gather data:\n\n` +
                numbered([
                  dailyTable(days),
                  ...(hasTrend
                    ? [trends(["recovery", "hrv", "rhr", "sleep_duration", "strain"], days)]
                    : []),
                ]) +
                `\n${SAY_WHAT_IS_MISSING}\n\n` +
                `Analyze the data and provide:\n` +
                (hasTrend
                  ? `- Overall recovery trend (improving, declining, stable)\n`
                  : `- Recovery of each day; a trend needs at least ${MIN_TREND_DAYS} days, so name none\n`) +
                `- Sleep quality assessment and patterns\n` +
                `- Training load and strain summary\n` +
                `- Actionable recommendations based on the data`,
            },
          },
        ],
      };
    }
  );

  // -------------------------------------------------------------------------
  // Prompt 2: sleep_analysis
  // -------------------------------------------------------------------------
  server.registerPrompt(
    "sleep_analysis",
    {
      description:
        "Analyze recent sleep patterns and quality — identifies trends in duration, performance, and efficiency.",
    },
    () => {
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text:
                `Analyze my recent sleep patterns and quality. ` +
                `Use the following tools:\n\n` +
                numbered([
                  dailyTable("14"),
                  trends(["sleep_duration", "sleep_performance"], "14"),
                ]) +
                `\n${SAY_WHAT_IS_MISSING}\n\n` +
                `Provide insights on:\n` +
                `- Average sleep duration vs recommended (7-9 hours)\n` +
                `- Sleep performance and efficiency patterns\n` +
                `- Any anomalies or concerning trends\n` +
                `- Tips for improving sleep based on the data`,
            },
          },
        ],
      };
    }
  );

  // -------------------------------------------------------------------------
  // Prompt 3: recovery_trend
  // -------------------------------------------------------------------------
  server.registerPrompt(
    "recovery_trend",
    {
      description:
        "Analyze how recovery is trending — tracks HRV, resting heart rate, and recovery score over time.",
    },
    () => {
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text:
                `How is my recovery trending? ` +
                `Use the following tools to analyze:\n\n` +
                `1. **get_trend** with metric "recovery" — Overall recovery score trend (30 days)\n` +
                `2. **get_trend** with metric "hrv" — HRV trend (30 days)\n` +
                `3. **get_trend** with metric "rhr" — Resting heart rate trend (30 days)\n` +
                `4. **get_recovery_collection** — Recent recovery records for context\n\n` +
                `Analyze and explain:\n` +
                `- Is recovery improving, declining, or stable?\n` +
                `- What does the HRV trend indicate about autonomic nervous system health?\n` +
                `- Are there any anomalies that need attention?\n` +
                `- How does resting heart rate correlate with recovery?`,
            },
          },
        ],
      };
    }
  );

  // -------------------------------------------------------------------------
  // Prompt 4: workout_recap
  // -------------------------------------------------------------------------
  server.registerPrompt(
    "workout_recap",
    {
      description:
        "Summarize recent workouts and strain — shows training volume, sport breakdown, and strain patterns.",
    },
    () => {
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text:
                `Summarize my recent workouts and training strain. ` +
                `Use the following tools:\n\n` +
                numbered([
                  dailyTable("14"),
                  WORKOUTS_OF_BOTH_WEEKS,
                  trends(["strain", "recovery"], "14"),
                ]) +
                `\n${SAY_WHAT_IS_MISSING}\n\n` +
                `Provide a recap including:\n` +
                `- Total workouts and sport type breakdown\n` +
                `- Average and highest strain of the workouts in each of the two weeks; ` +
                `the scale is not linear, so do not add strains up\n` +
                `- Strain trend (rising/falling/stable)\n` +
                `- How recovery moved over the same days, as an observation: ` +
                `that the two moved together does not show that one caused the other`,
            },
          },
        ],
      };
    }
  );

  // -------------------------------------------------------------------------
  // Prompt 5: health_check
  // -------------------------------------------------------------------------
  server.registerPrompt(
    "health_check",
    {
      description:
        "Quick health status check: today's recovery, last night's sleep and the strain so far, in one call.",
    },
    () => {
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text:
                `Give me a quick health status check. ` +
                `Use **get_today**: it has the recovery, the sleep and the strain of today in one answer. ` +
                `When last_recorded_night is not null, it is a night not known to have ended today: ` +
                `name its date, say so if date_estimated is true, and do not tell it as last night.\n\n` +
                `Provide a brief status update:\n` +
                `- Current recovery level (green/yellow/red) and what it means\n` +
                `- Last night's sleep quality\n` +
                `- Today's strain so far\n` +
                `- One actionable recommendation for today`,
            },
          },
        ],
      };
    }
  );
}
