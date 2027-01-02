/**
 * The optional Dot Bridge against this server. Its own tests, in the adapter's
 * folder, use invented answers; these show that the two still fit together.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { RequestListener } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import bridge from "../../adapters/dot-bridge/worker/index.js";
import type { PrivacyMode } from "../../src/privacy.js";
import { RequestLimitError } from "../../src/api/errors.js";
import { createWhoopServer } from "../../src/server.js";
import { createBearerValidator } from "../../src/transport/bearer-auth.js";
import { createConnectionStore, type ConnectionStore } from "../../src/transport/connections.js";
import { createHttpServer } from "../../src/transport/http.js";
import { createOAuthApp } from "../../src/transport/oauth-connector.js";
import { createFakeWhoop, PROFILE } from "../helpers/fake-whoop.js";
import { regularWorld } from "../helpers/golden-worlds.js";

/** The address in the source of the bridge, which its build replaces. */
const ORIGIN = "https://whoop-mcp.example";
const PASSWORD = "synthetic-connector-password";
const OWNER_TOKEN = "synthetic-owner-token-32-chars-aa";

interface Tool {
  name: string;
  description: string;
  inputSchema: unknown;
}

async function ask(method: string, params?: unknown, env?: unknown): Promise<unknown> {
  const request = new Request("https://bridge.example/mcp", {
    method: "POST",
    headers: { "oai-authenticated-user-id": "synthetic-user" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const { result } = (await (await bridge.fetch(request, env)).json()) as { result: unknown };
  return result;
}

/** What an assistant reads of a tool before it calls it. */
const contract = ({ name, description, inputSchema }: Tool): Tool => ({
  name,
  description,
  inputSchema,
});

/** The tools of a server in this mode, in the server's own words. */
const contractsOf = (mode: PrivacyMode): Tool[] =>
  (JSON.parse(readFileSync(`tests/golden/tools/${mode}.json`, "utf-8")) as Tool[]).map(contract);

const toolsOf = (mode: PrivacyMode): string[] => contractsOf(mode).map(({ name }) => name);

it("offers the tools of the server in the server's words", async () => {
  const { tools } = (await ask("tools/list")) as { tools: Tool[] };
  const own = tools.filter(({ name }) => /connection/.test(name));
  expect(own).toHaveLength(5);
  expect(tools.filter((tool) => !own.includes(tool)).map(contract)).toEqual(
    contractsOf("standard")
  );
});

/** The storage of a hosted Site, with the migration of the bridge. */
function storage(): unknown {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("adapters/dot-bridge/drizzle/0000_oauth.sql", "utf-8"));
  const prepare = (sql: string): unknown => {
    const statement = db.prepare(sql);
    return {
      bind: (...values: string[]) => ({
        run: async () => ({ meta: { changes: Number(statement.run(...values).changes) } }),
        first: async () => statement.get(...values),
      }),
    };
  };
  return { prepare };
}

async function startServer(
  connections: ConnectionStore,
  privacy: { mode: PrivacyMode } = { mode: "standard" },
  clientOverride?: ReturnType<typeof createFakeWhoop>
): Promise<{
  address: string;
  stop: () => Promise<void>;
}> {
  const { app, provider, close } = createOAuthApp({
    connectorPassword: PASSWORD,
    publicUrl: ORIGIN,
    allowedRedirectUris: ["https://claude.ai/cb"],
    jwtSecret: randomBytes(32),
    scopes: ["mcp"],
    client: { clientId: "static", redirectUris: ["https://claude.ai/cb"] },
    connections,
  });
  const http = await createHttpServer({
    createMcpServer: () =>
      createWhoopServer(clientOverride ?? createFakeWhoop(regularWorld()), {
        privacyMode: privacy.mode,
      }).server,
    authToken: OWNER_TOKEN,
    port: 0,
    host: "127.0.0.1",
    publicUrl: ORIGIN,
    oauthHandler: app as unknown as RequestListener,
    validateBearerToken: createBearerValidator(OWNER_TOKEN, provider, new URL("/mcp", ORIGIN)),
  });
  return {
    address: `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`,
    stop: async () => {
      close();
      await http.close();
    },
  };
}

/** A bridge whose requests go to the server at this address. */
function startBridge(address: string): {
  asked: string[];
  call: (name: string, args?: unknown) => Promise<{ isError: boolean; text: string }>;
  offered: () => Promise<Tool[]>;
  connect: () => Promise<string>;
  /** Whether the server fails to say which tools it has, or names none. */
  silent: { tools: boolean | "none" };
} {
  const direct = fetch;
  const asked: string[] = [];
  const silent: { tools: boolean | "none" } = { tools: false };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push(new URL(url).pathname);
    if (silent.tools && String(init?.body).includes('"tools/list"')) {
      const { id } = JSON.parse(String(init?.body)) as { id: number };
      return silent.tools === "none"
        ? Response.json({ jsonrpc: "2.0", id, result: { tools: [] } })
        : new Response("synthetic outage", { status: 503 });
    }
    return direct(url.replace(ORIGIN, address), init);
  });
  const env = { DB: storage(), BRIDGE_ENCRYPTION_KEY: randomBytes(32).toString("hex") };
  const call = async (
    name: string,
    args: unknown = {}
  ): Promise<{ isError: boolean; text: string }> => {
    const answer = await ask("tools/call", { name, arguments: args }, env);
    const { isError, content } = answer as { isError: boolean; content: { text: string }[] };
    return { isError, text: content[0]!.text };
  };
  return {
    asked,
    call,
    silent,
    offered: async () => {
      const { tools } = (await ask("tools/list", {}, env)) as { tools: Tool[] };
      return tools.filter(({ name }) => !/connection/.test(name)).map(contract);
    },
    connect: async () => {
      const { text } = await call("begin_whoop_connection");
      const { user_code } = JSON.parse(text) as { user_code: string };
      await direct(`${address}/device`, {
        method: "POST",
        body: new URLSearchParams({ user_code, connector_password: PASSWORD }),
      });
      return (await call("finish_whoop_connection")).text;
    },
  };
}

describe("a connection through the bridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each<PrivacyMode>(["standard", "aggregate"])(
    "offers what a server in %s mode has once it is connected",
    async (mode) => {
      const { address, stop } = await startServer(createConnectionStore(), { mode });
      const { call, connect, offered } = startBridge(address);
      try {
        expect(await offered()).toEqual(contractsOf("standard"));
        await connect();
        expect(await offered()).toEqual(contractsOf(mode));
        const status = JSON.parse((await call("whoop_connection_status")).text) as unknown;
        expect(status).toMatchObject({ status: "authorized", available_tools: toolsOf(mode) });
        expect(await call("get_baselines")).toMatchObject({ isError: false });

        const { isError, text } = await call("get_profile");
        expect(isError).toBe(mode === "aggregate");
        if (isError) expect(text).toMatch(/does not offer this tool/);
      } finally {
        await stop();
      }
    }
  );

  it.each<PrivacyMode>(["standard", "aggregate"])(
    "offers nothing of a server in %s mode until that server has said what it has",
    async (mode) => {
      const { address, stop } = await startServer(createConnectionStore(), { mode });
      const { call, connect, offered, silent } = startBridge(address);
      const status = async (): Promise<unknown> =>
        JSON.parse((await call("whoop_connection_status")).text);
      try {
        silent.tools = true;
        const unknown = { status: "authorized", available_tools: [] };
        expect(JSON.parse(await connect())).toMatchObject(unknown);
        expect(await offered()).toEqual([]);
        expect(await status()).toMatchObject({
          ...unknown,
          advice: expect.stringMatching(/did not say which tools/) as string,
        });
        expect(await offered()).toEqual([]);

        silent.tools = false;
        expect(await status()).toMatchObject({
          status: "authorized",
          available_tools: toolsOf(mode),
        });
        expect(await offered()).toEqual(contractsOf(mode));
      } finally {
        await stop();
      }
    }
  );

  it("finds out what the server has after its access token ran out, too", async () => {
    const { address, stop } = await startServer(createConnectionStore());
    const { call, connect, offered, silent } = startBridge(address);
    try {
      silent.tools = true;
      await connect();
      silent.tools = false;
      const later = Date.now() + 25 * 3_600_000;
      vi.spyOn(Date, "now").mockReturnValue(later);

      expect((await call("whoop_connection_status")).text).toContain('"get_today"');
      expect(await offered()).toEqual(contractsOf("standard"));
    } finally {
      await stop();
    }
  });

  it("does not call a connection authorized that the server has ended", async () => {
    const connections = createConnectionStore();
    const { address, stop } = await startServer(connections);
    const { call, connect, silent } = startBridge(address);
    try {
      silent.tools = true;
      await connect();
      silent.tools = false;
      await connections.close(connections.list()[0]!.id);

      expect(await call("whoop_connection_status")).toMatchObject({ isError: true });
      expect((await call("whoop_connection_status")).text).toContain("not_connected");
    } finally {
      await stop();
    }
  });

  it("asks again after the server named no tool at all", async () => {
    const { address, stop } = await startServer(createConnectionStore());
    const { call, connect, offered, silent } = startBridge(address);
    try {
      silent.tools = "none";
      await connect();
      expect(await offered()).toEqual([]);
      silent.tools = false;
      expect((await call("whoop_connection_status")).text).toContain('"get_today"');
      expect(await offered()).toEqual(contractsOf("standard"));
    } finally {
      await stop();
    }
  });

  it("keeps the last confirmed list while the server does not answer", async () => {
    const { address, stop } = await startServer(createConnectionStore(), { mode: "aggregate" });
    const { call, connect, offered, silent } = startBridge(address);
    try {
      await connect();
      silent.tools = true;
      // A renewal asks for the list again.
      const later = Date.now() + 25 * 3_600_000;
      vi.spyOn(Date, "now").mockReturnValue(later);

      expect(await call("get_baselines")).toMatchObject({ isError: false });
      expect(await offered()).toEqual(contractsOf("aggregate"));
    } finally {
      await stop();
    }
  });

  it("notices when the server changes its mode", async () => {
    const privacy: { mode: PrivacyMode } = { mode: "standard" };
    const { address, stop } = await startServer(createConnectionStore(), privacy);
    const { call, connect, offered } = startBridge(address);
    try {
      await connect();
      privacy.mode = "aggregate";
      expect((await call("get_profile")).text).toMatch(/does not offer this tool/);
      expect(await offered()).toEqual(contractsOf("aggregate"));
      privacy.mode = "standard";
      expect(await call("get_profile")).toMatchObject({ isError: false });
      expect(await offered()).toEqual(contractsOf("standard"));
    } finally {
      await stop();
    }
  });

  it("says that dates were wrong, without the words of the caller", async () => {
    const { address, stop } = await startServer(createConnectionStore());
    const { call, connect } = startBridge(address);
    try {
      await connect();
      const { isError, text } = await call("get_sleep_collection", { start: "last night" });
      expect(isError).toBe(true);
      expect(text).toMatch(/YYYY-MM-DD/);
      expect(text).not.toContain("last night");
    } finally {
      await stop();
    }
  });

  it("maps core request_limit errors through the bridge without leaking upstream wording", async () => {
    const limited = {
      get: async <T>(): Promise<T> => {
        throw new RequestLimitError("WHOOP minute budget exhausted for test-secret-id.");
      },
    };
    const { address, stop } = await startServer(
      createConnectionStore(),
      { mode: "standard" },
      limited
    );
    const { call, connect } = startBridge(address);
    try {
      await connect();
      const { isError, text } = await call("get_profile");
      expect(isError).toBe(true);
      expect(text).toMatch(/local WHOOP request limit/i);
      expect(text).not.toContain("test-secret-id");
    } finally {
      await stop();
    }
  });

  it("is approved by the owner, reads, renews itself and ends", async () => {
    const connections = createConnectionStore();
    const { address, stop } = await startServer(connections);
    const { asked, call, connect } = startBridge(address);
    const profile = { isError: false, profile: PROFILE };
    const readProfile = async (): Promise<unknown> => {
      const { isError, text } = await call("get_profile");
      return isError ? { isError, text } : { isError, profile: JSON.parse(text) as unknown };
    };

    try {
      expect(await connect()).toContain('"status":"authorized"');
      expect(await readProfile()).toEqual(profile);
      expect(connections.list()).toHaveLength(1);

      const later = Date.now() + 25 * 3_600_000;
      vi.spyOn(Date, "now").mockReturnValue(later);
      asked.length = 0;
      expect(await readProfile()).toEqual(profile);
      expect(asked[0]).toBe("/token");
      expect(connections.list()).toHaveLength(1);

      await connections.close(connections.list()[0]!.id);
      expect(await readProfile()).toMatchObject({ isError: true });
      expect((await call("whoop_connection_status")).text).toContain("not_connected");
    } finally {
      await stop();
    }
  });
});
