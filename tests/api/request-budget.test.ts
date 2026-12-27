import { mkdtemp, rm, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWhoopClient } from "../../src/api/client.js";
import { authenticate } from "../../src/auth/oauth.js";
import { createTokenRefresh } from "../../src/auth/token-refresh.js";
import { createTokenKeeper } from "../../src/auth/token-keeper.js";
import { createTokenDisk } from "../helpers/token-disk.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWhoopServer } from "../../src/server.js";
import { RequestLimitError } from "../../src/api/errors.js";
import { newestNightFirst } from "../../src/tools/recovery-order.js";
import { getToday } from "../../src/tools/get-today.js";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";
import { createFakeWhoop } from "../helpers/fake-whoop.js";
import { MemoryCache } from "../../src/cache/memory-cache.js";
import { requestBudget } from "../../src/api/request-budget.js";

let dir: string;
const limits = { perMinute: 2, perDay: 3, warnPercent: 80 };
const logger = { warn: vi.fn() };
const network = vi.fn(async () => Response.json({ ok: true }));
const reserve = (id = "test-client"): ReturnType<typeof requestBudget> =>
  requestBudget(id, logger, dir, limits);
function client(id?: string): ReturnType<typeof createWhoopClient> {
  return createWhoopClient({ accessToken: "fixture", reserveRequest: reserve(id) });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "whoop-budget-"));
  vi.useFakeTimers({ now: new Date("2026-03-29T23:59:50Z"), toFake: ["Date"] });
  vi.stubGlobal("fetch", network);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  await rm(dir, { recursive: true, force: true });
});

it("refuses before fetch even after reopening the same app at midnight", async () => {
  const api = client();
  await api.get("/first");
  await api.get("/second");
  vi.setSystemTime(Date.now() + 59999);
  await expect(client().get("/blocked")).rejects.toThrow(/minute/);
  expect(network).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() + 1);
  await client().get("/allowed");
  expect(network).toHaveBeenCalledTimes(3);
});

it("shares the rolling daily limit per application", async () => {
  const start = Date.now();
  await client().get("/first");
  await client().get("/second");
  vi.setSystemTime(start + 60_000);
  await client().get("/third");
  vi.setSystemTime(start + 86_399_999);
  await expect(client().get("/blocked")).rejects.toThrow(/24 hours/);
  await client("another-client").get("/other");
  vi.setSystemTime(start + 86_400_000);
  await client().get("/new");
  expect(network).toHaveBeenCalledTimes(5);
});

it("admits only two concurrent attempts across independent clients", async () => {
  const calls = await Promise.allSettled(Array.from({ length: 6 }, () => client().get("/same")));
  expect(calls.filter((r) => r.status === "fulfilled")).toHaveLength(2);
  expect(network).toHaveBeenCalledTimes(2);
});

it("warns once per rolling period across restarts", async () => {
  const fresh = (): Promise<void> =>
    requestBudget("test-client", logger, dir, { ...limits, perMinute: 5, perDay: 5 })();
  for (let n = 0; n < 3; n++) await fresh();
  expect(logger.warn).not.toHaveBeenCalled();
  await fresh();
  expect(logger.warn).toHaveBeenCalledTimes(2);
  await fresh();
  await expect(fresh()).rejects.toThrow(/24 hours/);
  expect(logger.warn).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() + 86_400_000);
  for (let n = 0; n < 4; n++) await fresh();
  expect(logger.warn).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("test-client");
});

it("fails closed when the private ledger is damaged", async () => {
  await reserve()();
  const [file] = await readdir(dir);
  expect(file).not.toContain("test-client");
  const path = join(dir, file!);
  for (const content of ["{", JSON.stringify({ attempts: ["bad"], warned: {} })]) {
    await writeFile(path, content);
    await expect(client().get("/profile")).rejects.toThrow(/request budget.*unavailable/i);
  }
  expect(network).not.toHaveBeenCalled();
});

it("rejects unsafe settings before the first reservation", async () => {
  for (const policy of [{ perMinute: 0 }, { perDay: 1.5 }, { warnPercent: 101 }, { perDay: NaN }]) {
    expect(() => requestBudget("fixture", logger, dir, { ...limits, ...policy })).toThrow();
  }
});

it("retains a single-use grant when the quota refuses its exchange", async () => {
  const disk = createTokenDisk({
    access_token: "old",
    refresh_token: "fixture",
    expires_at: Date.now() + 60_000,
    token_type: "Bearer",
  });
  const keeper = createTokenKeeper(disk.files);
  const reserveRequest = reserve();
  const refresh = createTokenRefresh(
    { clientId: "test-client", clientSecret: "local", reserveRequest },
    keeper
  );
  const api = createWhoopClient({ accessToken: "old", onTokenRefresh: refresh, reserveRequest });
  await reserveRequest();
  network.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(api.get("/cycle")).rejects.toThrow(/request limit/i);
  expect(network).toHaveBeenCalledTimes(1);
  expect(disk.sent).toBeUndefined();
  expect(disk.stored?.access_token).toBe("old");
  vi.setSystemTime(Date.now() + 60_000);
  network.mockResolvedValueOnce(
    Response.json({
      access_token: "next",
      refresh_token: "fresh",
      expires_in: 3600,
      token_type: "Bearer",
    })
  );
  await expect(refresh("old")).resolves.toBe("next");
  await expect(api.get("/after")).rejects.toThrow(/24 hours/);
  expect(network).toHaveBeenCalledTimes(2);
});

it.each(["standard", "aggregate"] as const)(
  "returns a useful limit error on partial reads in %s",
  async (privacyMode) => {
    vi.setSystemTime(new Date("2026-04-15T13:00:00Z"));
    const origin = createFakeWhoop(regularWorld());
    const { server } = createWhoopServer(
      {
        async get<T>(path: string): Promise<T> {
          if (path.includes("/workout") || path.includes("/cycle?limit=1"))
            throw new RequestLimitError("WHOOP request limit reached for this minute.");
          return origin.get<T>(path);
        },
      },
      { privacyMode }
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: "quota-test", version: "1" });
    try {
      await Promise.all([server.connect(a), mcp.connect(b)]);
      for (const name of privacyMode === "aggregate"
        ? ["get_sleep_debt"]
        : ["get_today", "get_calendar"]) {
        const result = await mcp.callTool({ name, arguments: {} });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain("request limit");
      }
      if (privacyMode === "standard") {
        const result = await mcp.readResource({ uri: "whoop://v2/user/cycle/latest" });
        expect(JSON.stringify(result.contents)).toContain("request limit");
      }
    } finally {
      await mcp.close();
      await server.close();
    }
  }
);

it.each(["today", "order"])(
  "never hides quota refusal on individual fallback reads for %s",
  async (path) => {
    const data = regularWorld();
    const origin = createFakeWhoop(data);
    const api = {
      async get<T>(url: string): Promise<T> {
        if (url.startsWith(path === "today" ? "/v2/recovery?" : "/v2/activity/sleep?"))
          return { records: [] } as T;
        if (url.endsWith("/recovery") || url.includes("/sleep/"))
          throw new RequestLimitError("WHOOP request limit reached.");
        return origin.get<T>(url);
      },
    };
    const read =
      path === "today"
        ? getToday(api, GOLDEN_NOW)
        : newestNightFirst(api, data.recoveries.slice(0, 2));
    await expect(read).rejects.toThrow(RequestLimitError);
  }
);

it("counts retries but not cached or coalesced reads", async () => {
  const api = createWhoopClient({
    accessToken: "fixture",
    reserveRequest: reserve(),
    cache: new MemoryCache(),
  });
  network.mockResolvedValueOnce(
    new Response(null, { status: 429, headers: { "X-RateLimit-Reset": "0" } })
  );
  const read = (): Promise<unknown> => api.get("/cached", { cache: true });
  await Promise.all([read(), read()]);
  await read();
  await expect(api.get("/new")).rejects.toThrow(/minute/);
  expect(network).toHaveBeenCalledTimes(2);
});

it("charges network failures and refuses retries once spent", async () => {
  const api = client();
  network.mockRejectedValueOnce(new Error("offline"));
  await expect(api.get("/first")).rejects.toThrow();
  network.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(api.get("/second")).rejects.toThrow(/minute/);
  expect(network).toHaveBeenCalledTimes(2);
});

vi.mock("node:timers/promises", async (original) => {
  const timers = await original<typeof import("node:timers/promises")>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});

it("serializes reservations from one server without polling its own lock", async () => {
  const { setTimeout: pause } = await import("node:timers/promises");
  const book = reserve();
  const calls = await Promise.allSettled(Array.from({ length: 8 }, () => book()));
  expect(calls.filter((r) => r.status === "fulfilled")).toHaveLength(2);
  expect(pause).not.toHaveBeenCalledWith(100);
  vi.setSystemTime(Date.now() + 60_000);
  await book();
});

it.each(["startup", "401"])(
  "waits for quota before marking a refresh as sent on %s",
  async (path) => {
    const disk = createTokenDisk({
      access_token: "old",
      refresh_token: "fixture",
      expires_at: 0,
      token_type: "Bearer",
    });
    const keeper = createTokenKeeper(disk.files);
    const reserveRequest = vi.fn(async () => {
      throw new RequestLimitError("WHOOP request limit reached.");
    });
    const config = { clientId: "test", clientSecret: "local", reserveRequest };
    disk.files.clearSent = async () => {
      throw new Error("read only");
    };
    const read =
      path === "startup"
        ? authenticate(config, { keeper })
        : createTokenRefresh(config, keeper)("old");
    await expect(read).rejects.toThrow(RequestLimitError);
    expect(reserveRequest).toHaveBeenCalledOnce();
    expect(network).not.toHaveBeenCalled();
    expect(disk.sent).toBeUndefined();
  }
);
