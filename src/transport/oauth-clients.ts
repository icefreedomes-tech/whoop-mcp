import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { InvalidClientMetadataError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

type NewClient = Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">;

const PREFIX = "whoop-agent-v1";
const MAX_ID_LENGTH = 4096;
const MAX_NAME_LENGTH = 64;
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
const payloadSchema = z.object({
  nonce: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  redirectUris: z.array(z.string().max(512)).min(1).max(3),
  method: z.enum(["none", "client_secret_post"]),
  issued: z.number().int().positive(),
  /** What the agent calls itself. Older registrations have none. */
  name: z.string().max(MAX_NAME_LENGTH).optional(),
});

type Registration = z.infer<typeof payloadSchema>;

function safeUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if (url.href !== raw || url.username || url.password || url.hash || url.search)
      return undefined;
    return url;
  } catch {
    return undefined;
  }
}

function isLoopback(url: URL): boolean {
  return url.protocol === "http:" && LOOPBACK.has(url.hostname);
}

/** Native callbacks may change only the ephemeral localhost port (RFC 8252). */
function matchesRedirect(requested: string, registered: string): boolean {
  if (requested === registered) return true;
  const req = safeUrl(requested);
  const reg = safeUrl(registered);
  return (
    !!req &&
    !!reg &&
    isLoopback(req) &&
    isLoopback(reg) &&
    req.hostname === reg.hostname &&
    req.pathname === reg.pathname
  );
}

/** Never allow an arbitrary internet redirect or a URL controlled via query/hash. */
function allowedRedirect(raw: string, configured: string[]): boolean {
  const url = safeUrl(raw);
  if (!url) return false;
  if (isLoopback(url)) return /^\/[A-Za-z0-9_/-]{1,200}$/.test(url.pathname);
  if (url.protocol !== "https:") return false;
  if (configured.includes(raw)) return true;
  return (
    url.origin === "https://chatgpt.com" &&
    (url.pathname === "/connector_platform_oauth_redirect" ||
      /^\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname))
  );
}

/**
 * Signed, bounded client IDs carry only public registration metadata.
 * They survive process restarts without a database. Client secrets are separately
 * derived, never embedded in the ID. Registration itself grants no WHOOP access.
 * All clients still need password consent, PKCE, and the normal token exchange.
 */
export class DynamicClientsStore {
  constructor(
    private readonly secret: Uint8Array,
    private readonly allowed: string[]
  ) {}

  private mac(purpose: string, value: string): Buffer {
    return createHmac("sha256", this.secret).update(`whoop-dcr-v1:${purpose}:${value}`).digest();
  }

  private toClient(clientId: string, entry: Registration): OAuthClientInformationFull {
    return {
      client_id: clientId,
      client_id_issued_at: entry.issued,
      ...(entry.name && { client_name: entry.name }),
      redirect_uris: entry.redirectUris,
      token_endpoint_auth_method: entry.method,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...(entry.method === "client_secret_post"
        ? {
            client_secret: this.mac("client-secret", clientId).toString("base64url"),
            client_secret_expires_at: 0,
          }
        : {}),
    };
  }

  registerClient(input: NewClient): OAuthClientInformationFull {
    const result = payloadSchema.safeParse({
      nonce: randomBytes(16).toString("base64url"),
      redirectUris: input.redirect_uris,
      method: input.token_endpoint_auth_method ?? "client_secret_post",
      issued: Math.floor(Date.now() / 1000),
      name: input.client_name?.slice(0, MAX_NAME_LENGTH),
    });
    if (
      !result.success ||
      !result.data.redirectUris.every((uri) => allowedRedirect(uri, this.allowed)) ||
      input.grant_types?.some(
        (grant) => grant !== "authorization_code" && grant !== "refresh_token"
      ) ||
      input.response_types?.some((type) => type !== "code")
    ) {
      throw new InvalidClientMetadataError("Unsupported OAuth registration or redirect URI");
    }
    const encoded = Buffer.from(JSON.stringify(result.data)).toString("base64url");
    const id = `${PREFIX}.${encoded}.${this.mac("client-id", encoded).toString("base64url")}`;
    return this.toClient(id, result.data);
  }

  getClient(clientId: string): OAuthClientInformationFull | undefined {
    if (clientId.length > MAX_ID_LENGTH) return undefined;
    const [prefix, payload, signature, extra] = clientId.split(".");
    if (prefix !== PREFIX || !payload || !signature || extra !== undefined) return undefined;
    const actual = Buffer.from(signature, "base64url");
    const expected = this.mac("client-id", payload);
    if (
      signature !== actual.toString("base64url") ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      return undefined;
    try {
      const result = payloadSchema.safeParse(
        JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
      );
      if (
        !result.success ||
        !result.data.redirectUris.every((uri) => allowedRedirect(uri, this.allowed))
      )
        return undefined;
      return this.toClient(clientId, result.data);
    } catch {
      return undefined;
    }
  }

  allowsRedirect(clientId: string, uri: string): boolean {
    const client = this.getClient(clientId);
    return (
      allowedRedirect(uri, this.allowed) &&
      !!client?.redirect_uris.some((registered) => matchesRedirect(uri, registered))
    );
  }
}
