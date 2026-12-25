import { describe, expect, it } from "vitest";
import { createBearerValidator } from "../../src/transport/bearer-auth.js";
import { createConnectionStore } from "../../src/transport/connections.js";
import { OAuthConnectorProvider } from "../../src/transport/oauth-connector.js";
import { signToken } from "../../src/transport/oauth-jwt.js";

describe("connector bearer authorization", () => {
  it("accepts access JWTs and static tokens, rejects wrong grants, expiry and refresh tokens", async () => {
    const secret = new TextEncoder().encode("a".repeat(32));
    const connections = createConnectionStore();
    const provider = new OAuthConnectorProvider({
      client: { clientId: "test", clientName: "test", redirectUris: ["https://claude.ai/cb"] },
      allowedRedirectUris: ["https://claude.ai/cb"],
      jwtSecret: secret,
      scopes: ["mcp"],
      connections,
    });
    const resource = new URL("https://whoop.example/mcp");
    const validate = createBearerValidator("static-token", provider, resource);
    const defaults = { clientId: "test", scopes: ["mcp"], type: "access" as const, ttlSeconds: 60 };
    try {
      expect(await validate("static-token")).toBe(true);
      // Whose token it is: MCP sessions are bound to it.
      const connection = await connections.open(
        { clientId: "test", name: "test" },
        { id: "r1", expiresAt: Date.now() }
      );
      const access = { ...defaults, connection };
      expect(await validate(await signToken(access, secret))).toBe(connection);
      expect(await validate(await signToken({ ...access, resource: resource.href }, secret))).toBe(
        connection
      );
      for (const overrides of [
        { resource: "https://other.example/mcp" },
        { scopes: [] },
        { connection: undefined },
        { connection: "never-opened" },
        { type: "refresh" as const },
        { ttlSeconds: -1 },
      ]) {
        expect(await validate(await signToken({ ...access, ...overrides }, secret))).toBe(false);
      }
      expect(await validate("invalid.jwt")).toBe(false);
    } finally {
      provider.stop();
    }
  });
});
