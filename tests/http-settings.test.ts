/**
 * How main() turns environment variables into the HTTP transport and its OAuth
 * connector. A switch that is read wrong opens a door without any other sign.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateOAuthAppOptions } from "../src/transport/oauth-connector.js";
import type { HttpServerOptions } from "../src/transport/http.js";

const seen = vi.hoisted(() => ({
  createHttpServer: vi.fn(),
  createOAuthApp: vi.fn(),
  createBearerValidator: vi.fn(),
  closeConnector: vi.fn(),
  get: vi.fn(),
}));

vi.mock("../src/auth/oauth.js", () => ({
  authenticate: () => Promise.resolve("access"),
  refreshAccessToken: vi.fn(),
  toOAuthTokens: vi.fn(),
}));
vi.mock("../src/auth/token-store.js", () => ({
  openTokenFiles: () => ({ load: () => Promise.resolve(null) }),
}));
vi.mock("../src/api/client.js", () => ({ createWhoopClient: () => ({ get: seen.get }) }));
vi.mock("../src/transport/http.js", () => ({ createHttpServer: seen.createHttpServer }));
vi.mock("../src/transport/connections.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/transport/connections.js")>();
  return {
    ...original,
    openConnectionFile: () => Promise.resolve(original.createConnectionStore()),
  };
});
vi.mock("../src/transport/oauth-connector.js", () => ({ createOAuthApp: seen.createOAuthApp }));
vi.mock("../src/transport/bearer-auth.js", () => ({
  createBearerValidator: seen.createBearerValidator,
}));

const OWNER = "test-bearer-token-32chars-aaaa";
const CONNECTOR = {
  MCP_CONNECTOR_PASSWORD: "a-long-test-password",
  PUBLIC_URL: "https://whoop.example",
  ALLOWED_REDIRECT_URIS: "https://claude.ai/cb, https://claude.com/cb",
};
const app = vi.fn();
const provider = {};
const validator = vi.fn();
const originalEnv = { ...process.env };

beforeEach(() => {
  vi.resetAllMocks();
  seen.createOAuthApp.mockReturnValue({ app, provider, close: seen.closeConnector });
  seen.createBearerValidator.mockReturnValue(validator);
  seen.createHttpServer.mockResolvedValue({ close: () => Promise.resolve() });
  for (const name of Object.keys(process.env)) {
    if (/^(MCP_|WHOOP_|PORT$|PUBLIC_URL$|ALLOWED_REDIRECT_URIS$|LOG_)/.test(name)) {
      delete process.env[name];
    }
  }
});
afterEach(() => {
  process.env = { ...originalEnv };
  vi.restoreAllMocks();
});

async function startWith(env: Record<string, string>): Promise<HttpServerOptions> {
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(process.env, {
    WHOOP_CLIENT_ID: "id",
    WHOOP_CLIENT_SECRET: "key",
    MCP_TRANSPORT: "http",
    MCP_AUTH_TOKEN: OWNER,
    LOG_LEVEL: "error",
    ...env,
  });
  const { main } = await import("../src/index.js");
  await main();
  return seen.createHttpServer.mock.calls[0]![0] as HttpServerOptions;
}

const connectorOptions = (): CreateOAuthAppOptions =>
  seen.createOAuthApp.mock.calls[0]![0] as CreateOAuthAppOptions;

describe("the HTTP transport", () => {
  it("answers for WHOOP as it finds it", async () => {
    const { healthCheck } = await startWith({});
    seen.get.mockResolvedValueOnce({});
    expect(await healthCheck!()).toBe(true);
    seen.get.mockRejectedValueOnce(new Error("down"));
    expect(await healthCheck!()).toBe(false);
    expect(seen.get.mock.calls).toEqual([["/v2/user/profile/basic"], ["/v2/user/profile/basic"]]);
  });

  it.each(Object.keys(CONNECTOR))(
    "runs without the connector while %s is missing",
    async (name) => {
      const options = await startWith({ ...CONNECTOR, [name]: "" });
      expect(seen.createOAuthApp).not.toHaveBeenCalled();
      expect(options.oauthHandler).toBeUndefined();
      expect(options.validateBearerToken).toBeUndefined();
      expect(options.resourceMetadataUrl).toBeUndefined();
      expect(options.publicUrl).toBeUndefined();
    }
  );

  it("serves the connector and asks it about tokens", async () => {
    const options = await startWith(CONNECTOR);
    expect(options).toMatchObject({
      publicUrl: "https://whoop.example",
      resourceMetadataUrl: "https://whoop.example/.well-known/oauth-protected-resource/mcp",
    });
    expect(options.oauthHandler).toBe(app);
    expect(options.validateBearerToken).toBe(validator);
    expect(seen.createBearerValidator.mock.calls).toEqual([
      [OWNER, provider, new URL("https://whoop.example/mcp")],
    ]);
  });
});

describe("a short secret", () => {
  it("does not stop the server, and is named in its log without its value", async () => {
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((text) => !!written.push(String(text)));
    await startWith({
      LOG_LEVEL: "warn",
      MCP_AUTH_TOKEN: "tiny-key",
      MCP_JWT_SECRET: "k".repeat(32),
    });
    const lines = written.join("").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("MCP_AUTH_TOKEN has fewer than 32 characters");
    expect(lines[0]).not.toContain("tiny-key");
  });
});

describe("the connector", () => {
  const redirectUris = ["https://claude.ai/cb", "https://claude.com/cb"];

  it("has these settings when nothing else is said", async () => {
    await startWith(CONNECTOR);
    const { connections, logger, jwtSecret, ...options } = connectorOptions();
    expect(connections).toHaveProperty("open");
    expect(logger).toHaveProperty("info");
    expect(options).toEqual({
      ownerToken: OWNER,
      connectorPassword: "a-long-test-password",
      publicUrl: "https://whoop.example",
      allowedRedirectUris: redirectUris,
      scopes: ["mcp"],
      client: {
        clientId: "whoop-mcp-connector",
        clientName: "WHOOP MCP Connector",
        redirectUris,
      },
      dynamicClients: true,
      deviceAuth: true,
      dynamicRedirectUris: [],
      trustProxy: false,
    });
    const { deriveJwtSecret } = await import("../src/transport/oauth-helpers.js");
    expect(jwtSecret).toEqual(await deriveJwtSecret(OWNER));
  });

  it("follows every setting", async () => {
    const http = await startWith({
      ...CONNECTOR,
      MCP_JWT_SECRET: "a-secret-of-its-own-with-32-chars",
      MCP_OAUTH_CLIENT_ID: "another-client",
      MCP_DYNAMIC_CLIENTS: "false",
      MCP_DEVICE_AUTH: "false",
      MCP_DYNAMIC_REDIRECT_URIS: "https://agent.example/cb",
      MCP_TRUST_PROXY: "1",
    });
    const options = connectorOptions();
    expect(options).toMatchObject({
      client: { clientId: "another-client" },
      dynamicClients: false,
      deviceAuth: false,
      dynamicRedirectUris: ["https://agent.example/cb"],
      trustProxy: 1,
    });
    expect(Buffer.from(options.jwtSecret).toString()).toBe("a-secret-of-its-own-with-32-chars");
    expect(http.trustProxy).toBe(true);
  });
});

it.each(["SIGTERM", "SIGINT"] as const)("ends the connector on %s", async (signal) => {
  const known = new Set(process.listeners(signal));
  await startWith(CONNECTOR);
  const ended = new Promise<unknown>((resolve) => {
    vi.spyOn(process, "exit").mockImplementation(((code: number) => resolve(code)) as () => never);
  });
  const [shutdown] = process.listeners(signal).filter((listener) => !known.has(listener));
  shutdown!(signal);
  expect(await ended).toBe(0);
  expect(seen.closeConnector).toHaveBeenCalledOnce();
});
