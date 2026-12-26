/**
 * Tests for MCP Prompts.
 *
 * Verifies that:
 * - prompts/list returns all 5 prompts
 * - Each prompt has name, description, and argument schemas
 * - prompts/get for each prompt returns well-structured messages
 * - weekly_health_review accepts optional days argument
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWhoopServer } from "../../src/server.js";
import type { WhoopClient } from "../../src/api/client.js";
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
  ])("%s asks every tool for the same days: %j", async (name, args, days) => {
    const [text, steps] = await stepsOf(name, args);

    for (const step of steps) expect(step).toMatch(new RegExp(`days ${days}\\b|last ${days} days`));
    expect(text).not.toContain("get_weekly_summary");
  });

  it.each(["weekly_health_review", "sleep_analysis", "workout_recap"])(
    "%s reads every page of the records it asks for",
    async (name) => {
      const [, steps] = await stepsOf(name);

      for (const step of steps.filter((line) => /_collection\*\*/.test(line))) {
        expect(step).toContain("limit 25");
        expect(step).toMatch(/next_token.*nextToken/);
      }
    }
  );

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
