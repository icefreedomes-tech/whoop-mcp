import { describe, it, expect, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWhoopServer } from "../src/server.js";
import type { WhoopClient } from "../src/api/client.js";
import { sleepFixture, recoveryFixture, cycleFixture } from "./helpers/analytics-fixtures.js";

const mapping = { v2_activity_id: "ecfc6a15-4661-442f-a9a4-f160dd7afae8" };
const cases = [
  { name: "get_cycle_by_id", path: "/v2/cycle/1", expected: cycleFixture(1) },
  { name: "get_sleep_for_cycle", path: "/v2/cycle/1/sleep", expected: sleepFixture(1) },
  { name: "get_recovery_for_cycle", path: "/v2/cycle/1/recovery", expected: recoveryFixture(1) },
  { name: "get_activity_id_mapping", path: "/v1/activity-mapping/1", expected: mapping },
];

async function runConnected(
  aggregate: boolean,
  run: (client: Client, get: ReturnType<typeof vi.fn>) => Promise<void>
): Promise<void> {
  const get = vi.fn(async (path: string) => {
    const item = cases.find(
      (entry) =>
        entry.path === path ||
        (entry.name !== "get_activity_id_mapping" && entry.path.replace("/1", "/-1") === path)
    );
    if (!item) throw new Error("unexpected API endpoint");
    if (!path.includes("/-1")) return item.expected;
    return {
      ...item.expected,
      ...(item.name === "get_cycle_by_id" ? { id: -1 } : { cycle_id: -1 }),
    };
  });
  const { server } = createWhoopServer({ get } as unknown as WhoopClient, {
    privacyMode: aggregate ? "aggregate" : "standard",
  });
  const client = new Client({ name: "api-coverage", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  try {
    await run(client, get);
  } finally {
    await client.close();
    await server.close();
  }
}

describe("official WHOOP read API coverage", () => {
  it.each(cases)(
    "$name calls the documented route and preserves the record",
    async ({ name, path, expected }) => {
      await runConnected(false, async (client, get) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === name);
        expect(tool?.annotations?.readOnlyHint).toBe(true);
        const result = await client.callTool({ name, arguments: { id: 1 } });
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toEqual(expected);
        expect(get).toHaveBeenCalledWith(path);
      });
    }
  );
  it("keeps all record lookups out of aggregate mode", async () => {
    await runConnected(true, async (client, get) => {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      for (const { name } of cases) expect(names).not.toContain(name);
      expect(get).not.toHaveBeenCalled();
    });
  });
});

describe("signed cycle IDs", () => {
  it.each(cases.filter(({ name }) => name !== "get_activity_id_mapping"))(
    "$name accepts signed cycle IDs but rejects fractional or string IDs",
    async ({ name, path }) => {
      await runConnected(false, async (client, get) => {
        const result = await client.callTool({ name, arguments: { id: -1 } });
        expect(result.isError).not.toBe(true);
        expect(get).toHaveBeenCalledWith(path.replace("/1", "/-1"));
        expect(result.structuredContent).toMatchObject(
          name === "get_cycle_by_id" ? { id: -1 } : { cycle_id: -1 }
        );
        get.mockClear();
        for (const id of [-1.5, "../1", Number.MAX_SAFE_INTEGER + 1]) {
          const invalid = await client.callTool({ name, arguments: { id } });
          expect(invalid.isError).toBe(true);
        }
        expect(get).not.toHaveBeenCalled();
      });
    }
  );

  it("preserves positive legacy mapping validation", async () => {
    await runConnected(false, async (client, get) => {
      const result = await client.callTool({
        name: "get_activity_id_mapping",
        arguments: { id: -1 },
      });
      expect(result.isError).toBe(true);
      expect(get).not.toHaveBeenCalled();
    });
  });
});
