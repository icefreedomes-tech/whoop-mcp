import { createHash, timingSafeEqual } from "node:crypto";
import type { OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";

export function safeTokenCompare(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  return timingSafeEqual(
    createHash("sha256").update(provided).digest(),
    createHash("sha256").update(expected).digest()
  );
}

/**
 * Whether a token opens the server, and whose it is: `true` for the owner's own
 * token, otherwise the id of the connection it belongs to.
 */
export type BearerVerdict = boolean | string;

/** One policy for HTTP requests and long-lived SSE connections. */
export function createBearerValidator(
  authToken: string,
  provider: Pick<OAuthServerProvider, "verifyAccessToken">,
  resourceUrl: URL
): (token: string) => Promise<BearerVerdict> {
  return async (token) => {
    if (safeTokenCompare(token, authToken)) return true;
    try {
      const auth = await provider.verifyAccessToken(token);
      const valid =
        auth.scopes.includes("mcp") &&
        (auth.resource === undefined || auth.resource.href === resourceUrl.href);
      if (!valid) return false;
      const connection = auth.extra?.connection;
      // Access tokens from before connections were stored know only their client
      return typeof connection === "string" ? connection : `client:${auth.clientId}`;
    } catch {
      return false;
    }
  };
}
