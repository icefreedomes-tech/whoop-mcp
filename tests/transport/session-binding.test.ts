/** An MCP session belongs to the connection that opened it. */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpServer, type HttpServerResult } from "../../src/transport/http.js";

let running: HttpServerResult | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

/** Tokens are written as "connection:version", so a refreshed one is easy to make. */
async function serve(logger = { warn: vi.fn() }): Promise<{
  http: HttpServerResult;
  logger: typeof logger;
  send: (token: string, method: string, session?: string, extra?: HeadersInit) => Promise<Response>;
  open: (token: string) => Promise<string>;
}> {
  const http = await createHttpServer({
    createMcpServer: () => new McpServer({ name: "test", version: "1" }),
    authToken: "static",
    port: 0,
    host: "127.0.0.1",
    validateBearerToken: (token) => token === "static" || (token.split(":")[0] ?? false),
    logger,
  });
  running = http;
  const address = http.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const send = (
    token: string,
    method: string,
    session?: string,
    extra: HeadersInit = {}
  ): Promise<Response> =>
    fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: method === "stream" ? "GET" : method === "end" ? "DELETE" : "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: method === "stream" ? "text/event-stream" : "application/json, text/event-stream",
        ...(session && { "mcp-session-id": session }),
        ...extra,
      },
      ...(method !== "stream" &&
        method !== "end" && {
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params:
              method === "initialize"
                ? {
                    protocolVersion: "2025-11-25",
                    capabilities: {},
                    clientInfo: { name: "test", version: "1" },
                  }
                : {},
          }),
        }),
    });
  const open = async (token: string): Promise<string> => {
    const answer = await send(token, "initialize");
    await answer.text();
    return answer.headers.get("mcp-session-id")!;
  };
  return { http, logger, send, open };
}

async function statusOf(answer: Promise<Response>): Promise<number> {
  const response = await answer;
  await response.text();
  return response.status;
}

describe("an MCP session", () => {
  it("serves the connection that opened it, also with its next token", async () => {
    const { send, open } = await serve();
    const session = await open("claude:1");
    expect(await statusOf(send("claude:1", "ping", session))).toBe(200);
    expect(await statusOf(send("claude:2", "ping", session))).toBe(200);
  });

  it.each(["ping", "stream", "end"])(
    "does not exist for another connection (%s)",
    async (method) => {
      const { send, open } = await serve();
      const session = await open("claude:1");
      expect(await statusOf(send("codex:1", method, session))).toBe(404);
      expect(await statusOf(send("static", method, session))).toBe(404);
      expect(await statusOf(send("claude:1", "ping", session))).toBe(200);
    }
  );

  it("ends with its connection, and only with its own", async () => {
    const { http, send, open } = await serve();
    const claude = await open("claude:1");
    const codex = await open("codex:1");
    const stream = await send("claude:1", "stream", claude);
    expect(stream.status).toBe(200);

    await http.closeConnection("claude");

    await stream.text(); // Ends only because the server ended it
    expect(http.sessionCount()).toBe(1);
    expect(await statusOf(send("codex:1", "ping", codex))).toBe(200);
  });
});

describe("the Origin of a request", () => {
  // Anthropic warns that strict checks turn its own requests away, and does not
  // say what they carry. So look first, and refuse once it is known.
  it("is noted once for each origin that is not on the list, and refused nowhere", async () => {
    const { logger, send } = await serve();
    const from = (origin: string): Promise<number> =>
      statusOf(send("claude:1", "initialize", undefined, { origin }));
    expect(await from("https://a.example")).toBe(200);
    expect(await from("https://a.example")).toBe(200);
    expect(await from("https://b.example")).toBe(200);
    await statusOf(send("claude:1", "initialize"));

    const noted = logger.warn.mock.calls.filter(([message]) => /origin/.test(String(message)));
    expect(noted.map(([, extra]) => (extra as { origin: string }).origin)).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
  });

  it("is not noted for strangers without a token", async () => {
    const { logger, http } = await serve();
    const address = http.server.address() as { port: number };
    await statusOf(
      fetch(`http://127.0.0.1:${address.port}/mcp`, { headers: { origin: "https://x.example" } })
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
