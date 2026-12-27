import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createConnectionStore } from "../../src/transport/connections.js";
import { DynamicClientsStore } from "../../src/transport/oauth-clients.js";
import { createOAuthApp } from "../../src/transport/oauth-connector.js";

const PUBLIC_URL = "https://mcp.example.com";
const LEGACY_REDIRECT = "https://claude.ai/api/mcp/callback";
const SECRET = randomBytes(32);
const PASSWORD = "test-connector-password";
const REGISTERED_LOOPBACK = "http://127.0.0.1/callback/demo";
const LIVE_LOOPBACK = "http://127.0.0.1:49152/callback/demo";

async function start(
  dynamicClients = true,
  dynamicRedirectUris: string[] = [],
  connections = createConnectionStore()
): Promise<{
  base: string;
  provider: ReturnType<typeof createOAuthApp>["provider"];
  stop: () => Promise<void>;
}> {
  const { app, close, provider } = createOAuthApp({
    connectorPassword: PASSWORD,
    dynamicClients,
    dynamicRedirectUris,
    connections,
    publicUrl: PUBLIC_URL,
    allowedRedirectUris: [LEGACY_REDIRECT],
    jwtSecret: SECRET,
    scopes: ["mcp"],
    client: { clientId: "legacy-claude", redirectUris: [LEGACY_REDIRECT] },
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    provider,
    async stop() {
      close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function register(base: string, redirect: string, method = "none"): Promise<Response> {
  return fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      redirect_uris: [redirect],
      client_name: "Test agent",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
    }),
  });
}

describe("Multi-agent OAuth discovery and registration", () => {
  it("advertises registration and mcp scope and preserves static Claude client", async () => {
    const ctx = await start();
    try {
      const metadata = await (
        await fetch(`${ctx.base}/.well-known/oauth-authorization-server`)
      ).json();
      expect(metadata.registration_endpoint).toBe(`${PUBLIC_URL}/register`);
      expect(metadata.scopes_supported).toEqual(["mcp"]);
      expect(ctx.provider.clientsStore.getClient("legacy-claude")?.redirect_uris).toEqual([
        LEGACY_REDIRECT,
      ]);
    } finally {
      await ctx.stop();
    }
  });

  it("registers native agent, authorizes ephemeral loopback with PKCE and refreshes after restarting", async () => {
    const volume: { text?: string } = {};
    const stored = (): ReturnType<typeof createConnectionStore> =>
      createConnectionStore({
        text: volume.text,
        write: async (text) => {
          volume.text = text;
        },
      });
    const ctx = await start(true, [], stored());
    let refreshToken = "";
    let accessToken = "";
    let clientId = "";
    try {
      const registration = await register(ctx.base, REGISTERED_LOOPBACK);
      expect(registration.status).toBe(201);
      const client = await registration.json();
      clientId = client.client_id;
      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const form = new URLSearchParams({
        client_id: clientId,
        redirect_uri: LIVE_LOOPBACK,
        response_type: "code",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "test-state",
      });
      const page = await fetch(`${ctx.base}/authorize?${form}`);
      expect(page.headers.get("content-security-policy")).toContain("http://127.0.0.1:49152");
      const pageHtml = await page.text();
      expect(pageHtml).toContain("Callback destination:");
      expect(pageHtml).toContain("Native application");
      expect(pageHtml).toContain(">http://127.0.0.1:49152/callback/demo<");
      const unauthorized = await fetch(`${ctx.base}/authorize`, {
        method: "POST",
        body: form,
        redirect: "manual",
      });
      expect(unauthorized.status).toBe(401);
      expect(await unauthorized.text()).toContain(">http://127.0.0.1:49152/callback/demo<");
      form.set("connector_password", PASSWORD);
      const auth = await fetch(`${ctx.base}/authorize`, {
        method: "POST",
        body: form,
        redirect: "manual",
      });
      expect(auth.status).toBe(302);
      const callback = new URL(auth.headers.get("location")!);
      expect(callback.origin + callback.pathname).toBe(LIVE_LOOPBACK);
      const code = callback.searchParams.get("code");
      expect(code).toBeTruthy();
      const token = await fetch(`${ctx.base}/token`, {
        method: "POST",
        body: new URLSearchParams({
          client_id: clientId,
          grant_type: "authorization_code",
          code: code!,
          code_verifier: verifier,
          redirect_uri: LIVE_LOOPBACK,
        }),
      });
      expect(token.status).toBe(200);
      const result = await token.json();
      expect(result.scope).toBe("mcp");
      expect((await ctx.provider.verifyAccessToken(result.access_token)).resource?.href).toBe(
        `${PUBLIC_URL}/mcp`
      );
      refreshToken = result.refresh_token;
      accessToken = result.access_token;
    } finally {
      await ctx.stop();
    }
    const restarted = await start(true, [], stored());
    try {
      const refreshed = await fetch(`${restarted.base}/token`, {
        method: "POST",
        body: new URLSearchParams({
          client_id: clientId,
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        }),
      });
      expect(refreshed.status).toBe(200);
    } finally {
      await restarted.stop();
    }
    const disabled = await start(false);
    try {
      await expect(disabled.provider.verifyAccessToken(accessToken)).rejects.toThrow(/client/);
    } finally {
      await disabled.stop();
    }
  });

  it("rejects arbitrary or deceptive redirect hosts, accepts official cloud callback", async () => {
    const ctx = await start();
    try {
      for (const uri of [
        "https://evil.example/callback",
        "https://chatgpt.com.evil.example/connector/oauth/x",
        "http://127.0.0.1.evil.example/callback",
        "https://chatgpt.com/connector/oauth/x?next=https://evil.example",
        "http://127.0.0.1/callback#frag",
      ]) {
        expect((await register(ctx.base, uri)).status).toBe(400);
      }
      expect((await register(ctx.base, "https://chatgpt.com/connector/oauth/safe-id")).status).toBe(
        201
      );
    } finally {
      await ctx.stop();
    }
  });

  it("allows additional explicitly trusted hosted agents without expanding static Claude redirects", async () => {
    const redirect = "https://agent.example.org/oauth/callback";
    const ctx = await start(true, [redirect]);
    try {
      expect((await register(ctx.base, redirect)).status).toBe(201);
      expect(ctx.provider.allowsRedirect("legacy-claude", redirect)).toBe(false);
      expect((await register(ctx.base, "https://agent.example.org/other")).status).toBe(400);
    } finally {
      await ctx.stop();
    }
  });

  it("can disable discovery without removing legacy authorization", async () => {
    const ctx = await start(false);
    try {
      const metadata = await (
        await fetch(`${ctx.base}/.well-known/oauth-authorization-server`)
      ).json();
      expect(metadata.registration_endpoint).toBeUndefined();
      expect(ctx.provider.clientsStore.getClient("legacy-claude")).toBeDefined();
      expect((await register(ctx.base, REGISTERED_LOOPBACK)).status).toBe(404);
    } finally {
      await ctx.stop();
    }
  });

  it("issues persistent separate confidential credentials without allowing id tampering", async () => {
    const ctx = await start();
    try {
      const response = await register(
        ctx.base,
        "https://chatgpt.com/connector_platform_oauth_redirect",
        "client_secret_post"
      );
      expect(response.status).toBe(201);
      const client = await response.json();
      expect(client.client_secret).toBeTruthy();
      expect(client.client_id).not.toContain(client.client_secret);
      expect(ctx.provider.clientsStore.getClient(client.client_id + "x")).toBeUndefined();
      expect(ctx.provider.clientsStore.getClient(client.client_id)?.client_secret).toBe(
        client.client_secret
      );
    } finally {
      await ctx.stop();
    }
  });
});

it("does not display an unregistered destination as a trusted callback", async () => {
  const ctx = await start();
  try {
    const query = new URLSearchParams({
      client_id: "legacy-claude",
      redirect_uri: "https://evil.example/redirect",
    });
    const page = await fetch(ctx.base + "/authorize?" + query);
    const html = await page.text();
    expect(html).toContain("Unverified callback destination.");
    expect(html).not.toContain(">https://evil.example/redirect<");
    expect(page.headers.get("content-security-policy")).not.toContain("evil.example");
  } finally {
    await ctx.stop();
  }
});

describe("the callback of a registered agent", () => {
  const hosted = ["https://one.example/cb", "https://two.example/cb"];
  const store = new DynamicClientsStore(SECRET, hosted);
  const idWith = (redirect: string): string =>
    store.registerClient({ redirect_uris: [redirect], token_endpoint_auth_method: "none" })
      .client_id;

  it("may change nothing but the port on the same computer", () => {
    const id = idWith(REGISTERED_LOOPBACK);
    expect(store.allowsRedirect(id, REGISTERED_LOOPBACK)).toBe(true);
    expect(store.allowsRedirect(id, LIVE_LOOPBACK)).toBe(true);
    for (const other of [
      "http://127.0.0.1:49152/callback/other",
      "http://localhost:49152/callback/demo",
      "https://127.0.0.1:49152/callback/demo",
    ])
      expect(store.allowsRedirect(id, other), other).toBe(false);
  });

  it("is not that of another agent, though the server allows both", () => {
    const id = idWith(hosted[0]!);
    expect(store.allowsRedirect(id, hosted[0]!)).toBe(true);
    expect(store.allowsRedirect(id, hosted[1]!)).toBe(false);
    expect(store.allowsRedirect(id, "https://one.example:8443/cb")).toBe(false);
  });

  it("counts no more once the server allows it no more", () => {
    const id = idWith(hosted[0]!);
    expect(new DynamicClientsStore(SECRET, []).allowsRedirect(id, hosted[0]!)).toBe(false);
  });
});
