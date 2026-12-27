import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createConnectionStore } from "../../src/transport/connections.js";
import { createOAuthApp } from "../../src/transport/oauth-connector.js";

const BASE = "https://mcp.example.com";
const LEGACY = "https://claude.ai/api/mcp/callback";
const CLIENT = "whoop-device";
const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const PASSWORD = "synthetic-password-for-test";

async function start(
  enabled = true,
  connections = createConnectionStore(),
  trustProxy: number | false = false
): Promise<{
  base: string;
  provider: ReturnType<typeof createOAuthApp>["provider"];
  stop: () => Promise<void>;
}> {
  const { app, close, provider } = createOAuthApp({
    connectorPassword: PASSWORD,
    publicUrl: BASE,
    allowedRedirectUris: [LEGACY],
    jwtSecret: randomBytes(32),
    scopes: ["mcp"],
    client: { clientId: "legacy", redirectUris: [LEGACY] },
    deviceAuth: enabled,
    connections,
    trustProxy,
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    provider,
    async stop() {
      close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
function post(base: string, path: string, body: Record<string, string>): Promise<Response> {
  return fetch(base + path, { method: "POST", body: new URLSearchParams(body) });
}
describe("Device authorization (RFC 8628)", () => {
  it("advertises device authorization and grants tokens only after explicit password approval", async () => {
    const ctx = await start();
    const clock = vi.spyOn(Date, "now");
    const now = Date.now();
    clock.mockReturnValue(now);
    try {
      const metadata = await (
        await fetch(ctx.base + "/.well-known/oauth-authorization-server")
      ).json();
      expect(metadata.device_authorization_endpoint).toBe(BASE + "/device_authorization");
      expect(metadata.grant_types_supported).toContain(GRANT);
      const init = await post(ctx.base, "/device_authorization", {
        client_id: CLIENT,
        scope: "mcp",
        resource: BASE + "/mcp",
      });
      expect(init.status).toBe(200);
      const grant = await init.json();
      expect(grant.verification_uri).toBe(BASE + "/device");
      expect(grant.user_code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      const request = { client_id: CLIENT, grant_type: GRANT, device_code: grant.device_code };
      const pending = await post(ctx.base, "/token", request);
      expect(pending.status).toBe(400);
      expect((await pending.json()).error).toBe("authorization_pending");
      const rapid = await post(ctx.base, "/token", request);
      expect((await rapid.json()).error).toBe("slow_down");
      const wrong = await post(ctx.base, "/device", {
        user_code: grant.user_code,
        connector_password: "wrong",
      });
      expect(wrong.status).toBe(401);
      const approval = await post(ctx.base, "/device", {
        user_code: grant.user_code,
        connector_password: PASSWORD,
      });
      expect(approval.status).toBe(200);
      clock.mockReturnValue(now + 15000);
      const accepted = await post(ctx.base, "/token", request);
      expect(accepted.status).toBe(200);
      const tokens = await accepted.json();
      expect(tokens.scope).toBe("mcp");
      expect((await ctx.provider.verifyAccessToken(tokens.access_token)).resource?.href).toBe(
        BASE + "/mcp"
      );
      const replay = await post(ctx.base, "/token", request);
      expect(replay.status).toBe(400);
      expect((await replay.json()).error).toBe("invalid_grant");
      const refreshed = await post(ctx.base, "/token", {
        grant_type: "refresh_token",
        client_id: CLIENT,
        refresh_token: tokens.refresh_token,
        resource: BASE + "/mcp",
      });
      expect(refreshed.status).toBe(200);
    } finally {
      clock.mockRestore();
      await ctx.stop();
    }
  });

  it("keeps the approval when its connection could not be stored", async () => {
    const disk = { full: true };
    const connections = createConnectionStore({
      write: () => (disk.full ? Promise.reject(new Error("disk full")) : Promise.resolve()),
    });
    const ctx = await start(true, connections);
    try {
      const init = await post(ctx.base, "/device_authorization", { client_id: CLIENT });
      const { user_code, device_code } = (await init.json()) as Record<string, string>;
      await post(ctx.base, "/device", { user_code: user_code!, connector_password: PASSWORD });
      const poll = (): Promise<Response> =>
        post(ctx.base, "/token", {
          client_id: CLIENT,
          grant_type: GRANT,
          device_code: device_code!,
        });

      expect((await poll()).status).toBe(500);
      disk.full = false;
      const answers = await Promise.all([poll(), poll()]);
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 400]);
      expect(connections.list()).toHaveLength(1);
    } finally {
      await ctx.stop();
    }
  });

  it("rejects unknown client, unexpected scope, wrong resource, and expires unused grants", async () => {
    const ctx = await start();
    const clock = vi.spyOn(Date, "now");
    const now = Date.now();
    clock.mockReturnValue(now);
    try {
      for (const body of [
        { client_id: "other", scope: "mcp" },
        { client_id: CLIENT, scope: "admin" },
        { client_id: CLIENT, resource: "https://bad.example/mcp" },
      ]) {
        expect((await post(ctx.base, "/device_authorization", body)).status).toBe(400);
      }
      const grant = await (
        await post(ctx.base, "/device_authorization", { client_id: CLIENT })
      ).json();
      clock.mockReturnValue(now + 601000);
      const expired = await post(ctx.base, "/token", {
        grant_type: GRANT,
        client_id: CLIENT,
        device_code: grant.device_code,
      });
      expect((await expired.json()).error).toBe("expired_token");
    } finally {
      clock.mockRestore();
      await ctx.stop();
    }
  });
  it("disabling device authorization leaves legacy OAuth available", async () => {
    const ctx = await start(false);
    try {
      const meta = await (await fetch(ctx.base + "/.well-known/oauth-authorization-server")).json();
      expect(meta.device_authorization_endpoint).toBeUndefined();
      expect(ctx.provider.clientsStore.getClient("legacy")).toBeDefined();
      expect(ctx.provider.clientsStore.getClient(CLIENT)).toBeUndefined();
      expect((await post(ctx.base, "/device_authorization", { client_id: CLIENT })).status).toBe(
        404
      );
    } finally {
      await ctx.stop();
    }
  });

  it("keeps the slower pace it has asked for", async () => {
    const ctx = await start();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const init = await post(ctx.base, "/device_authorization", { client_id: CLIENT });
      const { device_code, interval } = (await init.json()) as {
        device_code: string;
        interval: number;
      };
      expect(interval).toBe(5);
      const answerAt = async (second: number): Promise<string> => {
        clock.mockReturnValue(now + second * 1000);
        const body = { client_id: CLIENT, grant_type: GRANT, device_code };
        return ((await (await post(ctx.base, "/token", body)).json()) as { error: string }).error;
      };
      expect(await answerAt(0)).toBe("authorization_pending");
      expect(await answerAt(1)).toBe("slow_down"); // from now on every ten seconds
      expect(await answerAt(11)).toBe("authorization_pending");
      expect(await answerAt(17)).toBe("slow_down"); // fifteen
      expect(await answerAt(31)).toBe("slow_down");
    } finally {
      clock.mockRestore();
      await ctx.stop();
    }
  });

  it("holds 128 open requests and no more until some of them expire", async () => {
    const ctx = await start(true, createConnectionStore(), 1);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    // Each from an address of its own, so that the limit of requests is not what refuses.
    const ask = (caller: number): Promise<Response> =>
      fetch(`${ctx.base}/device_authorization`, {
        method: "POST",
        headers: { "x-forwarded-for": `192.0.2.${caller}` },
        body: new URLSearchParams({ client_id: CLIENT }),
      });
    try {
      const answers = await Promise.all(Array.from({ length: 128 }, (_, caller) => ask(caller)));
      expect(answers.every(({ status }) => status === 200)).toBe(true);
      const refused = await ask(200);
      expect(refused.status).toBe(503);
      expect(await refused.json()).toEqual({ error: "temporarily_unavailable" });

      clock.mockReturnValue(now + 600_001);
      expect((await ask(201)).status).toBe(200);
    } finally {
      clock.mockRestore();
      await ctx.stop();
    }
  });
});
