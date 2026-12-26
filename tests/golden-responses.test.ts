/**
 * Golden responses: the exact answer of every tool, called over MCP against
 * invented accounts, compared with the files in tests/golden.
 *
 * They record what the tools answer today, known defects included, so that a
 * restructuring which should change nothing can prove it, and a deliberate
 * change shows up as a readable diff. After a deliberate change, run
 * `npx vitest run tests/golden-responses.test.ts -u` and review that diff.
 */

import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWhoopServer } from "../src/server.js";
import type { PrivacyMode } from "../src/privacy.js";
import { createFakeWhoop, LEGACY_ACTIVITY, type WhoopWorld } from "./helpers/fake-whoop.js";
import {
  bandOffWorld,
  dailyNapsWorld,
  emptyWorld,
  farEastWorld,
  GOLDEN_NOW,
  irregularWorld,
  lateShiftWorld,
  outageWorld,
  pendingWorld,
  regularWorld,
  secondSleepWorld,
  steadyChangeWorld,
} from "./helpers/golden-worlds.js";

interface Call {
  tool: string;
  args?: Record<string, unknown>;
  /** Tells apart several calls of one tool within a scenario. */
  variant?: string;
}

interface Scenario {
  world: WhoopWorld;
  calls: Call[];
  privacyMode?: PrivacyMode;
}

const GOLDEN_DIR = fileURLToPath(new URL("./golden", import.meta.url));

const TREND_METRICS = [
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
];

const LAST_WEEK_AND_THIS_WEEK = {
  period_a_start: "2026-04-06",
  period_a_end: "2026-04-12",
  period_b_start: "2026-04-13",
  period_b_end: "2026-04-15",
};

/** The eight tools that compute something, asked the same way in every scenario. */
function analytics(days = 3): Call[] {
  return [
    { tool: "get_today" },
    { tool: "get_daily_metrics", args: { days } },
    { tool: "get_calendar", args: { days: Math.max(days, 7) } },
    { tool: "get_weekly_summary" },
    { tool: "get_weekly_summary", args: { week_start: "last week" }, variant: "last-week" },
    { tool: "compare_periods", args: LAST_WEEK_AND_THIS_WEEK },
    { tool: "get_trend", args: { metric: "recovery", days: 14 }, variant: "recovery" },
    { tool: "get_trend", args: { metric: "steps", days: 14 }, variant: "steps" },
    { tool: "get_baselines" },
    { tool: "get_sleep_debt", args: { days: 7 } },
  ];
}

/** Every trend metric over the default 30 days. */
function trends(variant: string): Call[] {
  return TREND_METRICS.map((metric) => ({
    tool: "get_trend",
    args: { metric },
    variant: `${metric}-${variant}`,
  }));
}

/** The tools that pass WHOOP records through. */
const RECORDS: Call[] = [
  { tool: "get_profile" },
  { tool: "get_body_measurement" },
  { tool: "get_recovery_collection", args: { limit: 2 } },
  { tool: "get_recovery_collection", args: { limit: 2, nextToken: "44" }, variant: "last-page" },
  { tool: "get_sleep_collection", args: { start: "yesterday", end: "yesterday" } },
  { tool: "get_sleep_collection", args: { start: "someday" }, variant: "bad-date" },
  { tool: "get_workout_collection", args: { limit: 3 } },
  {
    tool: "get_cycle_collection",
    args: { start: "2026-04-12T00:00:00+02:00", end: "2026-04-14T00:00:00+02:00" },
  },
  { tool: "get_sleep_by_id", args: { id: "00000000-0000-4000-8000-000000001001" } },
  { tool: "get_sleep_by_id", args: { id: "no-such-sleep" }, variant: "unknown" },
  { tool: "get_workout_by_id", args: { id: "00000000-0000-4000-8000-000000004002" } },
  { tool: "get_cycle_by_id", args: { id: 5005 } },
  { tool: "get_cycle_by_id", args: { id: -5000 }, variant: "negative-id" },
  { tool: "get_sleep_for_cycle", args: { id: -5003 } },
  { tool: "get_recovery_for_cycle", args: { id: -5003 } },
  { tool: "get_activity_id_mapping", args: { id: LEGACY_ACTIVITY.v1 } },
];

/** Defaults, longer ranges and explicit dates, asked only of the regular month. */
const REGULAR_VARIANTS: Call[] = [
  { tool: "get_calendar", args: { days: 5, start: "2026-03-27" }, variant: "clock-change" },
  { tool: "get_calendar", args: { days: 31 }, variant: "31-days" },
  { tool: "get_calendar", args: { start: "2026-05-01" }, variant: "future" },
  { tool: "get_daily_metrics", args: { days: 3, start: "2026-03-28" }, variant: "clock-change" },
  { tool: "get_weekly_summary", args: { week_start: "2026-03-23" }, variant: "clock-change" },
  {
    tool: "compare_periods",
    args: { ...LAST_WEEK_AND_THIS_WEEK, period_b_start: "2026-04-10" },
    variant: "overlap",
  },
  { tool: "get_sleep_debt", args: { days: 40 }, variant: "40-days" },
  ...trends("30-days"),
];

/** The five tools of aggregate mode, which answers without daily values. */
const AGGREGATE: Call[] = [
  { tool: "get_weekly_summary" },
  { tool: "get_weekly_summary", variant: "last-week", args: { week_start: "last week" } },
  { tool: "compare_periods", args: LAST_WEEK_AND_THIS_WEEK },
  {
    tool: "compare_periods",
    variant: "whole-weeks",
    args: {
      period_a_start: "2026-03-30",
      period_a_end: "2026-04-05",
      period_b_start: "2026-04-06",
      period_b_end: "2026-04-12",
    },
  },
  { tool: "get_trend", args: { metric: "recovery" } },
  { tool: "get_baselines" },
  { tool: "get_sleep_debt" },
];

const SCENARIOS: Record<string, Scenario> = {
  regular: { world: regularWorld(), calls: [...RECORDS, ...analytics(), ...REGULAR_VARIANTS] },
  // Ninety days with a nap each: 180 sleep records, once cut off at 100.
  "daily-naps": {
    world: dailyNapsWorld(),
    calls: [
      { tool: "get_trend", args: { metric: "sleep_duration", days: 90 } },
      {
        tool: "compare_periods",
        args: {
          period_a_start: "2026-01-12",
          period_a_end: "2026-01-14",
          period_b_start: "2026-01-15",
          period_b_end: "2026-04-14",
        },
      },
    ],
  },
  "far-east": { world: farEastWorld(), calls: analytics() },
  "late-shift": {
    world: lateShiftWorld(),
    // One day holds only today, so yesterday's still open cycle comes separately.
    calls: [
      ...analytics(),
      { tool: "get_daily_metrics", args: { days: 1 }, variant: "open-cycle" },
    ],
  },
  // Without their sleeps the cycles are dated by their recoveries, in every tool alike.
  "late-shift-sleep-outage": {
    world: { ...lateShiftWorld(), outages: ["/v2/activity/sleep"] },
    calls: analytics(),
  },
  "steady-change": { world: steadyChangeWorld(), calls: [...analytics(), ...trends("30-days")] },
  "second-sleep": { world: secondSleepWorld(), calls: analytics() },
  "pending-scores": { world: pendingWorld(), calls: analytics() },
  "band-off": { world: bandOffWorld(), calls: analytics() },
  "new-account": { world: emptyWorld(), calls: analytics() },
  irregular: { world: irregularWorld(), calls: analytics(10) },
  "sleep-outage": { world: outageWorld("/v2/activity/sleep"), calls: analytics() },
  "full-outage": {
    world: outageWorld("/v2/activity/sleep", "/v2/activity/workout", "/v2/cycle", "/v2/recovery"),
    calls: analytics(),
  },
  aggregate: { world: regularWorld(), calls: AGGREGATE, privacyMode: "aggregate" },
  "aggregate-new-account": { world: emptyWorld(), calls: AGGREGATE, privacyMode: "aggregate" },
  "aggregate-sleep-outage": {
    world: outageWorld("/v2/activity/sleep"),
    calls: AGGREGATE,
    privacyMode: "aggregate",
  },
};

const TOOL_LISTS: Record<string, PrivacyMode> = {
  "tools/standard.json": "standard",
  "tools/aggregate.json": "aggregate",
};

function goldenName(scenario: string, call: Call): string {
  return `${scenario}/${call.tool}${call.variant ? `.${call.variant}` : ""}.json`;
}

function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function connect(world: WhoopWorld, privacyMode: PrivacyMode = "standard"): Promise<Client> {
  const { server } = createWhoopServer(createFakeWhoop(world), { privacyMode });
  const client = new Client({ name: "golden", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

/** The answer as the client reads it. Success and failure cannot look alike. */
async function ask(client: Client, call: Call): Promise<string> {
  const result = await client.callTool({ name: call.tool, arguments: call.args ?? {} });
  const [content] = result.content as Array<{ type: string; text: string }>;
  if (result.isError) return toJson({ isError: true, text: content!.text });
  expect(JSON.parse(content!.text)).toEqual(result.structuredContent);
  return `${content!.text}\n`;
}

beforeAll(() => {
  // Only the clock stands still; the pauses between WHOOP pages stay real.
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});

// First, because Vitest silently writes a missing file outside CI: without this
// check a deleted golden file would come back holding whatever is answered now.
it("keeps exactly one golden file per call", () => {
  const files = existsSync(GOLDEN_DIR)
    ? readdirSync(GOLDEN_DIR, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => `${entry.parentPath.replaceAll("\\", "/").split("/").pop()}/${entry.name}`)
    : [];
  const calls = Object.entries(SCENARIOS).flatMap(([scenario, { calls }]) =>
    calls.map((call) => goldenName(scenario, call))
  );
  expect(files.sort()).toEqual([...calls, ...Object.keys(TOOL_LISTS)].sort());
});

describe.each(Object.entries(TOOL_LISTS))("%s", (file, privacyMode) => {
  it("lists the same tools and contracts", async () => {
    const client = await connect(emptyWorld(), privacyMode);
    const { tools } = await client.listTools();
    await client.close();
    await expect(toJson(tools)).toMatchFileSnapshot(`${GOLDEN_DIR}/${file}`);

    // Every listed tool has at least one golden answer.
    const asked = Object.values(SCENARIOS)
      .filter((scenario) => (scenario.privacyMode ?? "standard") === privacyMode)
      .flatMap((scenario) => scenario.calls.map((call) => call.tool));
    expect([...new Set(asked)].sort()).toEqual(tools.map((tool) => tool.name).sort());
  });
});

describe.each(Object.entries(SCENARIOS))("%s", (name, { world, calls, privacyMode }) => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(world, privacyMode);
  });
  afterAll(() => client.close());

  it.each(calls.map((call) => [goldenName(name, call), call] as const))(
    "%s",
    async (file, call) => {
      await expect(await ask(client, call)).toMatchFileSnapshot(`${GOLDEN_DIR}/${file}`);
    }
  );
});
