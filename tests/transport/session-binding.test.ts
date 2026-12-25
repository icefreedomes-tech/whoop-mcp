/** An MCP session belongs to the connection that opened it. */
import { request, type IncomingMessage } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHttpServer,
  type HttpServerOptions,
  type HttpServerResult,
} from "../../src/transport/http.js";
import { createOriginCheck } from "../../src/transport/origins.js";

let running: HttpServerResult | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

/** Tokens are written as "connection:version", so a refreshed one is easy to make. */
async function serve(options: Partial<HttpServerOptions> = {}): Promise<{
  base: string;
  /** Which tokens were looked at, and which no longer pass. */
  verdicts: { asked: string[]; refused: Set<string> };
  http: HttpServerResult;
  logger: { warn: ReturnType<typeof vi.fn> };
  send: (token: string, method: string, session?: string, extra?: HeadersInit) => Promise<Response>;
  open: (token: string) => Promise<string>;
}> {
  const logger = { warn: vi.fn() };
  const verdicts = { asked: [] as string[], refused: new Set<string>() };
  const http = await createHttpServer({
    createMcpServer: () => new McpServer({ name: "test", version: "1" }),
    authToken: "static",
    port: 0,
    host: "127.0.0.1",
    validateBearerToken: (token) => {
      verdicts.asked.push(token);
      if (verdicts.refused.has(token)) return false;
      return token === "static" || (token.split(":")[0] ?? false);
    },
    logger,
    ...options,
  });
  running = http;
  const address = http.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const base = `http://127.0.0.1:${address.port}`;
  const send = (
    token: string,
    method: string,
    session?: string,
    extra: HeadersInit = {}
  ): Promise<Response> =>
    fetch(`${base}/mcp`, {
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
  return { http, base, verdicts, logger, send, open };
}

/** An initialize request that stops halfway through its body. */
function slowInitialize(
  base: string,
  token: string
): { body: { finish: () => void }; answer: Promise<IncomingMessage> } {
  const text = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    },
  });
  const outgoing = request(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "content-length": Buffer.byteLength(text),
    },
  });
  const answer = new Promise<IncomingMessage>((resolve, reject) => {
    outgoing.on("error", reject);
    outgoing.on("response", (response) => resolve(response.resume()));
  });
  outgoing.write(text.slice(0, 10));
  return { body: { finish: () => void outgoing.end(text.slice(10)) }, answer };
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

describe("a request that is under way when its connection ends", () => {
  it("is refused, although its token was good when it came", async () => {
    const { http, base, verdicts } = await serve();
    const { body, answer } = slowInitialize(base, "claude:1");
    await vi.waitFor(() => expect(verdicts.asked).toContain("claude:1"));

    verdicts.refused.add("claude:1");
    body.finish();

    expect((await answer).statusCode).toBe(401);
    expect(http.sessionCount()).toBe(0);
  });

  it("is refused after its wait in the queue", async () => {
    const { http, base, send, verdicts } = await serve({ maxConnections: 1 });
    const running = slowInitialize(base, "codex:1");
    await vi.waitFor(() => expect(verdicts.asked).toContain("codex:1"));
    const waiting = statusOf(send("claude:1", "initialize"));
    await vi.waitFor(() => expect(verdicts.asked).toContain("claude:1"));

    verdicts.refused.add("claude:1");
    await http.closeConnection("claude");
    running.body.finish();

    expect((await running.answer).statusCode).toBe(200);
    expect(await waiting).toBe(401);
    expect(http.sessionCount()).toBe(1);
  });

  it("opens no session, even if the token still passes", async () => {
    const { http, base, verdicts } = await serve();
    const { body, answer } = slowInitialize(base, "claude:1");
    await vi.waitFor(() => expect(verdicts.asked).toContain("claude:1"));

    await http.closeConnection("claude");
    body.finish();

    expect((await answer).statusCode).toBe(401);
    expect(http.sessionCount()).toBe(0);
  });

  it("leaves no session behind when that one is just being set up", async () => {
    const setUp = Promise.withResolvers<void>();
    const connecting = vi.fn(() => setUp.promise);
    const { http, send } = await serve({
      createMcpServer: () => {
        const server = new McpServer({ name: "test", version: "1" });
        const connect = server.connect.bind(server);
        server.connect = async (transport) => {
          await connecting();
          await connect(transport);
        };
        return server;
      },
    });
    const answer = statusOf(send("claude:1", "initialize"));
    await vi.waitFor(() => expect(connecting).toHaveBeenCalled());
    await http.closeConnection("claude");
    setUp.resolve();

    expect(await answer).toBe(401);
    expect(http.sessionCount()).toBe(0);
  });
});

describe("the Origin of a request", () => {
  const listed = { allowedOrigins: ["https://mine.example"], publicUrl: "https://whoop.example" };
  const from = async (origin?: string, token = "claude:1"): Promise<number> => {
    const { send } = await serve(listed);
    const status = await statusOf(
      send(token, "initialize", undefined, origin === undefined ? {} : { origin })
    );
    await running?.close();
    running = undefined;
    return status;
  };

  it.each([
    undefined,
    "https://mine.example",
    "https://whoop.example",
    "https://claude.ai",
    "https://claude.com",
    "https://chatgpt.com",
  ])("may be %s", async (origin) => {
    expect(await from(origin)).toBe(200);
  });

  it.each([
    "https://evil.example",
    "null",
    "",
    "http://claude.ai",
    "https://claude.ai.evil.example",
    "https://sub.claude.ai",
    "https://claude.ai:8443",
    "http://localhost:3000",
  ])("may not be %s, whatever the token", async (origin) => {
    expect(await from(origin)).toBe(403);
    expect(await from(origin, "")).toBe(403);
  });

  it("is reported once when it is refused, so that a client can be told apart", async () => {
    const { logger, send } = await serve();
    for (const origin of ["https://a.example", "https://a.example", "https://b.example"])
      await statusOf(send("claude:1", "initialize", undefined, { origin }));
    const reported = logger.warn.mock.calls.filter(([message]) => /origin/.test(String(message)));
    expect(reported.map(([, extra]) => (extra as { origin: string }).origin)).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
  });

  it("cannot fill the log", () => {
    const warn = vi.fn();
    const accepts = createOriginCheck([], { warn });
    for (let n = 0; n < 50; n++) expect(accepts(`https://${n}.${"x".repeat(5_000)}`)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(20);
    expect(JSON.stringify(warn.mock.calls).length).toBeLessThan(5_000);
  });
});
