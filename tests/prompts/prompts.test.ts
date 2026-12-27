/**
 * Tests for MCP Prompts.
 *
 * Verifies that:
 * - prompts/list returns all 5 prompts
 * - Each prompt has name, description, and argument schemas
 * - prompts/get for each prompt returns well-structured messages
 * - weekly_health_review accepts optional days argument
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWhoopServer } from "../../src/server.js";
import type { WhoopClient } from "../../src/api/client.js";
import { addDays, localDay } from "../../src/tools/analytics-utils.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import { regularWorld } from "../helpers/golden-worlds.js";
import { vi } from "vitest";

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

describe("MCP Prompts", () => {
  let client: Client;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    const mockWhoopClient: WhoopClient = {
      get: vi.fn().mockResolvedValue({ records: [] }),
    } as unknown as WhoopClient;

    const { server } = createWhoopServer(mockWhoopClient);
    const mcpClient = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await server.connect(serverTransport);
    await mcpClient.connect(clientTransport);

    client = mcpClient;
    cleanup = async () => {
      await mcpClient.close();
      await server.close();
    };
  });

  afterAll(async () => {
    await cleanup();
  });

  it("lists exactly 5 prompts", async () => {
    const result = await client.listPrompts();
    expect(result.prompts).toHaveLength(5);
  });

  it("lists prompts with correct names", async () => {
    const result = await client.listPrompts();
    const names = result.prompts.map((p) => p.name).sort();

    expect(names).toEqual([
      "health_check",
      "recovery_trend",
      "sleep_analysis",
      "weekly_health_review",
      "workout_recap",
    ]);
  });

  it("all prompts have descriptions", async () => {
    const result = await client.listPrompts();
    for (const prompt of result.prompts) {
      expect(prompt.description).toBeDefined();
      expect(prompt.description!.length).toBeGreaterThan(10);
    }
  });

  it("weekly_health_review has optional days argument", async () => {
    const result = await client.listPrompts();
    const prompt = result.prompts.find((p) => p.name === "weekly_health_review");
    expect(prompt).toBeDefined();
    expect(prompt!.arguments).toBeDefined();
    expect(prompt!.arguments!.some((a) => a.name === "days")).toBe(true);
  });

  it("prompts/get for weekly_health_review returns messages", async () => {
    const result = await client.getPrompt({ name: "weekly_health_review", arguments: {} });
    expect(result.messages).toBeDefined();
    expect(result.messages.length).toBeGreaterThan(0);
    expect(result.messages[0]!.role).toBe("user");
  });

  it("prompts/get for weekly_health_review with days argument returns messages", async () => {
    const result = await client.getPrompt({
      name: "weekly_health_review",
      arguments: { days: "14" },
    });
    expect(result.messages).toBeDefined();
    expect(result.messages.length).toBeGreaterThan(0);
    // Messages should reference the days value
    const text = JSON.stringify(result.messages);
    expect(text).toContain("14");
  });

  it("prompts/get for sleep_analysis returns messages", async () => {
    const result = await client.getPrompt({ name: "sleep_analysis" });
    expect(result.messages).toBeDefined();
    expect(result.messages.length).toBeGreaterThan(0);
    expect(result.messages[0]!.role).toBe("user");
  });

  it("prompts/get for recovery_trend returns messages", async () => {
    const result = await client.getPrompt({ name: "recovery_trend" });
    expect(result.messages).toBeDefined();
    expect(result.messages.length).toBeGreaterThan(0);
    expect(result.messages[0]!.role).toBe("user");
  });

  // WHOOP: "Strain is not on a linear scale", so a sum of strains means nothing.
  it("never ask to add strains up", async () => {
    const { prompts } = await client.listPrompts();
    for (const { name } of prompts) {
      const { messages } = await client.getPrompt({ name });
      expect(JSON.stringify(messages), name).not.toMatch(/total[^.\\]*strain/i);
    }
  });

  it("prompts/get for workout_recap returns messages", async () => {
    const result = await client.getPrompt({ name: "workout_recap" });
    expect(result.messages).toBeDefined();
    expect(result.messages.length).toBeGreaterThan(0);
    expect(result.messages[0]!.role).toBe("user");
  });

  // The latest record can be of another day, and resources can be switched off.
  it("health_check asks get_today, which dates what it tells, and no resource", async () => {
    const { messages } = await client.getPrompt({ name: "health_check" });
    const text = JSON.stringify(messages);
    expect(text).toContain("get_today");
    expect(text).toContain("last_recorded_night");
    expect(text).not.toMatch(/resource|whoop:\/\//);
  });

  it("name only tools that the server has", async () => {
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    const { prompts } = await client.listPrompts();
    for (const { name } of prompts) {
      const { messages } = await client.getPrompt({ name });
      const named = JSON.stringify(messages).match(/\*\*(\w+)\*\*/g) ?? [];
      expect(named.length, name).toBeGreaterThan(0);
      for (const tool of named) expect(tools, name).toContain(tool.replaceAll("*", ""));
    }
  });

  /** The text of a prompt and the steps in which it names its tools. */
  async function stepsOf(name: string, args?: Record<string, string>): Promise<[string, string[]]> {
    const { messages } = await client.getPrompt({ name, arguments: args });
    const text = (messages[0]!.content as { text: string }).text;
    return [text, text.split("\n").filter((line) => /^\d+\. \*\*/.test(line))];
  }

  // A calendar week, a page of ten records and a trend of thirty days are three different windows.
  it.each([
    ["weekly_health_review", { days: "14" }, "14"],
    ["weekly_health_review", undefined, "7"],
    ["sleep_analysis", undefined, "14"],
    ["workout_recap", undefined, "14"],
  ])("%s asks for the days it is about: %j", async (name, args, days) => {
    const [, steps] = await stepsOf(name, args);

    const asked = steps.flatMap((step) => /days (\d+)/.exec(step)?.[1] ?? []);
    expect(new Set(asked)).toEqual(new Set([days]));
  });

  it.each(["0", "91", "-7", "7.5", "seven", "", "1e1"])(
    "weekly_health_review refuses to review %j days",
    async (days) => {
      const asked = client.getPrompt({ name: "weekly_health_review", arguments: { days } });

      await expect(asked).rejects.toThrow(/1 to 90/);
    }
  );

  it("weekly_health_review asks for a trend only where there can be one", async () => {
    const [short] = await stepsOf("weekly_health_review", { days: "6" });
    const [week] = await stepsOf("weekly_health_review", { days: "7" });

    expect(week).toContain("improving, declining, stable");
    expect(short).not.toMatch(/improving|declining/);
    expect(short).toMatch(/a trend needs at least 7 days/);
  });

  it("name what can be incomplete", async () => {
    for (const name of ["weekly_health_review", "sleep_analysis", "workout_recap"]) {
      const [text] = await stepsOf(name);
      expect(text, name).toMatch(/warnings/);
    }
  });

  it("weekly_health_review asks for no trend over fewer days than get_trend takes", async () => {
    const { tools } = await client.listTools();
    const trend = tools.find((tool) => tool.name === "get_trend")!;
    const { minimum } = trend.inputSchema.properties!["days"] as { minimum: number };

    const [short] = await stepsOf("weekly_health_review", { days: String(minimum - 1) });
    const [week] = await stepsOf("weekly_health_review", { days: String(minimum) });

    expect(short).not.toContain("get_trend");
    expect(week).toContain("get_trend");
  });

  it("workout_recap asks for the recovery it speaks of, and draws no cause from it", async () => {
    const [text, steps] = await stepsOf("workout_recap");

    expect(steps.some((step) => /get_trend\*\*.*recovery/.test(step))).toBe(true);
    expect(text).not.toContain("sustainable");
    expect(text).toContain("does not show that one caused the other");
  });

  it("prompt messages contain relevant tool/resource references", async () => {
    const result = await client.getPrompt({ name: "weekly_health_review", arguments: {} });
    const text = JSON.stringify(result.messages);
    // Should mention recovery, sleep, or workout tools
    expect(text).toMatch(/recovery|sleep|workout/i);
  });
});

/**
 * The texts are followed as an assistant would follow them, because words that look
 * alike ("days 14", "last 14 days") can still mean other days.
 */
describe("the tools of a prompt, called as it says", () => {
  type Answer = Record<string, unknown> & { period?: { start: string; end: string } };
  type Call = (name: string, args: object) => Promise<Answer>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Everything recorded at one offset, and walks on both sides of the first day of the last two weeks. */
  function livingAt(offset: string): WhoopWorld {
    const world = regularWorld();
    const [walk] = world.workouts;
    world.workouts = [];
    for (const { start, end } of world.sleeps.filter((sleep) => !sleep.nap))
      for (const at of [Date.parse(start) - 2 * 3_600_000, Date.parse(end) + 3_600_000])
        world.workouts.push({
          ...structuredClone(walk!),
          id: `walk-${at}`,
          start: new Date(at).toISOString(),
          end: new Date(at + 1_800_000).toISOString(),
        });
    for (const record of [...world.cycles, ...world.sleeps, ...world.workouts])
      record.timezone_offset = offset;
    return world;
  }

  async function withServer<T>(
    world: WhoopWorld,
    work: (client: Client, call: Call) => Promise<T>
  ): Promise<T> {
    const { server } = createWhoopServer(createFakeWhoop(world));
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    await client.connect(clientSide);
    try {
      return await work(client, async (name, args) => {
        const result = await client.callTool({ name, arguments: { ...args } });
        expect(result.isError, name).not.toBe(true);
        return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as Answer;
      });
    } finally {
      await client.close();
      await server.close();
    }
  }

  interface Walk {
    day: string;
    start: string;
  }

  /** What each step of the prompt covers: its first and last local day, and how many workouts. */
  async function covered(
    client: Client,
    call: Call,
    name: string,
    offset: string
  ): Promise<Array<{ step: string; start: string; end: string; workouts?: number }>> {
    const { messages } = await client.getPrompt({ name });
    const text = (messages[0]!.content as { text: string }).text;
    const steps = text.split("\n").filter((line) => /^\d+\. \*\*/.test(line));
    const days = Number(/get_daily_metrics\*\* with days (\d+)/.exec(text)![1]);
    const table = await call("get_daily_metrics", { days });
    const rows = table["days"] as Array<{ workouts: number }>;
    const { start, end } = table.period!;

    const told = [];
    for (const step of steps) {
      if (step.includes("get_daily_metrics")) {
        const workouts = rows.reduce((total, row) => total + row.workouts, 0);
        told.push({ step, start, end, workouts });
      } else if (step.includes("get_trend")) {
        const metric = /"(\w+)"/.exec(step)![1];
        told.push({ step, ...(await call("get_trend", { metric, days })).period! });
      } else if (step.includes("get_weekly_summary")) {
        expect(step).toMatch(/twice.*period\.start.*seven days later/);
        const weeks = [
          await call("get_weekly_summary", { week_start: start }),
          await call("get_weekly_summary", { week_start: addDays(start, 7) }),
        ];
        const counts = weeks.map((week) => (week["workouts"] as { count: number }).count);
        const [first, last] = [weeks[0]!["week_start"], weeks[1]!["week_end"]] as [string, string];
        told.push({ step, start: first, end: last, workouts: counts[0]! + counts[1]! });
      } else {
        const since = /start "([^"]+)"/.exec(step)![1];
        const page = await call("get_workout_collection", { start: since, limit: 25 });
        const next = page["next_token"];
        const more = next
          ? await call("get_workout_collection", { start: since, limit: 25, nextToken: next })
          : { records: [] };
        const walks = [...(page["records"] as Walk[]), ...(more["records"] as Walk[])];
        const dates = walks.map((walk) => localDay(walk.start, offset)).sort();
        told.push({ step, start: dates[0]!, end: dates.at(-1)!, workouts: walks.length });
      }
    }
    return told;
  }

  it.each([
    ["east of UTC, where the next day has begun", "+02:00", "2026-04-15T23:30:00.000Z"],
    ["west of UTC, where the day before still runs", "-05:00", "2026-04-16T02:00:00.000Z"],
    ["on the day of UTC", "+02:00", "2026-04-15T13:00:00.000Z"],
  ])("cover the same local days and workouts %s", async (_, offset, now) => {
    vi.setSystemTime(new Date(now));

    await withServer(livingAt(offset), async (client, call) => {
      for (const name of ["weekly_health_review", "sleep_analysis", "workout_recap"]) {
        const told = await covered(client, call, name, offset);
        const [{ start, end, workouts }] = told as [(typeof told)[number]];
        for (const step of told) {
          expect(step, name).toMatchObject({ start, end });
          if (step.workouts !== undefined) expect(step, name).toMatchObject({ workouts });
        }
      }
    });
  });
});
