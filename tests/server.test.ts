import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWhoopServer } from "../src/server.js";
import type { WhoopClient } from "../src/api/client.js";
import { WhoopApiError, WhoopNetworkError, WhoopAuthError } from "../src/api/client.js";
import { WhoopTokenError } from "../src/api/errors.js";
import type {
  UserProfile,
  BodyMeasurement,
  RecoveryCollection,
  SleepCollection,
  WorkoutCollection,
  CycleCollection,
  Sleep,
  Workout,
  Cycle,
} from "../src/api/types.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PROFILE_FIXTURE: UserProfile = {
  user_id: 12345,
  email: "jane@example.com",
  first_name: "Jane",
  last_name: "Doe",
};

const BODY_MEASUREMENT_FIXTURE: BodyMeasurement = {
  height_meter: 1.78,
  weight_kilogram: 75.5,
  max_heart_rate: 195,
};

const RECOVERY_FIXTURE: RecoveryCollection = {
  records: [
    {
      cycle_id: 100,
      sleep_id: "sleep-1",
      user_id: 12345,
      created_at: "2026-04-10T08:00:00.000Z",
      updated_at: "2026-04-10T08:30:00.000Z",
      score_state: "SCORED",
      score: {
        user_calibrating: false,
        recovery_score: 85,
        resting_heart_rate: 52,
        hrv_rmssd_milli: 65.3,
        spo2_percentage: 97.5,
        skin_temp_celsius: 33.2,
      },
    },
  ],
};

const SLEEP_FIXTURE: SleepCollection = {
  records: [
    {
      id: "sleep-1",
      cycle_id: 100,
      user_id: 12345,
      created_at: "2026-04-10T06:00:00.000Z",
      updated_at: "2026-04-10T06:30:00.000Z",
      start: "2026-04-09T23:00:00.000Z",
      end: "2026-04-10T06:00:00.000Z",
      timezone_offset: "-04:00",
      nap: false,
      score_state: "SCORED",
      score: {
        stage_summary: {
          total_in_bed_time_milli: 25200000,
          total_awake_time_milli: 1800000,
          total_no_data_time_milli: 0,
          total_light_sleep_time_milli: 9000000,
          total_slow_wave_sleep_time_milli: 7200000,
          total_rem_sleep_time_milli: 7200000,
          sleep_cycle_count: 4,
          disturbance_count: 2,
        },
        sleep_needed: {
          baseline_milli: 28800000,
          need_from_sleep_debt_milli: 0,
          need_from_recent_strain_milli: 1800000,
          need_from_recent_nap_milli: 0,
        },
        respiratory_rate: 15.2,
        sleep_performance_percentage: 92,
        sleep_consistency_percentage: 85,
        sleep_efficiency_percentage: 93,
      },
    },
  ],
};

const WORKOUT_FIXTURE: WorkoutCollection = {
  records: [
    {
      id: "workout-1",
      user_id: 12345,
      created_at: "2026-04-10T18:00:00.000Z",
      updated_at: "2026-04-10T19:00:00.000Z",
      start: "2026-04-10T17:00:00.000Z",
      end: "2026-04-10T18:00:00.000Z",
      timezone_offset: "-04:00",
      sport_name: "Running",
      score_state: "SCORED",
      score: {
        strain: 14.2,
        average_heart_rate: 155,
        max_heart_rate: 182,
        kilojoule: 2100,
        percent_recorded: 1,
        zone_durations: {
          zone_zero_milli: 0,
          zone_one_milli: 120000,
          zone_two_milli: 600000,
          zone_three_milli: 1200000,
          zone_four_milli: 900000,
          zone_five_milli: 180000,
        },
        distance_meter: 8500,
        altitude_gain_meter: 45,
        altitude_change_meter: 2,
      },
    },
  ],
};

const CYCLE_FIXTURE: CycleCollection = {
  records: [
    {
      id: 200,
      user_id: 12345,
      created_at: "2026-04-10T00:00:00.000Z",
      updated_at: "2026-04-10T23:59:59.000Z",
      start: "2026-04-10T00:00:00.000Z",
      end: "2026-04-10T23:59:59.000Z",
      timezone_offset: "-04:00",
      score_state: "SCORED",
      score: {
        strain: 12.5,
        kilojoule: 9500,
        average_heart_rate: 68,
        max_heart_rate: 182,
      },
    },
  ],
};

// ---------------------------------------------------------------------------
// Individual record fixtures
// ---------------------------------------------------------------------------

const SLEEP_BY_ID_FIXTURE: Sleep = SLEEP_FIXTURE.records[0];
const WORKOUT_BY_ID_FIXTURE: Workout = WORKOUT_FIXTURE.records[0];
const CYCLE_BY_ID_FIXTURE: Cycle = CYCLE_FIXTURE.records[0];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Endpoint-to-fixture mapping for the mock client */
const ENDPOINT_FIXTURES: Record<string, unknown> = {
  "/v2/user/profile/basic": PROFILE_FIXTURE,
  "/v2/user/measurement/body": BODY_MEASUREMENT_FIXTURE,
  "/v2/recovery": RECOVERY_FIXTURE,
  "/v2/activity/sleep": SLEEP_FIXTURE,
  "/v2/activity/workout": WORKOUT_FIXTURE,
  "/v2/cycle": CYCLE_FIXTURE,
};

/** Prefix-to-fixture mapping for individual record lookups */
const ID_LOOKUP_PREFIXES: Array<{ prefix: string; fixture: unknown }> = [
  { prefix: "/v2/activity/sleep/", fixture: SLEEP_BY_ID_FIXTURE },
  { prefix: "/v2/activity/workout/", fixture: WORKOUT_BY_ID_FIXTURE },
  { prefix: "/v2/cycle/", fixture: CYCLE_BY_ID_FIXTURE },
];

/** Mock WhoopClient that returns fixture data based on the endpoint path */
function createMockClient(): WhoopClient {
  return {
    get: async <T>(path: string): Promise<T> => {
      // Strip query string to match base endpoint
      const basePath = path.split("?")[0];

      // Check exact match first (collection endpoints)
      const fixture = ENDPOINT_FIXTURES[basePath];
      if (fixture) {
        return fixture as T;
      }

      // Check prefix match for ID lookups
      for (const { prefix, fixture: idFixture } of ID_LOOKUP_PREFIXES) {
        if (basePath.startsWith(prefix)) {
          return idFixture as T;
        }
      }

      throw new Error(`Mock client: unexpected endpoint ${path}`);
    },
  };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("createWhoopServer", () => {
  let client: Client;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    const mockWhoopClient = createMockClient();
    const { server } = createWhoopServer(mockWhoopClient);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    client = new Client({ name: "test-client", version: "1.0.0" });

    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    cleanup = async () => {
      await client.close();
      await server.close();
    };
  });

  afterAll(async () => {
    await cleanup();
  });

  // -------------------------------------------------------------------------
  // Tool listing
  // -------------------------------------------------------------------------

  describe("tools/list", () => {
    it("returns all registered tools", async () => {
      const result = await client.listTools();

      expect(result.tools).toHaveLength(20);
    });

    it("returns tools with the correct names", async () => {
      const result = await client.listTools();
      const names = result.tools.map((t) => t.name).sort();

      expect(names).toEqual([
        "compare_periods",
        "get_activity_id_mapping",
        "get_baselines",
        "get_body_measurement",
        "get_calendar",
        "get_cycle_by_id",
        "get_cycle_collection",
        "get_daily_metrics",
        "get_profile",
        "get_recovery_collection",
        "get_recovery_for_cycle",
        "get_sleep_by_id",
        "get_sleep_collection",
        "get_sleep_debt",
        "get_sleep_for_cycle",
        "get_today",
        "get_trend",
        "get_weekly_summary",
        "get_workout_by_id",
        "get_workout_collection",
      ]);
    });

    it("every tool has a description", async () => {
      const result = await client.listTools();

      for (const tool of result.tools) {
        expect(tool.description).toBeTruthy();
        expect(typeof tool.description).toBe("string");
      }
    });

    it("every tool has readOnlyHint annotation", async () => {
      const result = await client.listTools();

      for (const tool of result.tools) {
        expect(tool.annotations?.readOnlyHint).toBe(true);
      }
    });

    it("every tool declares additionalProperties false and rejects unknown keys (N3)", async () => {
      const result = await client.listTools();
      expect(result.tools).toHaveLength(20);
      for (const tool of result.tools) {
        expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
        const call = await client.callTool({
          name: tool.name,
          arguments: { unexpected_extra_key: true },
        });
        expect(call.isError, tool.name).toBe(true);
      }
    });

    it("contains no em or en dashes in tool, resource, or prompt text (N8)", async () => {
      const dash = /[\u2013\u2014]/;
      const standardTools = (await client.listTools()).tools;
      for (const tool of standardTools) {
        expect(tool.description ?? "", tool.name).not.toMatch(dash);
        expect(JSON.stringify(tool.inputSchema), `${tool.name}.inputSchema`).not.toMatch(dash);
      }
      const resources = (await client.listResources()).resources;
      for (const resource of resources) {
        expect(resource.description ?? "", resource.uri).not.toMatch(dash);
      }
      const prompts = (await client.listPrompts()).prompts;
      for (const prompt of prompts) {
        expect(prompt.description ?? "", prompt.name).not.toMatch(dash);
        const rendered = await client.getPrompt({ name: prompt.name, arguments: {} });
        expect(JSON.stringify(rendered.messages), `${prompt.name}.messages`).not.toMatch(dash);
      }

      const { server: aggServer } = createWhoopServer(createMockClient(), {
        privacyMode: "aggregate",
      });
      const [cT, sT] = InMemoryTransport.createLinkedPair();
      const aggClient = new Client({ name: "agg-dash-test", version: "1.0.0" });
      await Promise.all([aggClient.connect(cT), aggServer.connect(sT)]);
      try {
        const aggTools = (await aggClient.listTools()).tools;
        expect(aggTools).toHaveLength(5);
        for (const tool of aggTools) {
          expect(tool.inputSchema.additionalProperties, `agg:${tool.name}`).toBe(false);
          expect(tool.description ?? "", `agg:${tool.name}`).not.toMatch(dash);
        }
      } finally {
        await aggClient.close();
        await aggServer.close();
      }
    });
  });

  // -------------------------------------------------------------------------
  // Input schemas — singleton tools (no params)
  // -------------------------------------------------------------------------

  describe("get_profile schema", () => {
    it("has an object input schema with no required properties", async () => {
      const result = await client.listTools();
      const tool = result.tools.find((t) => t.name === "get_profile");

      expect(tool).toBeDefined();
      expect(tool!.inputSchema.type).toBe("object");
    });
  });

  describe("get_body_measurement schema", () => {
    it("has an object input schema with no required properties", async () => {
      const result = await client.listTools();
      const tool = result.tools.find((t) => t.name === "get_body_measurement");

      expect(tool).toBeDefined();
      expect(tool!.inputSchema.type).toBe("object");
    });
  });

  // -------------------------------------------------------------------------
  // Input schemas — collection tools (start, end, limit, nextToken)
  // -------------------------------------------------------------------------

  const collectionTools = [
    "get_recovery_collection",
    "get_sleep_collection",
    "get_workout_collection",
    "get_cycle_collection",
  ];

  for (const toolName of collectionTools) {
    describe(`${toolName} schema`, () => {
      it("rejects a response cursor used as an argument instead of silently restarting", async () => {
        const typo = await client.callTool({ name: toolName, arguments: { next_token: "2" } });
        expect(typo.isError).toBe(true);
        const good = await client.callTool({ name: toolName, arguments: { nextToken: "2" } });
        expect(good.isError).not.toBe(true);
        const tool = (await client.listTools()).tools.find((t) => t.name === toolName);
        expect(tool?.inputSchema.additionalProperties).toBe(false);
      });

      it("rejects reversed bounds in the collection tool", async () => {
        const result = await client.callTool({
          name: toolName,
          arguments: { start: "2024-03-03", end: "2024-02-29" },
        });
        expect(result.isError).toBe(true);
      });

      it("has start, end, limit, and nextToken properties", async () => {
        const result = await client.listTools();
        const tool = result.tools.find((t) => t.name === toolName);

        expect(tool).toBeDefined();
        expect(tool!.inputSchema.type).toBe("object");

        const props = tool!.inputSchema.properties as Record<string, unknown>;
        expect(props).toHaveProperty("start");
        expect(props).toHaveProperty("end");
        expect(props).toHaveProperty("limit");
        expect(props).toHaveProperty("nextToken");
      });
    });
  }

  // -------------------------------------------------------------------------
  // Input schema — compare_periods (ISO 8601 regex validation)
  // -------------------------------------------------------------------------

  describe("compare_periods schema", () => {
    const validInput = {
      period_a_start: "2026-05-01T00:00:00.000Z",
      period_a_end: "2026-05-07T23:59:59.999Z",
      period_b_start: "2026-05-08T00:00:00.000Z",
      period_b_end: "2026-05-14T23:59:59.999Z",
    };

    it("accepts valid YYYY-MM-DD compare_periods inputs", async () => {
      const result = await client.callTool({
        name: "compare_periods",
        arguments: {
          period_a_start: "2026-05-01",
          period_a_end: "2026-05-07",
          period_b_start: "2026-05-08",
          period_b_end: "2026-05-14",
        },
      });
      // Schema accepts; handler may still error on data but not with a schema-validation message
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).not.toMatch(/Expected ISO 8601/);
    });

    it("accepts valid full ISO 8601 datetime compare_periods inputs", async () => {
      const result = await client.callTool({
        name: "compare_periods",
        arguments: validInput,
      });
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).not.toMatch(/Expected ISO 8601/);
    });

    it("rejects malformed compare_periods date input at schema level", async () => {
      const result = await client.callTool({
        name: "compare_periods",
        arguments: { ...validInput, period_a_start: "not-a-date" },
      });
      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toMatch(/Expected ISO 8601/);
      expect(content[0].text).toMatch(/period_a_start/);
    });

    it("rejects relative date expressions at schema level (compare_periods requires explicit ISO)", async () => {
      const result = await client.callTool({
        name: "compare_periods",
        arguments: { ...validInput, period_b_end: "last 7 days" },
      });
      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toMatch(/Expected ISO 8601/);
      expect(content[0].text).toMatch(/period_b_end/);
    });
  });

  // -------------------------------------------------------------------------
  // Tool handler behavior (real implementations)
  // -------------------------------------------------------------------------

  describe("tool handlers", () => {
    it("get_profile returns user profile as JSON text", async () => {
      const result = await client.callTool({
        name: "get_profile",
        arguments: {},
      });

      expect(result.isError).toBeFalsy();
      expect(result.content).toHaveLength(1);

      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as unknown;
      expect(parsed).toEqual(PROFILE_FIXTURE);
    });

    it("get_body_measurement returns body measurement as JSON text", async () => {
      const result = await client.callTool({
        name: "get_body_measurement",
        arguments: {},
      });

      expect(result.isError).toBeFalsy();
      expect(result.content).toHaveLength(1);

      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as unknown;
      expect(parsed).toEqual(BODY_MEASUREMENT_FIXTURE);
    });

    it("get_recovery_collection returns recovery data as JSON text", async () => {
      const result = await client.callTool({
        name: "get_recovery_collection",
        arguments: {},
      });

      expect(result.isError).toBeFalsy();
      expect(result.content).toHaveLength(1);

      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as unknown;
      expect(parsed).toEqual(RECOVERY_FIXTURE);
    });

    // Regression: an unrecognised date came back as "An unexpected error
    // occurred", so the model reported the WHOOP API as failing instead of
    // correcting its argument.
    it("explains an unrecognised date expression instead of a generic failure", async () => {
      const result = await client.callTool({
        name: "get_sleep_collection",
        arguments: { start: "last night" },
      });

      expect(result.isError).toBe(true);
      const text = (result.content as Array<{ type: string; text: string }>)[0].text;
      expect(text).toContain('Unrecognized date expression: "last night"');
      expect(text).toContain('"yesterday"');
      expect(text).not.toContain("unexpected error");
    });

    it("get_sleep_collection returns sleep data as JSON text", async () => {
      const result = await client.callTool({
        name: "get_sleep_collection",
        arguments: {},
      });

      expect(result.isError).toBeFalsy();
      expect(result.content).toHaveLength(1);

      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as unknown;
      expect(parsed).toEqual(SLEEP_FIXTURE);
    });

    it("get_workout_collection returns workout data as JSON text", async () => {
      const result = await client.callTool({
        name: "get_workout_collection",
        arguments: {},
      });

      expect(result.isError).toBeFalsy();
      expect(result.content).toHaveLength(1);

      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as unknown;
      expect(parsed).toEqual(WORKOUT_FIXTURE);
    });

    it("get_cycle_collection returns cycle data as JSON text", async () => {
      const result = await client.callTool({
        name: "get_cycle_collection",
        arguments: {},
      });

      expect(result.isError).toBeFalsy();
      expect(result.content).toHaveLength(1);

      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as unknown;
      expect(parsed).toEqual(CYCLE_FIXTURE);
    });

    it("get_sleep_by_id returns a single sleep record", async () => {
      const result = await client.callTool({
        name: "get_sleep_by_id",
        arguments: { id: "sleep-1" },
      });

      expect(result.isError).toBeFalsy();
      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as unknown;
      expect(parsed).toEqual(SLEEP_BY_ID_FIXTURE);
    });

    it("get_workout_by_id returns a single workout record", async () => {
      const result = await client.callTool({
        name: "get_workout_by_id",
        arguments: { id: "workout-1" },
      });

      expect(result.isError).toBeFalsy();
      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as unknown;
      expect(parsed).toEqual(WORKOUT_BY_ID_FIXTURE);
    });

    it("get_cycle_by_id returns a single cycle record", async () => {
      const result = await client.callTool({
        name: "get_cycle_by_id",
        arguments: { id: 200 },
      });

      expect(result.isError).toBeFalsy();
      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as unknown;
      expect(parsed).toEqual(CYCLE_BY_ID_FIXTURE);
    });

    it("get_today returns a snapshot with recovery, sleep, and strain", async () => {
      const result = await client.callTool({
        name: "get_today",
        arguments: {},
      });

      expect(result.isError).toBeFalsy();
      expect(result.content).toHaveLength(1);

      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as Record<string, unknown>;
      expect(parsed).toHaveProperty("timestamp");
      expect(parsed).toHaveProperty("recovery");
      expect(parsed).toHaveProperty("sleep");
      expect(parsed).toHaveProperty("strain");
      expect(parsed).toHaveProperty("summary");
    });

    it("get_calendar returns a grid with period, days, and averages", async () => {
      const result = await client.callTool({
        name: "get_calendar",
        arguments: { days: 7 },
      });

      expect(result.isError).toBeFalsy();
      expect(result.content).toHaveLength(1);

      const content = result.content as Array<{ type: string; text: string }>;
      const parsed = JSON.parse(content[0].text) as Record<string, unknown>;
      expect(parsed).toHaveProperty("period");
      expect(parsed).toHaveProperty("days");
      expect(parsed).toHaveProperty("averages");
    });
  });

  // -------------------------------------------------------------------------
  // Input schemas — ID lookup tools
  // -------------------------------------------------------------------------

  describe("get_sleep_by_id schema", () => {
    it("has a required id property of type string", async () => {
      const result = await client.listTools();
      const tool = result.tools.find((t) => t.name === "get_sleep_by_id");

      expect(tool).toBeDefined();
      const props = tool!.inputSchema.properties as Record<string, { type: string }>;
      expect(props).toHaveProperty("id");
      expect(props.id.type).toBe("string");
    });
  });

  describe("get_workout_by_id schema", () => {
    it("has a required id property of type string", async () => {
      const result = await client.listTools();
      const tool = result.tools.find((t) => t.name === "get_workout_by_id");

      expect(tool).toBeDefined();
      const props = tool!.inputSchema.properties as Record<string, { type: string }>;
      expect(props).toHaveProperty("id");
      expect(props.id.type).toBe("string");
    });
  });

  describe("get_cycle_by_id schema", () => {
    it("has a required id property of type integer", async () => {
      const result = await client.listTools();
      const tool = result.tools.find((t) => t.name === "get_cycle_by_id");

      expect(tool).toBeDefined();
      const props = tool!.inputSchema.properties as Record<string, { type: string }>;
      expect(props).toHaveProperty("id");
      expect(props.id.type).toBe("integer");
    });
  });
});

// ---------------------------------------------------------------------------
// Task 8d: Tool-level error handling
// ---------------------------------------------------------------------------

describe("createWhoopServer (error handling)", () => {
  /**
   * Helper to create a test setup where the mock client throws the given error.
   * Returns a connected MCP Client and a cleanup function.
   */
  async function createErrorServer(
    error: Error
  ): Promise<{ client: Client; cleanup: () => Promise<void> }> {
    const errorClient: WhoopClient = {
      get: async <T>(): Promise<T> => {
        throw error;
      },
    };
    const { server } = createWhoopServer(errorClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "error-test-client", version: "1.0.0" });
    await Promise.all([mcpClient.connect(clientTransport), server.connect(serverTransport)]);
    return {
      client: mcpClient,
      cleanup: async () => {
        await mcpClient.close();
        await server.close();
      },
    };
  }

  it("returns isError with message for WhoopApiError", async () => {
    const apiError = new WhoopApiError(403, "Forbidden", { message: "No access" });
    const { client: errClient, cleanup } = await createErrorServer(apiError);

    try {
      const result = await errClient.callTool({ name: "get_profile", arguments: {} });

      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toContain("403");
      expect(content[0].text).not.toContain("No access");
      expect(content[0].text).toContain("WHOOP API returned");
    } finally {
      await cleanup();
    }
  });

  // Regression: WHOOP answers a bad parameter or unknown id with 404, and the
  // tool said "Retry later or verify authorization" — so the model reported
  // WHOOP as down or the connection as broken.
  it.each([400, 404, 422])(
    "points at the arguments rather than a retry when WHOOP answers %i",
    async (status) => {
      const { client: errClient, cleanup } = await createErrorServer(
        new WhoopApiError(status, "Rejected", {})
      );

      try {
        const result = await errClient.callTool({ name: "get_profile", arguments: {} });

        const text = (result.content as Array<{ type: string; text: string }>)[0].text;
        expect(text).toContain(`WHOOP API returned ${status}`);
        expect(text).toMatch(/check the IDs and dates/i);
        expect(text).not.toContain("Retry later");
      } finally {
        await cleanup();
      }
    }
  );

  it("returns isError with network message for WhoopNetworkError", async () => {
    const netError = new WhoopNetworkError(new TypeError("fetch failed"));
    const { client: errClient, cleanup } = await createErrorServer(netError);

    try {
      const result = await errClient.callTool({ name: "get_profile", arguments: {} });

      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toContain("Network error");
    } finally {
      await cleanup();
    }
  });

  it("does not send anyone to reconnect while WHOOP is down", async () => {
    const outage = new WhoopAuthError(new WhoopNetworkError(new TypeError("fetch failed")));
    const { client: errClient, cleanup } = await createErrorServer(outage);

    try {
      const result = await errClient.callTool({ name: "get_profile", arguments: {} });

      expect(result.isError).toBe(true);
      const [{ text }] = result.content as Array<{ text: string }>;
      expect(text).toContain("Try again in a few minutes");
      expect(text).not.toMatch(/setup|reconnect/);
    } finally {
      await cleanup();
    }
  });

  it("names the settings to check when WHOOP rejects the request itself", async () => {
    const rejected = new WhoopTokenError("Token refresh failed (400): details", "misconfigured");
    const { client: errClient, cleanup } = await createErrorServer(new WhoopAuthError(rejected));

    try {
      const result = await errClient.callTool({ name: "get_profile", arguments: {} });

      expect(result.isError).toBe(true);
      const [{ text }] = result.content as Array<{ text: string }>;
      expect(text).toContain("WHOOP_CLIENT_ID");
      expect(text).not.toContain("details");
    } finally {
      await cleanup();
    }
  });

  it("returns isError with auth message for WhoopAuthError", async () => {
    const authError = new WhoopAuthError(new Error("token expired"));
    const { client: errClient, cleanup } = await createErrorServer(authError);

    try {
      const result = await errClient.callTool({ name: "get_profile", arguments: {} });

      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toContain("sign-in can no longer be used");
      // Whoever reads this may have the server on this computer or on a host.
      expect(content[0].text).toContain("setup --verify");
      expect(content[0].text).toMatch(/on a host.*restart the server.*log/);
    } finally {
      await cleanup();
    }
  });

  it("returns isError with generic message for unknown errors", async () => {
    const unknownError = new Error("Something went wrong");
    const { client: errClient, cleanup } = await createErrorServer(unknownError);

    try {
      const result = await errClient.callTool({ name: "get_profile", arguments: {} });

      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toContain("unexpected error");
      expect(content[0].text).not.toContain("Something went wrong");
    } finally {
      await cleanup();
    }
  });

  it("error handling works for collection tools too", async () => {
    const apiError = new WhoopApiError(500, "Internal Server Error", null);
    const { client: errClient, cleanup } = await createErrorServer(apiError);

    try {
      const result = await errClient.callTool({
        name: "get_recovery_collection",
        arguments: {},
      });

      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toContain("500");
    } finally {
      await cleanup();
    }
  });

  it("returns isError for WhoopApiError with string body", async () => {
    const apiError = new WhoopApiError(503, "Service Unavailable", "plain text error body");
    const { client: errClient, cleanup } = await createErrorServer(apiError);

    try {
      const result = await errClient.callTool({ name: "get_profile", arguments: {} });

      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toContain("503");
      expect(content[0].text).toContain("Retry later");
      expect(content[0].text).not.toContain("plain text error body");
    } finally {
      await cleanup();
    }
  });

  it("returns isError with generic message for non-Error thrown values", async () => {
    // Simulate a tool handler that throws a non-Error value (e.g., a string)
    const nonErrorClient: WhoopClient = {
      get: async <T>(): Promise<T> => {
        throw "a string, not an Error";
      },
    };
    const { server } = createWhoopServer(nonErrorClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "non-error-test", version: "1.0.0" });
    await Promise.all([mcpClient.connect(clientTransport), server.connect(serverTransport)]);

    try {
      const result = await mcpClient.callTool({ name: "get_profile", arguments: {} });

      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toBe("An unexpected error occurred. Check configuration and retry.");
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  // A tool error reaches the user only as the model's paraphrase ("the API is
  // failing"), so the server must keep its own record of which tool failed and why.
  it("logs a failed tool call with its tool name and reason, but not a successful one", async () => {
    const warn = vi.fn();
    const { server } = createWhoopServer(createMockClient(), { logger: { warn } });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "log-test", version: "1.0.0" });
    await Promise.all([mcpClient.connect(clientTransport), server.connect(serverTransport)]);

    try {
      await mcpClient.callTool({ name: "get_profile", arguments: {} });
      expect(warn).not.toHaveBeenCalled();

      await mcpClient.callTool({
        name: "get_sleep_collection",
        arguments: { start: "last night" },
      });

      expect(warn).toHaveBeenCalledTimes(1);
      // What was asked stays out of the log: the arguments are the person's own words.
      expect(warn).toHaveBeenCalledWith("tool call failed", {
        tool: "get_sleep_collection",
        reason: "invalid_dates",
      });
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it.each<[string, Error, Record<string, unknown>]>([
    ["a WHOOP error", new WhoopApiError(503, "Down", {}), { reason: "whoop_error", status: 503 }],
    ["an outage", new WhoopNetworkError(new Error("x")), { reason: "whoop_unreachable" }],
    ["a lost sign-in", new WhoopAuthError(new Error("x")), { reason: "whoop_authorization" }],
    ["a bug", new TypeError("read 2026-03-01 of x"), { reason: "unexpected", error: "TypeError" }],
  ])("logs %s by its kind", async (_what, error, expected) => {
    const warn = vi.fn();
    const failing = { get: vi.fn().mockRejectedValue(error) } as unknown as WhoopClient;
    const { server } = createWhoopServer(failing, { logger: { warn } });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "log-test", version: "1.0.0" });
    await Promise.all([mcpClient.connect(clientTransport), server.connect(serverTransport)]);

    const result = await mcpClient.callTool({ name: "get_profile", arguments: {} });

    expect(result.isError).toBe(true);
    expect(warn.mock.calls).toEqual([["tool call failed", { tool: "get_profile", ...expected }]]);
    // A client that passes the answer on, such as the Dot Bridge, tells the kind by it
    const { reason, status } = expected;
    expect(result._meta).toEqual({ reason, ...(status !== undefined && { status }) });
    await mcpClient.close();
  });

  it.each([
    ["a range that is no number of days", "get_calendar", { days: 0 }],
    ["a page larger than WHOOP has", "get_sleep_collection", { limit: 26 }],
    ["a metric that does not exist", "get_trend", { metric: "luck" }],
  ])("lets the protocol refuse %s, without a reason of ours", async (_what, name, args) => {
    const { client: errClient, cleanup } = await createErrorServer(new Error("WHOOP was asked"));

    const result = await errClient.callTool({ name, arguments: args });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("-32602");
    expect(result._meta).toBeUndefined();
    await cleanup();
  });

  // A bare "did not match the contract" made an upstream shape change impossible
  // to diagnose. Name the fields — but never echo values, which are health data.
  it("names the mismatched fields of a broken output contract without echoing values", async () => {
    const brokenWorkout = (id: string): Record<string, unknown> => ({
      id,
      user_id: 1,
      created_at: "2026-09-01T10:00:00.000Z",
      updated_at: "2026-09-01T10:00:00.000Z",
      start: "2026-09-01T09:00:00.000Z",
      end: "2026-09-01T10:00:00.000Z",
      timezone_offset: "+02:00",
      sport_name: "running",
      score_state: "SCORED",
      score: {
        strain: "sentinel-value-9731",
        average_heart_rate: 120,
        max_heart_rate: 160,
        kilojoule: 900,
        percent_recorded: 1,
        zone_durations: {
          zone_zero_milli: 0,
          zone_one_milli: 0,
          zone_two_milli: 0,
          zone_three_milli: 0,
          zone_four_milli: 0,
          zone_five_milli: 0,
        },
      },
    });
    const brokenClient: WhoopClient = {
      get: async <T>(): Promise<T> =>
        ({ records: [brokenWorkout("w-1"), brokenWorkout("w-2")], next_token: null }) as T,
    };
    const warn = vi.fn();
    const { server } = createWhoopServer(brokenClient, { logger: { warn } });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "contract-test", version: "1.0.0" });
    await Promise.all([mcpClient.connect(clientTransport), server.connect(serverTransport)]);

    try {
      const result = await mcpClient.callTool({ name: "get_workout_collection", arguments: {} });

      expect(result.isError).toBe(true);
      const text = (result.content as Array<{ type: string; text: string }>)[0].text;
      expect(text).toContain("did not match the expected output contract");
      expect(text).toContain("records.*.score.strain");
      expect(text).toContain("×2");
      expect(text).not.toContain("sentinel-value-9731");
      expect(warn).toHaveBeenCalledWith("tool call failed", {
        tool: "get_workout_collection",
        reason: "contract",
        fields: expect.stringMatching(/^records\.\*\.score\.strain: .*×2/),
      });
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });
});

// ---------------------------------------------------------------------------
// MCP Resources
// ---------------------------------------------------------------------------

describe("createWhoopServer (resources)", () => {
  let client: Client;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    const mockWhoopClient = createMockClient();
    const { server } = createWhoopServer(mockWhoopClient);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "resource-test-client", version: "1.0.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    cleanup = async () => {
      await client.close();
      await server.close();
    };
  });

  afterAll(async () => {
    await cleanup();
  });

  it("lists exactly 4 resources", async () => {
    const result = await client.listResources();
    expect(result.resources).toHaveLength(4);
  });

  it("lists resources with correct URIs", async () => {
    const result = await client.listResources();
    const uris = result.resources.map((r) => r.uri).sort();

    expect(uris).toEqual([
      "whoop://v2/user/cycle/latest",
      "whoop://v2/user/profile",
      "whoop://v2/user/recovery/latest",
      "whoop://v2/user/sleep/latest",
    ]);
  });

  it("all resources have descriptions and mimeType", async () => {
    const result = await client.listResources();
    for (const resource of result.resources) {
      expect(resource.description).toBeTruthy();
      expect(resource.mimeType).toBe("application/json");
    }
  });

  it("reads recovery/latest and returns JSON content", async () => {
    const result = await client.readResource({ uri: "whoop://v2/user/recovery/latest" });

    expect(result.contents).toHaveLength(1);
    const content = result.contents[0]!;
    expect(content.uri).toBe("whoop://v2/user/recovery/latest");
    expect(content.mimeType).toBe("application/json");
    expect("text" in content).toBe(true);

    const parsed = JSON.parse((content as { text: string }).text) as unknown;
    expect(parsed).toEqual(RECOVERY_FIXTURE.records[0]);
  });

  it("reads sleep/latest and returns JSON content", async () => {
    const result = await client.readResource({ uri: "whoop://v2/user/sleep/latest" });

    expect(result.contents).toHaveLength(1);
    const content = result.contents[0]!;
    const parsed = JSON.parse((content as { text: string }).text) as unknown;
    expect(parsed).toEqual(SLEEP_FIXTURE.records[0]);
  });

  it("reads cycle/latest and returns JSON content", async () => {
    const result = await client.readResource({ uri: "whoop://v2/user/cycle/latest" });

    expect(result.contents).toHaveLength(1);
    const content = result.contents[0]!;
    const parsed = JSON.parse((content as { text: string }).text) as unknown;
    expect(parsed).toEqual(CYCLE_FIXTURE.records[0]);
  });

  it("reads profile and returns JSON content", async () => {
    const result = await client.readResource({ uri: "whoop://v2/user/profile" });

    expect(result.contents).toHaveLength(1);
    const content = result.contents[0]!;
    const parsed = JSON.parse((content as { text: string }).text) as unknown;
    expect(parsed).toEqual(PROFILE_FIXTURE);
  });
});

// ---------------------------------------------------------------------------
// Resources disabled via option
// ---------------------------------------------------------------------------

describe("createWhoopServer (resources disabled)", () => {
  it("does not register resources when disableResources is true", async () => {
    const mockWhoopClient = createMockClient();
    const { server } = createWhoopServer(mockWhoopClient, {
      disableResources: true,
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "no-resources-test", version: "1.0.0" });
    await Promise.all([mcpClient.connect(clientTransport), server.connect(serverTransport)]);

    try {
      // When no resources are registered, the server doesn't advertise the
      // resources capability, so listResources throws "Method not found".
      await expect(mcpClient.listResources()).rejects.toThrow("Method not found");
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });
});
