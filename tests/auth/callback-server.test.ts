/**
 * Tests for the OAuth callback server.
 *
 * Tests use port 0 (OS-assigned) to avoid conflicts.
 */

import http from "node:http";
import { describe, it, expect, vi } from "vitest";
import { callbackHost, callbackPort, startCallbackServer } from "../../src/auth/callback-server.js";

describe("callbackPort", () => {
  const hosted = "https://whoop.example/callback";
  const everyAddress = { CALLBACK_HOST: "0.0.0.0" };
  it.each([
    ["the browser calls a local address itself", "http://localhost:3000/callback", {}, 3000],
    ["another local port", "http://localhost:4567/callback", {}, 4567],
    ["by number", "http://127.0.0.1:4567/callback", { MCP_PORT: "8080" }, 4567],
    ["no port means 80", "http://localhost/callback", {}, 80],
    ["a public address leads to the HTTP port", hosted, { MCP_PORT: "8080" }, 8080],
    ["or to the one of the platform", hosted, { PORT: "7000" }, 7000],
    ["or to the default one", hosted, {}, 3000],
    ["TLS ends before the server", "https://localhost:8443/callback", { MCP_PORT: "8080" }, 8080],
    ["a container maps its port", "http://localhost:8080/callback", everyAddress, 3000],
  ])("%s", (_why, redirectUri, env, port) => {
    expect(callbackPort(redirectUri, env)).toBe(port);
  });
  it.each(["localhost:3000/callback", "", "http://localhost:3000/other"])(
    "refuses %j, to which no callback can come",
    (redirectUri) => {
      expect(() => callbackPort(redirectUri, {})).toThrow(/WHOOP_REDIRECT_URI/);
    }
  );
});

describe("callbackHost", () => {
  it.each([
    ["http://localhost:3000/callback", {}, "127.0.0.1"],
    ["http://127.0.0.1:3467/callback", {}, "127.0.0.1"],
    ["http://[::1]:3467/callback", {}, "::1"],
    ["https://whoop.example/callback", {}, "127.0.0.1"],
    ["http://[::1]:3467/callback", { CALLBACK_HOST: "0.0.0.0" }, "0.0.0.0"],
    ["http://localhost:3000/callback", { CALLBACK_HOST: "" }, "127.0.0.1"],
  ])("for %s with %j is %s", (redirectUri, env, host) => {
    expect(callbackHost(redirectUri, env)).toBe(host);
  });

  it("is where the browser finds the server of an IPv6 address", async () => {
    const host = callbackHost("http://[::1]:3467/callback", {});
    const handle = startCallbackServer({ port: 0, host, expectedState: "s", timeoutMs: 5_000 });
    await vi.waitFor(() => expect(handle.port).not.toBe(0));
    const response = await fetch(`http://[::1]:${handle.port}/callback?code=c&state=s`);
    expect(response.ok).toBe(true);
    await expect(handle.result).resolves.toEqual({ code: "c", state: "s" });
  });
});

describe("startCallbackServer", () => {
  describe("happy path", () => {
    it("resolves with code and state on a valid callback", async () => {
      const expectedState = "random-state-123";

      const handle = startCallbackServer({
        port: 0,
        expectedState,
        timeoutMs: 5_000,
      });

      // Give the server time to start
      await new Promise((resolve) => setTimeout(resolve, 50));

      const port = handle.port;

      // Simulate the OAuth redirect
      const callbackUrl = `http://127.0.0.1:${port}/callback?code=auth-code-xyz&state=${expectedState}`;
      const response = await fetch(callbackUrl);

      expect(response.ok).toBe(true);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      const html = await response.text();
      expect(html.toLowerCase()).toContain("success");

      const result = await handle.result;
      expect(result).toEqual({
        code: "auth-code-xyz",
        state: expectedState,
      });
    });

    it("leaves the port and its open connections to the next server", async () => {
      const handle = startCallbackServer({ port: 0, expectedState: "s", timeoutMs: 5_000 });
      await vi.waitFor(() => expect(handle.port).not.toBe(0));
      const address = `http://127.0.0.1:${handle.port}`;
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      const status = (path: string): Promise<number | undefined> =>
        new Promise((resolve, reject) => {
          http
            .get(address + path, { agent }, (res) => {
              res.resume();
              res.on("end", () => resolve(res.statusCode));
            })
            .on("error", reject);
        });

      expect(await status("/callback?code=c&state=s")).toBe(200);
      await handle.result;
      const next = http.createServer((_req, res) => res.end());
      await new Promise<void>((resolve) => next.listen(handle.port, "127.0.0.1", resolve));
      try {
        expect(await status("/health")).toBe(200);
      } finally {
        agent.destroy();
        next.close();
      }
    });

    it("shuts down the server after receiving the callback", async () => {
      const expectedState = "state-456";

      const handle = startCallbackServer({
        port: 0,
        expectedState,
        timeoutMs: 5_000,
      });

      await new Promise((resolve) => setTimeout(resolve, 50));

      const port = handle.port;

      // Hit the callback
      await fetch(`http://127.0.0.1:${port}/callback?code=code-abc&state=${expectedState}`);

      await handle.result;

      // Server should be closed — a second request should fail
      await expect(fetch(`http://127.0.0.1:${port}/callback?code=x&state=y`)).rejects.toThrow();
    });

    it("responds with HTML success page containing success message", async () => {
      const expectedState = "state-html";

      const handle = startCallbackServer({
        port: 0,
        expectedState,
        timeoutMs: 5_000,
      });

      await new Promise((resolve) => setTimeout(resolve, 50));

      const port = handle.port;

      const response = await fetch(
        `http://127.0.0.1:${port}/callback?code=code-html&state=${expectedState}`
      );

      expect(response.headers.get("content-type")).toContain("text/html");
      const html = await response.text();
      expect(html.toLowerCase()).toContain("success");

      await handle.result;
    });
  });

  describe("error cases", () => {
    /** A wait for the callback, and what a browser gets for a query at it. */
    async function waiting(timeoutMs = 5_000): Promise<{
      result: Promise<unknown>;
      ask: (query: string) => Promise<Response>;
    }> {
      const handle = startCallbackServer({ port: 0, expectedState: "right-state", timeoutMs });
      handle.result.catch(() => {});
      await vi.waitFor(() => expect(handle.port).not.toBe(0));
      return {
        result: handle.result,
        ask: (query) => fetch(`http://127.0.0.1:${handle.port}/callback?${query}`),
      };
    }

    // Anybody who reaches the port, or an old tab, could end a sign-in otherwise.
    it.each([
      ["a code with another state", "code=x&state=wrong-state"],
      ["a code without a state", "code=x"],
      ["a refusal with another state", "error=access_denied&state=wrong-state"],
      ["a refusal without a state", "error=access_denied&error_description=Go+away"],
      ["the right state and nothing else", "state=right-state"],
      ["nothing at all", ""],
    ])("answers 400 to %s and waits on for the right answer", async (_what, query) => {
      const { result, ask } = await waiting();

      const response = await ask(query);

      expect(response.status).toBe(400);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      const html = await response.text();
      expect(html).toContain("still waiting");
      expect(html).not.toContain("right-state");

      expect((await ask("code=c&state=right-state")).status).toBe(200);
      await expect(result).resolves.toEqual({ code: "c", state: "right-state" });
    });

    it("still times out when only wrong answers come", async () => {
      const { result, ask } = await waiting(300);
      await ask("code=x&state=wrong-state");
      await expect(result).rejects.toThrow(/timed out/i);
    });

    it("rejects with the refusal of WHOOP and shuts down", async () => {
      const { result, ask } = await waiting();
      const response = await ask(
        "error=access_denied&error_description=User+denied+access&state=right-state"
      );
      expect(response.status).toBe(400);
      // The browser shows WHOOP's own text; the error goes into a log and only names it
      expect(await response.text()).toContain("User denied access");
      await expect(result).rejects.toThrow(/^OAuth error: access_denied$/);
      await expect(ask("code=x&state=right-state")).rejects.toThrow();
    });

    it("does not repeat an error name that is not of the standard", async () => {
      const { result, ask } = await waiting();
      const refused = expect(result).rejects.toThrow(/^OAuth error: (?!.*s3cr3t)/);
      await ask("error=s3cr3t+of+a+member&state=right-state");
      await refused;
    });

    it("HTML-escapes error_description to prevent reflected XSS", async () => {
      const { result, ask } = await waiting();
      const payload = encodeURIComponent("<script>alert('XSS')</script>");
      const response = await ask(
        `error=access_denied&error_description=${payload}&state=right-state`
      );
      const html = await response.text();
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;");
      await expect(result).rejects.toThrow();
    });

    it("rejects with a timeout error if no callback arrives", async () => {
      const handle = startCallbackServer({
        port: 0,
        expectedState: "some-state",
        timeoutMs: 100, // Very short timeout for testing
      });

      await expect(handle.result).rejects.toThrow(/timed out/i);
    });

    it("returns 404 for non-callback paths", async () => {
      const expectedState = "state-404";

      const handle = startCallbackServer({
        port: 0,
        expectedState,
        timeoutMs: 5_000,
      });

      await new Promise((resolve) => setTimeout(resolve, 50));

      const port = handle.port;
      const response = await fetch(`http://127.0.0.1:${port}/other-path`);
      expect(response.status).toBe(404);

      // Server should still be listening — clean up by sending a valid callback
      await fetch(`http://127.0.0.1:${port}/callback?code=cleanup-code&state=${expectedState}`);

      await handle.result;
    });

    it("survives an unparsable request path and still accepts the callback", async () => {
      const handle = startCallbackServer({ port: 0, expectedState: "state-ok", timeoutMs: 5_000 });
      await new Promise((resolve) => setTimeout(resolve, 50));

      const status = await new Promise<number | undefined>((resolve, reject) => {
        http
          .get({ hostname: "127.0.0.1", port: handle.port, path: "//" }, (res) => {
            res.resume();
            resolve(res.statusCode);
          })
          .on("error", reject);
      });
      expect(status).toBe(404);

      await fetch(`http://127.0.0.1:${handle.port}/callback?code=after&state=state-ok`);
      await expect(handle.result).resolves.toEqual({ code: "after", state: "state-ok" });
    });

    it("rejects with EADDRINUSE message when port is already in use", async () => {
      const expectedState = "state-conflict";

      // Start first server to occupy a specific (non-zero) port
      const firstHandle = startCallbackServer({
        port: 0,
        expectedState,
        timeoutMs: 5_000,
      });

      await new Promise((resolve) => setTimeout(resolve, 50));

      const occupiedPort = firstHandle.port;

      // Start second server on the same port — should fail with EADDRINUSE
      const secondHandle = startCallbackServer({
        port: occupiedPort,
        expectedState: "state-2",
        timeoutMs: 5_000,
      });

      await expect(secondHandle.result).rejects.toThrow(/already in use/i);

      // Clean up the first server
      await fetch(`http://127.0.0.1:${occupiedPort}/callback?code=cleanup&state=${expectedState}`);
      await firstHandle.result;
    });
  });
});
