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

async function startServer(connections: ConnectionStore): Promise<{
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
    createMcpServer: () => createWhoopServer(createFakeWhoop(regularWorld())).server,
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

describe("a connection through the bridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is approved by the owner, reads, renews itself and ends", async () => {
    const connections = createConnectionStore();
    const { address, stop } = await startServer(connections);
    const direct = fetch;
    const asked: string[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      asked.push(new URL(url).pathname);
      return direct(url.replace(ORIGIN, address), init);
    });
    const env = { DB: storage(), BRIDGE_ENCRYPTION_KEY: randomBytes(32).toString("hex") };
    const call = async (name: string): Promise<{ isError: boolean; text: string }> => {
      const answer = await ask("tools/call", { name, arguments: {} }, env);
      const { isError, content } = answer as { isError: boolean; content: { text: string }[] };
      return { isError, text: content[0]!.text };
    };
    const profile = { isError: false, profile: PROFILE };
    const readProfile = async (): Promise<unknown> => {
      const { isError, text } = await call("get_profile");
      return isError ? { isError, text } : { isError, profile: JSON.parse(text) as unknown };
    };

    try {
      const { user_code } = JSON.parse((await call("begin_whoop_connection")).text) as {
        user_code: string;
      };
      await direct(`${address}/device`, {
        method: "POST",
        body: new URLSearchParams({ user_code, connector_password: PASSWORD }),
      });
      expect((await call("finish_whoop_connection")).text).toContain('"status":"authorized"');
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
