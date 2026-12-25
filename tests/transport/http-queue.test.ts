/**
 * Many calls at once over HTTP. Seen live on 2026-12-25: an agent asked nine
 * tools together, five answered and four were refused with 503.
 */

import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  createHttpServer,
  type HttpServerOptions,
  type HttpServerResult,
} from "../../src/transport/http.js";

const TOKEN = "queue-test-token";
const AUTH = { Authorization: `Bearer ${TOKEN}` };

/** A tool that answers only when told to, and counts how many run together. */
function slowTool(): {
  createMcpServer: () => McpServer;
  running: () => number;
  most: () => number;
  finish: () => void;
} {
  let running = 0;
  let most = 0;
  let open = false;
  const waiting: Array<() => void> = [];
  return {
    createMcpServer: () => {
      const server = new McpServer({ name: "slow", version: "0.0.0" });
      server.registerTool("slow", { description: "Slow" }, async () => {
        running++;
        most = Math.max(most, running);
        if (!open) await new Promise<void>((resolve) => waiting.push(resolve));
        running--;
        return { content: [{ type: "text", text: "done" }] };
      });
      return server;
    },
    running: () => running,
    most: () => most,
    finish: () => {
      open = true;
      waiting.splice(0).forEach((resolve) => resolve());
    },
  };
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for the server");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("many calls at once over HTTP", () => {
  const open: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of open.splice(0).reverse()) await close();
  });

  async function serve(
    options: Partial<HttpServerOptions> & Pick<HttpServerOptions, "createMcpServer">
  ): Promise<{ http: HttpServerResult; url: URL }> {
    const http = await createHttpServer({ authToken: TOKEN, port: 0, ...options });
    open.push(() => http.close());
    const address = http.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    return { http, url: new URL(`http://127.0.0.1:${address.port}/mcp`) };
  }

  async function connect(url: URL): Promise<Client> {
    const client = new Client({ name: "agent", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(url, { requestInit: { headers: AUTH } })
    );
    open.push(() => client.close());
    return client;
  }

  it("answers nine calls sent together, five at a time", async () => {
    const tool = slowTool();
    const { url } = await serve({ createMcpServer: tool.createMcpServer });
    const client = await connect(url);

    const calls = Array.from({ length: 9 }, () => client.callTool({ name: "slow" }));
    await until(() => tool.running() === 5);
    tool.finish();

    const answers = await Promise.all(calls);
    expect(answers.every((answer) => answer.isError !== true)).toBe(true);
    expect(tool.most()).toBe(5);
  });

  it("keeps standing streams apart from calls", async () => {
    const tool = slowTool();
    tool.finish();
    const { url } = await serve({ createMcpServer: tool.createMcpServer, maxConnections: 1 });
    // Every connected client holds a stream open for as long as it lives.
    const clients = [await connect(url), await connect(url), await connect(url)];

    const answers = await Promise.all(clients.map((client) => client.callTool({ name: "slow" })));

    expect(answers.every((answer) => answer.isError !== true)).toBe(true);
  });

  it("limits the standing streams too", async () => {
    const { url } = await serve({
      createMcpServer: slowTool().createMcpServer,
      maxStreams: 0,
    });

    const answer = await fetch(url, { headers: { ...AUTH, Accept: "text/event-stream" } });

    expect(answer.status).toBe(503);
    expect(answer.headers.get("retry-after")).not.toBeNull();
  });

  it("says when to come back once the line is full", async () => {
    const tool = slowTool();
    const { url } = await serve({
      createMcpServer: tool.createMcpServer,
      maxConnections: 1,
      maxWaitingCalls: 0,
    });
    const client = await connect(url);
    const running = client.callTool({ name: "slow" });
    await until(() => tool.running() === 1);

    const refused = await fetch(url, { method: "POST", headers: AUTH, body: "{}" });
    tool.finish();
    await running;

    expect(refused.status).toBe(503);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await refused.json()).toEqual({
      error: "Service Unavailable",
      message: "Too many calls at once. Wait a moment and repeat this one.",
    });
  });

  it("does not run the call of a client that hung up while waiting", async () => {
    const tool = slowTool();
    const { url } = await serve({ createMcpServer: tool.createMcpServer, maxConnections: 1 });
    const client = await connect(url);
    const first = client.callTool({ name: "slow" });
    await until(() => tool.running() === 1);

    const caller = new AbortController();
    const hungUp = fetch(url, {
      method: "POST",
      headers: AUTH,
      body: "{}",
      signal: caller.signal,
    }).catch(() => "hung up");
    await new Promise((resolve) => setTimeout(resolve, 50));
    caller.abort();
    expect(await hungUp).toBe("hung up");

    const next = client.callTool({ name: "slow" });
    tool.finish();
    expect((await first).isError).not.toBe(true);
    expect((await next).isError).not.toBe(true);
  });

  it.each(["GET", "POST"])(
    "keeps no place for a %s that hung up before its token was checked",
    async (method) => {
      let check: (valid: boolean) => void = () => {};
      let checks = 0;
      const { http, url } = await serve({
        createMcpServer: slowTool().createMcpServer,
        maxConnections: 1,
        maxWaitingCalls: 0,
        maxStreams: 1,
        validateBearerToken: () =>
          ++checks === 1 ? new Promise<boolean>((resolve) => (check = resolve)) : true,
      });
      let hungUp = false;
      http.server.once("connection", (socket) => socket.once("close", () => (hungUp = true)));
      const caller = new AbortController();
      const first = fetch(url, { method, headers: AUTH, signal: caller.signal }).catch(
        () => "gone"
      );
      await until(() => checks === 1);
      caller.abort();
      await first;
      await until(() => hungUp);
      check(true);
      await new Promise((resolve) => setImmediate(resolve));

      const next = await fetch(url, { method, headers: AUTH });

      expect(next.status).toBe(400);
    }
  );

  it("answers the calls in the line at once when it closes", async () => {
    const { http, url } = await serve({
      createMcpServer: slowTool().createMcpServer,
      maxConnections: 1,
    });
    // A body that never ends holds the only place.
    const endless = request(url, { method: "POST", headers: AUTH });
    endless.on("error", () => {});
    endless.write("{");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const waiting = fetch(url, { method: "POST", headers: AUTH, body: "{}" });
    await new Promise((resolve) => setTimeout(resolve, 50));

    open.length = 0;
    const closed = http.close();
    expect((await waiting).status).toBe(503);
    endless.destroy();
    await closed;
  });
});
