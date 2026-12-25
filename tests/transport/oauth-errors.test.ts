/**
 * A client decides what to do next from the OAuth error code: `invalid_grant`
 * tells it to sign in again, while 500 `server_error` reads as an outage.
 */

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConnectionStore, type ConnectionStore } from "../../src/transport/connections.js";
import { createOAuthApp } from "../../src/transport/oauth-connector.js";
import { signToken, type SignTokenOptions } from "../../src/transport/oauth-jwt.js";

const REDIRECT = "https://claude.ai/api/mcp/callback";
const AGENT_REDIRECT = "http://127.0.0.1/callback/demo";
const PASSWORD = "test-connector-password";
const SECRET = randomBytes(32);
const VERIFIER = "v".repeat(43);

let base: string;
let stop: () => Promise<void>;
let connections: ConnectionStore;

beforeEach(async () => {
  connections = createConnectionStore();
  const { app, close } = createOAuthApp({
    connections,
    connectorPassword: PASSWORD,
    publicUrl: "https://mcp.example.com",
    allowedRedirectUris: [REDIRECT],
    jwtSecret: SECRET,
    scopes: ["mcp"],
    client: { clientId: "claude", redirectUris: [REDIRECT] },
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stop = async () => {
    close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
});

afterEach(() => stop());

async function token(overrides: Partial<SignTokenOptions> = {}): Promise<string> {
  const agent = { clientId: "claude", name: "Claude" };
  const connection = await connections.open(agent, { id: "one", expiresAt: Date.now() });
  return signToken(
    {
      clientId: "claude",
      scopes: ["mcp"],
      ttlSeconds: 600,
      type: "refresh",
      jti: "one",
      connection,
      ...overrides,
    },
    SECRET
  );
}

async function postToken(
  params: Record<string, string>
): Promise<{ status: number; error: string }> {
  const response = await fetch(`${base}/token`, {
    method: "POST",
    body: new URLSearchParams({ client_id: "claude", ...params }),
  });
  const body = (await response.json()) as { error: string };
  return { status: response.status, error: body.error };
}

function refresh(
  refreshToken: string,
  extra: Record<string, string> = {}
): ReturnType<typeof postToken> {
  return postToken({ grant_type: "refresh_token", refresh_token: refreshToken, ...extra });
}

async function authorize(params: Record<string, string>): Promise<URL> {
  const response = await fetch(`${base}/authorize`, {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({
      client_id: "claude",
      redirect_uri: REDIRECT,
      response_type: "code",
      code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
      code_challenge_method: "S256",
      connector_password: PASSWORD,
      ...params,
    }),
  });
  return new URL(response.headers.get("location")!);
}

describe("refresh token grant errors", () => {
  const invalidGrant = { status: 400, error: "invalid_grant" };

  it.each<[string, Partial<SignTokenOptions>]>([
    ["an expired token", { ttlSeconds: -10 }],
    ["a token of another client", { clientId: "someone-else" }],
    ["an access token", { type: "access" }],
  ])("answers invalid_grant to %s", async (_name, overrides) => {
    expect(await refresh(await token(overrides))).toEqual(invalidGrant);
  });

  it("answers invalid_grant to a token without an id", async () => {
    expect(await refresh(await token({ jti: undefined }))).toEqual(invalidGrant);
  });

  it("answers invalid_grant to text that is not a token", async () => {
    expect(await refresh("not-a-token")).toEqual(invalidGrant);
  });

  it("answers invalid_grant to a token used twice", async () => {
    const used = await token();
    expect((await refresh(used)).status).toBe(200);
    expect(await refresh(used)).toEqual(invalidGrant);
  });

  it("answers invalid_scope to a scope outside the grant", async () => {
    expect(await refresh(await token(), { scope: "admin" })).toEqual({
      status: 400,
      error: "invalid_scope",
    });
  });

  it("answers invalid_target to another resource", async () => {
    expect(await refresh(await token(), { resource: "https://other.example/mcp" })).toEqual({
      status: 400,
      error: "invalid_target",
    });
  });
});

describe("authorization code grant errors", () => {
  const invalidGrant = { status: 400, error: "invalid_grant" };

  function exchange(
    code: string,
    extra: Record<string, string> = {}
  ): ReturnType<typeof postToken> {
    return postToken({ grant_type: "authorization_code", code, code_verifier: VERIFIER, ...extra });
  }

  it("answers invalid_grant to an unknown code", async () => {
    expect(await exchange("nope")).toEqual(invalidGrant);
  });

  it("answers invalid_grant to a different redirect_uri", async () => {
    const code = (await authorize({})).searchParams.get("code")!;
    expect(await exchange(code, { redirect_uri: "https://claude.ai/other" })).toEqual(invalidGrant);
  });
});

describe("authorization request errors of a registered agent", () => {
  async function registerAgent(): Promise<string> {
    const response = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [AGENT_REDIRECT],
        client_name: "Test agent",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    return ((await response.json()) as { client_id: string }).client_id;
  }

  it.each([
    ["invalid_scope", { scope: "admin" }],
    ["invalid_target", { resource: "https://other.example/mcp" }],
  ])("redirects back with %s", async (error, params) => {
    const location = await authorize({
      client_id: await registerAgent(),
      redirect_uri: AGENT_REDIRECT,
      ...params,
    });
    expect(location.searchParams.get("error")).toBe(error);
  });
});
