import { describe, it, expect, vi } from "vitest";
import {
  RESOURCE_DEFINITIONS,
  registerResources,
  DYNAMIC_TTL_MS,
  CYCLE_TTL_MS,
  PROFILE_TTL_MS,
} from "../../src/resources/index.js";
import type { WhoopClient } from "../../src/api/client.js";
import { regularWorld } from "../helpers/golden-worlds.js";

const world = regularWorld();
const recovery = world.recoveries[0]!;
const sleep = world.sleeps[0]!;
const cycle = world.cycles[0]!;

// ---------------------------------------------------------------------------
// RESOURCE_DEFINITIONS tests
// ---------------------------------------------------------------------------

describe("RESOURCE_DEFINITIONS", () => {
  it("defines exactly 4 resources", () => {
    expect(RESOURCE_DEFINITIONS).toHaveLength(4);
  });

  it("all resources have required fields", () => {
    for (const def of RESOURCE_DEFINITIONS) {
      expect(def.uri).toMatch(/^whoop:\/\//);
      expect(def.name).toBeTruthy();
      expect(def.description).toBeTruthy();
      expect(def.mimeType).toBe("application/json");
      expect(def.ttlMs).toBeGreaterThan(0);
      expect(typeof def.fetch).toBe("function");
    }
  });

  it("recovery and sleep resources use 5-minute TTL", () => {
    const fiveMinResources = RESOURCE_DEFINITIONS.filter(
      (d) => d.uri === "whoop://v2/user/recovery/latest" || d.uri === "whoop://v2/user/sleep/latest"
    );
    expect(fiveMinResources).toHaveLength(2);
    for (const def of fiveMinResources) {
      expect(def.ttlMs).toBe(DYNAMIC_TTL_MS);
    }
  });

  it("cycle resource uses 2-minute TTL", () => {
    const cycleDef = RESOURCE_DEFINITIONS.find((d) => d.uri === "whoop://v2/user/cycle/latest");
    expect(cycleDef).toBeDefined();
    expect(cycleDef!.ttlMs).toBe(CYCLE_TTL_MS);
  });

  it("profile resource uses 1-hour TTL", () => {
    const profileDef = RESOURCE_DEFINITIONS.find((d) => d.uri === "whoop://v2/user/profile");
    expect(profileDef).toBeDefined();
    expect(profileDef!.ttlMs).toBe(PROFILE_TTL_MS);
  });

  it.each(Object.entries({ recovery, sleep, cycle }))(
    "finds the latest valid %s past empty and broken pages",
    async (name, record) => {
      const def = RESOURCE_DEFINITIONS.find((d) => d.uri.endsWith(`/${name}/latest`))!;
      const cursor = "a+b/ &z=%?#";
      const get = vi
        .fn()
        .mockResolvedValueOnce({ records: [], next_token: cursor })
        .mockResolvedValueOnce({ records: [{ unusable: true }], next_token: "more" })
        .mockResolvedValueOnce({ records: [record], next_token: "unused" });
      expect(await def.fetch({ get })).toEqual(record);
      expect(get).toHaveBeenCalledTimes(3);
      const second = new URL(get.mock.calls[1]![0] as string, "https://example.test");
      expect(second.searchParams.get("nextToken")).toBe(cursor);
      expect(get.mock.calls[1]![1]).toEqual({ cache: true, ttlMs: def.ttlMs });
    }
  );

  it.each(["loop", "cap", "invalid", "error", "malformed"])(
    "never reports missing data on %s",
    async (failure) => {
      const def = RESOURCE_DEFINITIONS.find((d) => d.name === "Latest Cycle")!;
      let calls = 0;
      const get = vi.fn().mockImplementation(async () => {
        calls++;
        if (failure === "error" && calls > 1) throw new Error("offline");
        if (failure === "invalid") return { records: [{ id: 1 }] };
        if (failure === "malformed") return { records: "bad", next_token: "more" };
        return { records: [], next_token: failure === "loop" ? "again" : String(calls) };
      });
      await expect(def.fetch({ get })).rejects.toThrow();
      expect(calls).toBe(
        failure === "cap" ? 20 : ["invalid", "malformed"].includes(failure) ? 1 : 2
      );
    }
  );

  describe("recovery latest fetcher", () => {
    const def = RESOURCE_DEFINITIONS.find((d) => d.uri === "whoop://v2/user/recovery/latest")!;

    it("returns first record from recovery endpoint", async () => {
      const mockClient: WhoopClient = {
        get: vi.fn().mockResolvedValue({ records: [recovery] }),
      };

      const result = await def.fetch(mockClient);
      expect(result).toEqual(recovery);
      expect(mockClient.get).toHaveBeenCalledWith("/v2/recovery?limit=1", {
        cache: true,
        ttlMs: DYNAMIC_TTL_MS,
      });
    });

    it("returns empty message when no records", async () => {
      const mockClient: WhoopClient = {
        get: vi.fn().mockResolvedValue({ records: [] }),
      };

      const result = await def.fetch(mockClient);
      expect(result).toEqual({ message: "No recovery data available." });
    });
  });

  describe("sleep latest fetcher", () => {
    const def = RESOURCE_DEFINITIONS.find((d) => d.uri === "whoop://v2/user/sleep/latest")!;

    it("returns first record from sleep endpoint", async () => {
      const mockClient: WhoopClient = {
        get: vi.fn().mockResolvedValue({ records: [sleep] }),
      };

      const result = await def.fetch(mockClient);
      expect(result).toEqual(sleep);
      expect(mockClient.get).toHaveBeenCalledWith("/v2/activity/sleep?limit=1", {
        cache: true,
        ttlMs: DYNAMIC_TTL_MS,
      });
    });

    it("returns empty message when no records", async () => {
      const mockClient: WhoopClient = {
        get: vi.fn().mockResolvedValue({ records: [] }),
      };

      const result = await def.fetch(mockClient);
      expect(result).toEqual({ message: "No sleep data available." });
    });
  });

  describe("cycle latest fetcher", () => {
    const def = RESOURCE_DEFINITIONS.find((d) => d.uri === "whoop://v2/user/cycle/latest")!;

    it("returns first record from cycle endpoint", async () => {
      const mockClient: WhoopClient = {
        get: vi.fn().mockResolvedValue({ records: [cycle] }),
      };

      const result = await def.fetch(mockClient);
      expect(result).toEqual(cycle);
      expect(mockClient.get).toHaveBeenCalledWith("/v2/cycle?limit=1", {
        cache: true,
        ttlMs: CYCLE_TTL_MS,
      });
    });

    it("returns empty message when no records", async () => {
      const mockClient: WhoopClient = {
        get: vi.fn().mockResolvedValue({ records: [] }),
      };

      const result = await def.fetch(mockClient);
      expect(result).toEqual({ message: "No cycle data available." });
    });
  });

  describe("profile fetcher", () => {
    const def = RESOURCE_DEFINITIONS.find((d) => d.uri === "whoop://v2/user/profile")!;

    it("returns profile from profile endpoint", async () => {
      const mockClient: WhoopClient = {
        get: vi.fn().mockResolvedValue({ first_name: "Jane" }),
      };

      const result = await def.fetch(mockClient);
      expect(result).toEqual({ first_name: "Jane" });
      expect(mockClient.get).toHaveBeenCalledWith("/v2/user/profile/basic", {
        cache: true,
        ttlMs: PROFILE_TTL_MS,
      });
    });
  });
});

// ---------------------------------------------------------------------------
// registerResources tests
// ---------------------------------------------------------------------------

describe("registerResources", () => {
  it("registers 4 resources on the server", () => {
    const mockServer = {
      registerResource: vi.fn(),
    };
    const mockClient: WhoopClient = { get: vi.fn().mockResolvedValue({}) };

    registerResources(mockServer, mockClient);

    expect(mockServer.registerResource).toHaveBeenCalledTimes(4);
  });

  it("registers resources with correct URIs and metadata", () => {
    const mockServer = {
      registerResource: vi.fn(),
    };
    const mockClient: WhoopClient = { get: vi.fn().mockResolvedValue({}) };

    registerResources(mockServer, mockClient);

    const calls = mockServer.registerResource.mock.calls;
    const uris = calls.map((c: unknown[]) => c[1]);

    expect(uris).toContain("whoop://v2/user/recovery/latest");
    expect(uris).toContain("whoop://v2/user/sleep/latest");
    expect(uris).toContain("whoop://v2/user/cycle/latest");
    expect(uris).toContain("whoop://v2/user/profile");
  });

  it("resource read callback returns JSON content", async () => {
    const mockServer = {
      registerResource: vi.fn(),
    };
    const mockClient: WhoopClient = {
      get: vi.fn().mockResolvedValue({ records: [recovery] }),
    };

    registerResources(mockServer, mockClient);

    // Get the callback for recovery resource
    const recoveryCall = mockServer.registerResource.mock.calls.find(
      (c: unknown[]) => c[1] === "whoop://v2/user/recovery/latest"
    );
    expect(recoveryCall).toBeDefined();

    const callback = recoveryCall![3] as (uri: URL) => Promise<unknown>;
    const result = await callback(new URL("whoop://v2/user/recovery/latest"));

    expect(result).toEqual({
      contents: [
        {
          uri: "whoop://v2/user/recovery/latest",
          mimeType: "application/json",
          text: JSON.stringify(recovery, null, 2),
        },
      ],
    });
  });

  it("resource read callback returns error JSON on failure", async () => {
    const mockServer = {
      registerResource: vi.fn(),
    };
    const mockClient: WhoopClient = {
      get: vi.fn().mockRejectedValue(new Error("API timeout")),
    };

    registerResources(mockServer, mockClient);

    const recoveryCall = mockServer.registerResource.mock.calls.find(
      (c: unknown[]) => c[1] === "whoop://v2/user/recovery/latest"
    );
    const callback = recoveryCall![3] as (uri: URL) => Promise<unknown>;
    const result = await callback(new URL("whoop://v2/user/recovery/latest"));

    expect(result).toEqual({
      contents: [
        {
          uri: "whoop://v2/user/recovery/latest",
          mimeType: "application/json",
          text: JSON.stringify({
            error: "Resource unavailable. Retry later or verify authorization.",
          }),
        },
      ],
    });
  });

  it("a failed read leaves one line in the log, with the resource and no text of the error", async () => {
    const mockServer = {
      registerResource: vi.fn(),
    };
    const mockClient: WhoopClient = {
      get: vi.fn().mockRejectedValue(new Error("timeout of /v2/recovery?start=2026-04-15")),
    };

    const warn = vi.fn();
    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    registerResources(mockServer, mockClient, { warn });

    const recoveryCall = mockServer.registerResource.mock.calls.find(
      (c: unknown[]) => c[1] === "whoop://v2/user/recovery/latest"
    );
    const callback = recoveryCall![3] as (uri: URL) => Promise<unknown>;
    await callback(new URL("whoop://v2/user/recovery/latest"));

    expect(warn.mock.calls).toEqual([
      ["resource read failed", { resource: "whoop://v2/user/recovery/latest" }],
    ]);
    expect(stderrSpy).not.toHaveBeenCalled();

    stderrSpy.mockRestore();
  });
});
