/**
 * MCP server setup and tool registration.
 *
 * Creates an McpServer with the WHOOP tools, prompts and resources of the chosen privacy mode.
 * Each tool handler calls the WHOOP API via the provided WhoopClient.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WhoopClient } from "./api/client.js";
import {
  RequestLimitError,
  WhoopApiError,
  WhoopNetworkError,
  WhoopAuthError,
} from "./api/errors.js";
import { getProfile } from "./tools/get-profile.js";
import { getBodyMeasurement } from "./tools/get-body-measurement.js";
import { getRecoveryCollection } from "./tools/get-recovery.js";
import { getSleepCollection } from "./tools/get-sleep.js";
import { getWorkoutCollection } from "./tools/get-workout.js";
import { getCycleCollection } from "./tools/get-cycle.js";
import { getSleepById } from "./tools/get-sleep-by-id.js";
import { getWorkoutById } from "./tools/get-workout-by-id.js";
import { getCycleById } from "./tools/get-cycle-by-id.js";
import { getSleepForCycle } from "./tools/get-sleep-for-cycle.js";
import { getRecoveryForCycle } from "./tools/get-recovery-for-cycle.js";
import { getActivityIdMapping } from "./tools/get-activity-id-mapping.js";
import { getWeeklySummary } from "./tools/get-weekly-summary.js";
import { comparePeriods } from "./tools/compare-periods.js";
import { getTrend, type TrendMetric } from "./tools/get-trend.js";
import { getToday } from "./tools/get-today.js";
import { getCalendar } from "./tools/get-calendar.js";
import { registerResources } from "./resources/index.js";
import { registerPrompts } from "./prompts/index.js";
import { ISO_8601_REGEX, InvalidDateExpression } from "./tools/date-utils.js";
import { readFileSync } from "node:fs";
import type { Logger } from "./logging/logger.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { getBaselines, baselinesInputSchema } from "./tools/get-baselines.js";
import { getSleepDebt, sleepDebtInputSchema } from "./tools/get-sleep-debt.js";
import {
  dailyMetricsInputSchema,
  getDailyMetrics,
  NORM_METRICS,
} from "./tools/get-daily-metrics.js";
import { AGGREGATE_RULE } from "./tools/aggregate-minimum.js";
import {
  outputSchemas,
  aggregateOutputSchemas,
  privacyModeSchema,
  projectAggregate,
  type PrivacyMode,
} from "./tools/output-contracts.js";

// ---------------------------------------------------------------------------
// Package version
// ---------------------------------------------------------------------------

/** Read the version from package.json at startup */
function getPackageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")) as {
      version: string;
    };
    return pkg.version;
  } catch {
    return "0.0.0";
  }
}

// ---------------------------------------------------------------------------
// Shared schemas
// ---------------------------------------------------------------------------

/** Input schema for string ID lookup (sleep, workout) */
const stringIdSchema = z.strictObject({
  id: z
    .string()
    .regex(
      /^[a-zA-Z0-9_-]+$/,
      "ID must contain only alphanumeric characters, hyphens, and underscores"
    )
    .describe("The record ID to look up."),
});

/** Legacy v1 activity IDs are positive. */
const numericIdSchema = z.strictObject({
  id: z.number().int().positive().describe("The record ID to look up."),
});

/** WHOOP v2 cycle IDs can be negative, unlike legacy activity IDs. */
const cycleIdSchema = z.strictObject({
  id: z.number().int().describe("The signed numeric WHOOP cycle ID."),
});

/** Reusable ISO 8601 date/datetime string with schema-level validation */
const isoDateString = z
  .string()
  .regex(ISO_8601_REGEX, "Expected ISO 8601 date in YYYY-MM-DD or full datetime format.");

/** Input schema shared by all collection endpoints (recovery, sleep, workout, cycle) */
const collectionInputSchema = z.strictObject({
  start: z
    .string()
    .optional()
    .describe(
      'Return records after this time (inclusive). ISO 8601 format or relative expression (e.g. "today", "last 7 days", "this week"). A date or time without an offset is UTC; include an offset (e.g. "2026-09-13T00:00+02:00") for local time.'
    ),
  end: z
    .string()
    .optional()
    .describe(
      "Return records before this time (exclusive). ISO 8601 format or relative expression. A date or an expression takes in its whole last day; a time is used as given. Defaults to now."
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("Max records to return (1-25). Defaults to 10."),
  nextToken: z
    .string()
    .optional()
    .describe(
      "Pass the previous page's next_token as nextToken and keep the other filters unchanged."
    ),
});

// ---------------------------------------------------------------------------
// JSON response helper
// ---------------------------------------------------------------------------

function jsonContent(data: unknown): CallToolResult {
  const text = JSON.stringify(data, null, 2);
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: JSON.parse(text) as Record<string, unknown>,
  };
}

/**
 * Summarise which fields broke an output contract. Array indexes collapse to
 * `*` so one shape change across many records reads as a single line. Only
 * paths and zod's type messages are included — never the values themselves.
 */
function describeContractIssues(error: z.ZodError): string {
  const counts = new Map<string, number>();
  for (const issue of error.issues) {
    const path = issue.path.map((key) => (typeof key === "number" ? "*" : String(key))).join(".");
    const line = `${path || "(root)"}: ${issue.message}`;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const lines = [...counts].map(([line, count]) => (count > 1 ? `${line} (×${count})` : line));
  const shown = lines.slice(0, 5).join("; ");
  return lines.length > 5 ? `${shown}; +${lines.length - 5} more` : shown;
}

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

/**
 * A failed call: `text` is for the client and may quote what it asked for.
 * The log only gets `reason`, which holds nothing of the arguments or the data.
 */
interface ToolFailure {
  text: string;
  reason: { reason: string; status?: number; error?: string; fields?: string };
}

type ToolOutcome = { data: unknown } | { failure: ToolFailure };

const SIGN_IN_AGAIN =
  "The saved WHOOP sign-in can no longer be used, so its owner has to sign in again. If the server runs on their computer, run setup --verify there. If it runs on a host, restart the server and open the sign-in link that it writes to its log.";

function failureOf(error: unknown): ToolFailure {
  if (error instanceof RequestLimitError)
    return { text: error.message, reason: { reason: "request_limit" } };
  if (error instanceof WhoopApiError) {
    const status = error.statusCode;
    return {
      // WHOOP answers a bad parameter or unknown id with 4xx; retrying cannot help.
      text:
        status === 400 || status === 404 || status === 422
          ? `WHOOP API returned ${status}: no matching record, or WHOOP rejected the request parameters. Check the IDs and dates rather than retrying.`
          : `WHOOP API returned ${status}. Retry later or verify authorization.`,
      reason: { reason: "whoop_error", status },
    };
  }
  if (error instanceof WhoopAuthError) {
    const text = error.needsConsent ? SIGN_IN_AGAIN : error.message;
    return { text, reason: { reason: "whoop_authorization" } };
  }
  if (error instanceof WhoopNetworkError) {
    return { text: error.message, reason: { reason: "whoop_unreachable" } };
  }
  if (error instanceof InvalidDateExpression) {
    // Our own wording, listing the accepted forms, so the caller can correct
    // the argument rather than report the WHOOP API as broken.
    return { text: error.message, reason: { reason: "invalid_dates" } };
  }
  if (error instanceof z.ZodError || error instanceof RangeError) {
    return {
      text: "Invalid input or data. Check the requested parameters and date range.",
      reason: { reason: "invalid_input" },
    };
  }
  return {
    text: "An unexpected error occurred. Check configuration and retry.",
    reason: { reason: "unexpected", error: error instanceof Error ? error.name : typeof error },
  };
}

function contractFailure(error: z.ZodError): ToolFailure {
  const fields = describeContractIssues(error);
  return {
    text: `WHOOP data did not match the expected output contract. ${fields}`,
    reason: { reason: "contract", fields },
  };
}

/** Run a tool; whatever it throws becomes a failure in the words of this server. */
async function safeTool<T>(fn: () => Promise<T>): Promise<ToolOutcome> {
  try {
    return { data: await fn() };
  } catch (error: unknown) {
    return { failure: failureOf(error) };
  }
}

// ---------------------------------------------------------------------------
// Server factory
// ---------------------------------------------------------------------------

/** Options for createWhoopServer */
export interface CreateServerOptions {
  privacyMode?: PrivacyMode;
  /** Disable MCP resource registration (set via WHOOP_MCP_DISABLE_RESOURCES=1) */
  disableResources?: boolean;
  /** Receives a warning for every tool call that ends in an error result. */
  logger?: Pick<Logger, "warn">;
}

/** Return type for the configured MCP server. */
export interface WhoopServer {
  server: McpServer;
}

/**
 * Create a configured MCP server with all WHOOP tools and resources registered.
 *
 * This is a pure factory — it does not start transports, handle OAuth,
 * or read environment variables. Connect the returned server to any
 * transport (stdio, InMemoryTransport, MCP Inspector).
 *
 * @param client - WHOOP API client used by tool handlers
 * @param options - Optional configuration (e.g., disable resources)
 */
export function createWhoopServer(client: WhoopClient, options?: CreateServerOptions): WhoopServer {
  const privacyMode = privacyModeSchema.parse(options?.privacyMode ?? "standard");
  const aggregate = privacyMode === "aggregate";
  const server = new McpServer({
    name: "whoop-mcp",
    version: getPackageVersion(),
  });

  function registerTool<Shape extends z.ZodRawShape>(
    name: string,
    config: { description: string; inputSchema?: z.ZodObject<Shape>; annotations: ToolAnnotations },
    handler: (args: z.infer<z.ZodObject<Shape>>) => Promise<ToolOutcome>
  ): void {
    const schema = (aggregate ? aggregateOutputSchemas : outputSchemas)[name];
    if (!schema) {
      if (aggregate) return;
      throw new Error("Missing tool output contract.");
    }
    const run = async (args: unknown): Promise<ToolOutcome> => {
      const outcome = await handler(args as z.infer<z.ZodObject<Shape>>);
      if ("failure" in outcome) return outcome;
      const validated = schema.safeParse(outcome.data);
      if (!validated.success) return { failure: contractFailure(validated.error) };
      return { data: aggregate ? projectAggregate(name, validated.data) : validated.data };
    };
    server.registerTool(
      name,
      {
        ...config,
        description: aggregate ? `${config.description} ${AGGREGATE_RULE}` : config.description,
        inputSchema: config.inputSchema ?? z.strictObject({}),
        outputSchema: schema,
      },
      async (args) => {
        const outcome = await run(args);
        if ("data" in outcome) return jsonContent(outcome.data);
        // The user only ever sees the model's paraphrase of a failure
        const { text, reason } = outcome.failure;
        options?.logger?.warn("tool call failed", { tool: name, ...reason });
        // For a client that passes answers on and has words of its own for each kind
        const _meta = {
          reason: reason.reason,
          ...(reason.status !== undefined && { status: reason.status }),
        };
        return { isError: true, content: [{ type: "text", text }], _meta };
      }
    );
  }

  // -------------------------------------------------------------------------
  // Tool 1: get_profile
  // -------------------------------------------------------------------------
  registerTool(
    "get_profile",
    {
      description: "Get the authenticated user's basic profile: name and email.",
      annotations: { readOnlyHint: true },
    },
    async () => safeTool(() => getProfile(client))
  );

  // -------------------------------------------------------------------------
  // Tool 2: get_body_measurement
  // -------------------------------------------------------------------------
  registerTool(
    "get_body_measurement",
    {
      description: "Get the user's body measurements: height, weight, and max heart rate.",
      annotations: { readOnlyHint: true },
    },
    async () => safeTool(() => getBodyMeasurement(client))
  );

  // -------------------------------------------------------------------------
  // Tool 3: get_recovery_collection
  // -------------------------------------------------------------------------
  registerTool(
    "get_recovery_collection",
    {
      description:
        'Get recovery scores for a date range. Accepts ISO 8601 or relative dates ("today", "last 7 days", "this week"). Returns HRV, resting heart rate, SpO2, and skin temp for each day. The records of one page stand by the night they belong to, the newest first; warnings says so when a night is unknown. next_token leads to older ones.',
      inputSchema: collectionInputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args: z.infer<typeof collectionInputSchema>) =>
      safeTool(() => getRecoveryCollection(client, args))
  );

  // -------------------------------------------------------------------------
  // Tool 4: get_sleep_collection
  // -------------------------------------------------------------------------
  registerTool(
    "get_sleep_collection",
    {
      description:
        'Get sleep records for a date range. Accepts ISO 8601 or relative dates ("today", "last 7 days", "this week"). Returns sleep stages, duration, respiratory rate, and performance scores.',
      inputSchema: collectionInputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args: z.infer<typeof collectionInputSchema>) =>
      safeTool(() => getSleepCollection(client, args))
  );

  // -------------------------------------------------------------------------
  // Tool 5: get_workout_collection
  // -------------------------------------------------------------------------
  registerTool(
    "get_workout_collection",
    {
      description:
        'Get workout records for a date range. Accepts ISO 8601 or relative dates ("today", "last 7 days", "this week"). Returns strain, heart rate zones, calories, and sport type. score.percent_recorded is raw: the live API has used 0-1 fractions, while WHOOP OpenAPI documents 0-100 percentages.',
      inputSchema: collectionInputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args: z.infer<typeof collectionInputSchema>) =>
      safeTool(() => getWorkoutCollection(client, args))
  );

  // -------------------------------------------------------------------------
  // Tool 6: get_cycle_collection
  // -------------------------------------------------------------------------
  registerTool(
    "get_cycle_collection",
    {
      description:
        'Get physiological cycles for a date range. Accepts ISO 8601 or relative dates ("today", "last 7 days", "this week"). Returns strain, calories, and heart rate data per cycle.',
      inputSchema: collectionInputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args: z.infer<typeof collectionInputSchema>) =>
      safeTool(() => getCycleCollection(client, args))
  );

  // -------------------------------------------------------------------------
  // Tool 7: get_sleep_by_id
  // -------------------------------------------------------------------------
  registerTool(
    "get_sleep_by_id",
    {
      description:
        "Get a single sleep record by its ID. Returns sleep stages, duration, respiratory rate, and performance scores.",
      inputSchema: stringIdSchema,
      annotations: { readOnlyHint: true },
    },
    async (args: z.infer<typeof stringIdSchema>) => safeTool(() => getSleepById(client, args.id))
  );

  // -------------------------------------------------------------------------
  // Tool 8: get_workout_by_id
  // -------------------------------------------------------------------------
  registerTool(
    "get_workout_by_id",
    {
      description:
        "Get a single workout record by its ID. Returns strain, heart rate zones, calories, and sport type. score.percent_recorded is raw: the live API has used 0-1 fractions, while WHOOP OpenAPI documents 0-100 percentages.",
      inputSchema: stringIdSchema,
      annotations: { readOnlyHint: true },
    },
    async (args: z.infer<typeof stringIdSchema>) => safeTool(() => getWorkoutById(client, args.id))
  );

  // -------------------------------------------------------------------------
  // Tool 9: get_cycle_by_id
  // -------------------------------------------------------------------------
  registerTool(
    "get_cycle_by_id",
    {
      description:
        "Get a single physiological cycle by its ID. Returns strain, calories, and heart rate data.",
      inputSchema: cycleIdSchema,
      annotations: { readOnlyHint: true },
    },
    async (args: z.infer<typeof cycleIdSchema>) => safeTool(() => getCycleById(client, args.id))
  );

  // -------------------------------------------------------------------------
  // Official direct cycle and historical activity lookups.
  // -------------------------------------------------------------------------
  registerTool(
    "get_sleep_for_cycle",
    {
      description:
        "Read the sleep associated with a physiological cycle ID directly from WHOOP API v2.",
      inputSchema: cycleIdSchema,
      annotations: { readOnlyHint: true },
    },
    (args) => safeTool(() => getSleepForCycle(client, args.id))
  );
  registerTool(
    "get_recovery_for_cycle",
    {
      description:
        "Read the recovery associated with a physiological cycle ID directly from WHOOP API v2.",
      inputSchema: cycleIdSchema,
      annotations: { readOnlyHint: true },
    },
    (args) => safeTool(() => getRecoveryForCycle(client, args.id))
  );
  registerTool(
    "get_activity_id_mapping",
    {
      description:
        "Resolve a historical v1 numeric sleep or workout activity ID to its v2 UUID. Does not read activity data.",
      inputSchema: numericIdSchema,
      annotations: { readOnlyHint: true },
    },
    (args) => safeTool(() => getActivityIdMapping(client, args.id))
  );

  // -------------------------------------------------------------------------
  // Tool 10: get_weekly_summary
  // -------------------------------------------------------------------------
  registerTool(
    "get_weekly_summary",
    {
      description:
        "Get a summarized health report for one week: average recovery, HRV, RHR, sleep duration (time asleep) and quality, workout count with average and highest strain, plus recovery trend direction (null with fewer than four measured days, by this server's rule). Strain is not a linear scale: never add strains up; the load of a day is its own day strain. The week is seven local days, each named by the day you woke up. A value without data is null. Workout figures rest on the workouts that have a score; totals_complete is false while any has none. The strain of the day that is not over is left out. warnings names any WHOOP source that could not be read in full.",
      inputSchema: z.strictObject({
        week_start: z
          .string()
          .optional()
          .describe(
            'First of the seven days. Accepts ISO 8601 or relative expressions like "last week", "this week". Defaults to most recent Monday.'
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: { week_start?: string }) => safeTool(() => getWeeklySummary(client, args))
  );

  // -------------------------------------------------------------------------
  // Tool 11: compare_periods
  // -------------------------------------------------------------------------
  registerTool(
    "compare_periods",
    {
      description:
        "Compare health metrics between two time periods: average recovery, sleep (time asleep) and strain of each, and what changed from the first to the second. A period is a range of local days of up to 90 days, both bounds included; a day is named by when you woke up. A time given for a bound counts for its date as written, but an end at exactly midnight closes the day before. A period that has already started may extend past today; averages use only measured days up to today. Averages without data are null, not zero, and then there is no change or direction. Recovery and sleep change in percent (change_pct); strain, which is not a linear scale, changes in points (change_points): never turn it into a percentage. The strain of the day that is not over is left out. warnings names any WHOOP source that could not be read in full.",
      inputSchema: z.strictObject({
        period_a_start: isoDateString.describe("First day of the first period, YYYY-MM-DD."),
        period_a_end: isoDateString.describe("Last day of the first period, included."),
        period_b_start: isoDateString.describe("First day of the second period, YYYY-MM-DD."),
        period_b_end: isoDateString.describe("Last day of the second period, included."),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: {
      period_a_start: string;
      period_a_end: string;
      period_b_start: string;
      period_b_end: string;
    }) => safeTool(() => comparePeriods(client, args))
  );

  // -------------------------------------------------------------------------
  // Tool 12: get_trend
  // -------------------------------------------------------------------------
  registerTool(
    "get_trend",
    {
      description: `Analyze one health metric over the last local days, today included: direction${aggregate ? " and variability" : ", variability and anomalies"} by linear regression. Direction is improving/declining for metrics with a better direction (lower is better for resting heart rate and respiratory rate) and rising/falling for strain and skin temperature; stable when there is no confident trend. The slope is the change per day. ${aggregate ? "" : "Values and their dates run oldest first; "}sleep_duration is hours asleep; strain and steps of the day that is not over are left out. With fewer than four measured days status is insufficient_data and trend is null${aggregate ? "" : ", while the values stay, and from two measured days on their statistics"}; the limit of four is this server's rule, not a WHOOP standard. warnings names any WHOOP source that could not be read in full.`,
      inputSchema: z.strictObject({
        metric: z
          .enum([
            "recovery",
            "hrv",
            "rhr",
            "spo2",
            "skin_temp",
            "respiratory_rate",
            "sleep_duration",
            "sleep_performance",
            "strain",
            "steps",
          ])
          .describe("The health metric to analyze."),
        days: z
          .number()
          .int()
          .min(7)
          .max(90)
          .optional()
          .describe("Number of days to analyze (7-90). Default: 30."),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: { metric: TrendMetric; days?: number }) => safeTool(() => getTrend(client, args))
  );

  // -------------------------------------------------------------------------
  // Tool 13: get_today
  // -------------------------------------------------------------------------
  registerTool(
    "get_today",
    {
      description:
        "Get today's complete health snapshot in one call: recovery score, last night's sleep, strain and steps of the current cycle, and the latest workout. recovery and sleep are only of a night known to have ended on the local day in date. When the latest night is another one, last_recorded_night holds it with its own date and must not be told as today's: after midnight before the next sleep, after a journey across the date line, or while the sleep cannot be read, when date_estimated is true. Sections without data are null, and the summary names each source that is missing, pending, stale or failed. While WHOOP has not scored the cycle, day_strain is null and steps still count.",
      annotations: { readOnlyHint: true },
    },
    async () => safeTool(() => getToday(client))
  );

  // -------------------------------------------------------------------------
  // Tool 14: get_calendar
  // -------------------------------------------------------------------------
  registerTool(
    "get_calendar",
    {
      description:
        "Get a day-by-day grid of recovery, sleep, strain and steps. Days are local days, named by the day you woke up; sleep_hours is time asleep. While cycle_complete is false, strain and steps are the totals so far and stay out of the averages. warnings names any WHOOP source that could not be read in full. For every daily metric with personal norms, use get_daily_metrics.",
      inputSchema: z.strictObject({
        days: z
          .number()
          .int()
          .min(1)
          .max(90)
          .optional()
          .describe("Number of days to show. Default: 7. Max: 90."),
        start: z
          .string()
          .optional()
          .describe(
            'First day to show: a date (YYYY-MM-DD) or an expression such as "last week". The grid then runs forward for `days` days, but not past today.'
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args: { days?: number; start?: string }) => safeTool(() => getCalendar(client, args))
  );

  // -------------------------------------------------------------------------
  // MCP Resources
  // -------------------------------------------------------------------------
  registerTool(
    "get_baselines",
    {
      description: `Personal distributions for HRV, resting heart rate, respiratory rate, sleep and recovery over the local days before today${aggregate ? "" : ", and where the latest value lies in them. latest_date dates that value, which can be older than today"}. warnings names any WHOOP source that could not be read in full. Not medical advice.`,
      inputSchema: baselinesInputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args) => safeTool(() => getBaselines(client, args))
  );
  registerTool(
    "get_sleep_debt",
    {
      description: `Observed ${aggregate ? "sleep deficit, total and nightly average," : "nightly sleep deficits, standing debt"} and local clock consistency over whole local days, today included. Deficit sum is not outstanding debt or a recovery prediction. warnings names any WHOOP source that could not be read in full.`,
      inputSchema: sleepDebtInputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args) => safeTool(() => getSleepDebt(client, args))
  );
  registerTool(
    "get_daily_metrics",
    {
      description: `Every daily WHOOP metric in one table, one row per WHOOP cycle, labelled with the local day you woke up: recovery (score, HRV, resting HR, SpO2, skin temperature), sleep (stages, need, performance, efficiency, consistency, respiratory rate, cycles, disturbances), naps, day strain, energy in kJ and kcal, heart rate, steps and workouts. A day on which two cycles end has two rows (get_calendar gives it one), so period.days counts rows, not calendar days. out_of_norm flags these metrics as high or low against your own previous 30 days: ${NORM_METRICS.join(", ")}. A recent open cycle outside the default calendar range is returned separately as current_cycle, never relabelled. Use it for any per-day question, comparison, chart or export.`,
      inputSchema: dailyMetricsInputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args) => safeTool(() => getDailyMetrics(client, args))
  );

  if (!options?.disableResources && privacyMode === "standard") {
    registerResources(server, client, options?.logger);
  }

  // -------------------------------------------------------------------------
  // MCP Prompts
  // -------------------------------------------------------------------------
  if (privacyMode === "standard") registerPrompts(server);

  return { server };
}
