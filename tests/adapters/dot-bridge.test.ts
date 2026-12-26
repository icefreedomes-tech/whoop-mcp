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

it("offers the tools of the server in the server's words", async () => {
  const { tools } = (await ask("tools/list")) as { tools: Tool[] };
  const server = JSON.parse(readFileSync("tests/golden/tools/standard.json", "utf-8")) as Tool[];
  const contract = ({ name, description, inputSchema }: Tool): Tool => ({
    name,
    description,
    inputSchema,
  });
  const own = tools.filter(({ name }) => /connection/.test(name));
  expect(own).toHaveLength(5);
  expect(tools.filter((tool) => !own.includes(tool)).map(contract)).toEqual(server.map(contract));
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
  privacy: { mode: PrivacyMode } = { mode: "standard" }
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
      createWhoopServer(createFakeWhoop(regularWorld()), { privacyMode: privacy.mode }).server,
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
  offered: () => Promise<string[]>;
  described: () => Promise<string[]>;
  connect: () => Promise<string>;
} {
  const direct = fetch;
  const asked: string[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    asked.push(new URL(url).pathname);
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
  const list = async (): Promise<Tool[]> => {
    const { tools } = (await ask("tools/list", {}, env)) as { tools: Tool[] };
    return tools.filter(({ name }) => !/connection/.test(name));
  };
  return {
    asked,
    call,
    offered: async () => (await list()).map(({ name }) => name),
    described: async () => (await list()).map(({ description }) => description),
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

const toolsOf = (mode: PrivacyMode): string[] =>
  (JSON.parse(readFileSync(`tests/golden/tools/${mode}.json`, "utf-8")) as Tool[]).map(
    ({ name }) => name
  );

describe("a connection through the bridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each<PrivacyMode>(["standard", "aggregate"])(
    "offers what a server in %s mode has once it is connected",
    async (mode) => {
      const { address, stop } = await startServer(createConnectionStore(), { mode });
      const { call, connect, offered, described } = startBridge(address);
      try {
        expect(await offered()).toEqual(toolsOf("standard"));
        await connect();
        expect(await offered()).toEqual(toolsOf(mode));
        const reduced = (await described()).filter((text) => /aggregate privacy mode/.test(text));
        expect(reduced).toHaveLength(mode === "aggregate" ? toolsOf(mode).length : 0);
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

  it("notices when the server changes its mode", async () => {
    const privacy: { mode: PrivacyMode } = { mode: "standard" };
    const { address, stop } = await startServer(createConnectionStore(), privacy);
    const { call, connect, offered } = startBridge(address);
    try {
      await connect();
      privacy.mode = "aggregate";
      expect((await call("get_profile")).text).toMatch(/does not offer this tool/);
      expect(await offered()).toEqual(toolsOf("aggregate"));
      privacy.mode = "standard";
      expect(await call("get_profile")).toMatchObject({ isError: false });
      expect(await offered()).toEqual(toolsOf("standard"));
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
