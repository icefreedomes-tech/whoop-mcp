/**
 * OAuth 2.1 connector provider for trusted MCP agents.
 *
 * Implements the SDK's `OAuthServerProvider` interface. The connector lets
 * claude.ai web/mobile clients authenticate to the MCP server via OAuth 2.1
 * + PKCE S256, with a connector password as the user-facing credential.
 *
 * Architecture:
 * - Existing static Claude client plus signed registrations for trusted clients.
 * - Authorization codes stored in-memory with 60s TTL, one-time use.
 * - Access/refresh tokens are signed JWTs (HS256, HKDF-derived key).
 * - Static and hosted redirects match exactly; native loopback ports may vary.
 *   Authorization codes remain bound to the exact redirect used in the grant.
 */

import { createHash, timingSafeEqual } from "node:crypto";

import express, { type Request, type Response, type NextFunction } from "express";
import { rateLimit } from "express-rate-limit";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type {
  OAuthServerProvider,
  AuthorizationParams,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import { DynamicClientsStore } from "./oauth-clients.js";
import { DEVICE_CLIENT_ID, DEVICE_GRANT_TYPE, mountDeviceAuthorization } from "./oauth-device.js";
import {
  createOAuthMetadata,
  mcpAuthRouter,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import { metadataHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/metadata.js";
import {
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

import type { Logger } from "../logging/logger.js";
import {
  createConnectionStore,
  type Agent,
  type ConnectionStore,
  type RefreshTokenId,
} from "./connections.js";
import { mountConnectionsForOwner } from "./connections-owner.js";
import {
  AuthCodeStore,
  generateAuthCode,
  generateJti,
  isAllowedRedirectUri,
  validateConnectorPassword,
  validatePublicUrl,
} from "./oauth-helpers.js";
import {
  signToken,
  verifyToken,
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from "./oauth-jwt.js";

// ---------------------------------------------------------------------------
// Static client store — registers a single connector client at startup
// ---------------------------------------------------------------------------

export interface ConnectorClientConfig {
  clientId: string;
  clientSecret?: string;
  redirectUris: string[];
  clientName?: string;
}

class ConnectorClientsStore implements OAuthRegisteredClientsStore {
  private readonly client: OAuthClientInformationFull;
  readonly registerClient?: NonNullable<OAuthRegisteredClientsStore["registerClient"]>;

  constructor(
    config: ConnectorClientConfig,
    private readonly dynamic?: DynamicClientsStore,
    private readonly deviceEnabled = false
  ) {
    if (deviceEnabled && config.clientId === DEVICE_CLIENT_ID)
      throw new Error("Reserved device client ID");
    if (dynamic) this.registerClient = (input) => dynamic.registerClient(input);
    this.client = {
      client_id: config.clientId,
      redirect_uris: config.redirectUris,
      ...(config.clientSecret !== undefined && { client_secret: config.clientSecret }),
      ...(config.clientName !== undefined && { client_name: config.clientName }),
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  getClient(clientId: string): OAuthClientInformationFull | undefined {
    if (clientId === this.client.client_id) return this.client;
    if (this.deviceEnabled && clientId === DEVICE_CLIENT_ID)
      return {
        client_id: DEVICE_CLIENT_ID,
        redirect_uris: [],
        token_endpoint_auth_method: "none",
        grant_types: [DEVICE_GRANT_TYPE, "refresh_token"],
        response_types: [],
      };
    return this.dynamic?.getClient(clientId);
  }

  isDynamic(clientId: string): boolean {
    return clientId !== this.client.client_id && !!this.dynamic?.getClient(clientId);
  }

  allowsRedirect(clientId: string, uri: string, configured: string[]): boolean {
    if (clientId === this.client.client_id) {
      return isAllowedRedirectUri(uri, configured) && this.client.redirect_uris.includes(uri);
    }
    return this.dynamic?.allowsRedirect(clientId, uri) ?? false;
  }
}

// ---------------------------------------------------------------------------
// Provider options
// ---------------------------------------------------------------------------

export interface OAuthConnectorOptions {
  /** Static client config (single registered claude.ai connector) */
  client: ConnectorClientConfig;
  /** Allowed redirect URIs (exact match) */
  allowedRedirectUris: string[];
  /** JWT signing key (32 bytes) — derived via HKDF or set explicitly */
  jwtSecret: Uint8Array;
  /** Default scopes granted on successful auth */
  scopes: string[];
  /** Auth code store (injectable for tests) */
  authCodeStore?: AuthCodeStore;
  resourceUrl?: URL;
  dynamicClients?: boolean;
  dynamicRedirectUris?: string[];
  deviceAuth?: boolean;
  /** Who is connected. By default it is forgotten with the process. */
  connections?: ConnectionStore;
  logger?: Pick<Logger, "warn">;
}

/** An agent, with a name by which the owner recognises it in the list of connections. */
function agentOf(client: OAuthClientInformationFull): Agent {
  const [redirect] = client.redirect_uris;
  const host = redirect ? `(${new URL(redirect).hostname})` : "";
  const name = `${client.client_name ?? ""} ${host}`.trim();
  return { clientId: client.client_id, name: name || client.client_id };
}

/** The refresh token to be issued next. */
function nextRefreshToken(): RefreshTokenId {
  return {
    id: generateJti(),
    expiresAt: Math.floor(Date.now() / 1000) + REFRESH_TOKEN_TTL_SECONDS,
  };
}

interface Grant {
  clientId: string;
  scopes: string[];
  resource?: string;
  connection: string;
  refresh: RefreshTokenId;
}

// ---------------------------------------------------------------------------
// OAuthConnectorProvider
// ---------------------------------------------------------------------------

/**
 * Grant failures throw the SDK's OAuth error classes. The SDK answers 400 with
 * their code, and a plain Error with 500 `server_error`, from which a client
 * cannot tell that it has to sign in again.
 */
export class OAuthConnectorProvider implements OAuthServerProvider {
  private readonly _clientsStore: ConnectorClientsStore;
  private readonly _resourceUrl: URL | undefined;
  readonly deviceEnabled: boolean;
  private readonly _authCodes: AuthCodeStore;
  private readonly _connections: ConnectionStore;
  private readonly _logger: Pick<Logger, "warn"> | undefined;
  private readonly _allowedRedirectUris: string[];
  private readonly _jwtSecret: Uint8Array;
  private readonly _scopes: string[];

  constructor(options: OAuthConnectorOptions) {
    this._resourceUrl = options.resourceUrl;
    const dynamic =
      options.resourceUrl && options.dynamicClients !== false
        ? new DynamicClientsStore(options.jwtSecret, options.dynamicRedirectUris ?? [])
        : undefined;
    this.deviceEnabled =
      !!dynamic && options.deviceAuth !== false && options.scopes.includes("mcp");
    this._clientsStore = new ConnectorClientsStore(options.client, dynamic, this.deviceEnabled);
    this._authCodes = options.authCodeStore ?? new AuthCodeStore();
    this._connections = options.connections ?? createConnectionStore();
    this._logger = options.logger;
    this._allowedRedirectUris = options.allowedRedirectUris;
    this._jwtSecret = options.jwtSecret;
    this._scopes = options.scopes;
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return this._clientsStore;
  }

  /**
   * Begin authorization. The SDK has already validated `client_id`, `state`,
   * `code_challenge`, and `code_challenge_method=S256` before reaching here.
   *
   * We additionally enforce that `redirect_uri` exactly matches our allowlist
   * (the SDK's check is against the client's registered URIs, but we want a
   * second layer using `ALLOWED_REDIRECT_URIS` for defense in depth).
   *
   * Note: the password prompt UI is implemented separately as a route that
   * sits in front of the SDK's authorize handler; by the time we get here,
   * password verification has already passed (or this is being called by a
   * trusted internal flow).
   */
  async authorize(
    _client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response
  ): Promise<void> {
    // Enforce PKCE S256 (defense in depth — SDK already enforces this in the
    // schema, but we make the contract explicit here)
    if (!params.codeChallenge) {
      throw new Error("PKCE code_challenge is required");
    }

    // Validate redirect_uri against our allowlist
    if (!this.allowsRedirect(_client.client_id, params.redirectUri)) {
      throw new Error(`redirect_uri not in ALLOWED_REDIRECT_URIS: ${params.redirectUri}`);
    }

    // Generate a one-time authorization code
    const grant = this.resolveGrant(_client.client_id, params);
    const code = generateAuthCode();
    this._authCodes.store(code, {
      clientId: _client.client_id,
      codeChallenge: params.codeChallenge,
      codeChallengeMethod: "S256",
      redirectUri: params.redirectUri,
      state: params.state ?? "",
      scopes: grant.scopes,
      ...(grant.resource !== undefined && { resource: grant.resource }),
    });

    // Build redirect URL with code (and state if provided)
    const redirectUrl = new URL(params.redirectUri);
    redirectUrl.searchParams.set("code", code);
    if (params.state) {
      redirectUrl.searchParams.set("state", params.state);
    }

    res.redirect(redirectUrl.toString());
  }

  allowsRedirect(clientId: string, uri: string): boolean {
    return this._clientsStore.allowsRedirect(clientId, uri, this._allowedRedirectUris);
  }

  private resolveGrant(
    clientId: string,
    params: AuthorizationParams
  ): { scopes: string[]; resource?: string } {
    const resource = (this._resourceUrl ?? params.resource)?.href;
    if (params.resource && params.resource.href !== resource) {
      throw new InvalidTargetError("Incorrect resource indicator");
    }
    const granted = resource === undefined ? {} : { resource };
    if (!this._clientsStore.isDynamic(clientId))
      return { scopes: params.scopes ?? this._scopes, ...granted };
    const scopes = params.scopes?.length ? params.scopes : this._scopes;
    if (scopes.some((scope) => !this._scopes.includes(scope)))
      throw new InvalidScopeError("Unsupported scope");
    return { scopes, ...granted };
  }

  /**
   * Return the codeChallenge stored when the authorization began.
   * Used by the SDK's PKCE verifier check. A spent code has one too, so that
   * only whoever holds its verifier is taken at their word that it came again.
   */
  async challengeForAuthorizationCode(
    _client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const record =
      this._authCodes.peek(authorizationCode) ?? this._authCodes.spent(authorizationCode);
    if (!record) {
      throw new InvalidGrantError("Invalid or expired authorization code");
    }
    return record.codeChallenge;
  }

  /**
   * Exchange an authorization code for access + refresh tokens. A code counts
   * once, and only for a request that is right in every part.
   */
  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    const record = this._authCodes.peek(authorizationCode);
    if (!record) {
      await this._endReplayed(client, authorizationCode);
      throw new InvalidGrantError("Invalid, expired, or already-consumed authorization code");
    }

    // redirect_uri must exactly match what was used in /authorize AND must be
    // in our allowlist
    if (redirectUri !== undefined && redirectUri !== record.redirectUri) {
      throw new InvalidGrantError("redirect_uri does not match the value used during /authorize");
    }
    // Code must belong to the requesting client
    if (record.clientId !== client.client_id) {
      throw new InvalidGrantError("Authorization code was issued to a different client");
    }
    if (!this.allowsRedirect(client.client_id, record.redirectUri)) {
      throw new InvalidGrantError("redirect_uri not in allowlist");
    }

    if (resource && resource.href !== record.resource) {
      throw new InvalidTargetError("resource indicator does not match the original grant");
    }
    // Nothing since `peek` awaits, so two requests cannot both get here. The
    // code is given back when its connection could not be stored.
    this._authCodes.consume(authorizationCode);
    try {
      const made = await this._connect(client, record.scopes, record.resource);
      this._authCodes.keepConnection(authorizationCode, made.connection);
      return made.tokens;
    } catch (error: unknown) {
      this._authCodes.release(authorizationCode);
      throw error;
    }
  }

  /** A code that comes twice was stolen once: what was made with it ends (RFC 6749, 4.1.2). */
  private async _endReplayed(client: OAuthClientInformationFull, code: string): Promise<void> {
    const spent = this._authCodes.spent(code);
    if (!spent || spent.clientId !== client.client_id) return;
    await this._connections.close(spent.connection);
    this._logger?.warn("oauth authorization code used again, its connection has ended", {
      agent: agentOf(client).name,
    });
  }

  /**
   * Exchange a refresh token for a new access token (and rotated refresh).
   */
  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    const verified = await verifyToken(refreshToken, this._jwtSecret).catch(() => {
      throw new InvalidGrantError("Refresh token is invalid or expired");
    });

    if (verified.type !== "refresh") {
      throw new InvalidGrantError("Token is not a refresh token");
    }
    if (verified.clientId !== client.client_id) {
      throw new InvalidGrantError("Refresh token was issued to a different client");
    }

    // A refresh token counts once, told by its jti. One without a connection is
    // older than connections are: nobody could end it, so its agent signs in anew.
    const { jti, connection } = verified;
    if (!jti || !connection) {
      throw new InvalidGrantError("This token belongs to no connection. Authorize again.");
    }

    // If scopes are requested, they must be a subset of the original grant
    const grantedScopes = verified.scopes;
    let newScopes = grantedScopes;
    if (scopes && scopes.length > 0) {
      for (const s of scopes) {
        if (!grantedScopes.includes(s)) {
          throw new InvalidScopeError("Requested scope is not in original grant");
        }
      }
      newScopes = scopes;
    }

    // Resource indicator MUST match the original grant exactly (RFC 8707 §2.2).
    // Caller-supplied resource cannot upgrade or alter the binding.
    if (resource !== undefined && resource.toString() !== verified.resource) {
      throw new InvalidTargetError("resource indicator does not match the original grant");
    }

    // The token is spent only once the whole request is valid, so a malformed
    // one does not cost the client its connection.
    const refresh = nextRefreshToken();
    await this._renew(agentOf(client), connection, jti, refresh);
    return this._issueTokens({
      clientId: client.client_id,
      scopes: newScopes,
      resource: verified.resource,
      connection,
      refresh,
    });
  }

  /** Put the next refresh token in the place of the used one. */
  private async _renew(
    agent: Agent,
    connection: string,
    used: string,
    next: RefreshTokenId
  ): Promise<void> {
    const outcome = await this._connections.renew(connection, used, next);
    if (outcome === "renewed") return;
    if (outcome === "closed") {
      throw new InvalidGrantError("This connection has ended. Authorize again.");
    }
    // RFC 9700, 4.14.2: the whole token family is over, and only this one
    this._logger?.warn("oauth refresh token used again, its connection has ended", {
      agent: agent.name,
    });
    throw new InvalidGrantError("Refresh token has already been used (replay detected)");
  }

  /**
   * End the connection of a token (RFC 7009). An unknown token, or one of
   * another client, is passed over in silence, as the RFC asks.
   */
  async revokeToken(
    client: OAuthClientInformationFull,
    { token }: OAuthTokenRevocationRequest
  ): Promise<void> {
    const verified = await verifyToken(token, this._jwtSecret).catch(() => undefined);
    if (!verified || verified.clientId !== client.client_id) return;
    if (verified.connection) await this._connections.close(verified.connection);
  }

  /** Only mounted device grant handler calls this after consuming owner-approved code. */
  async issueDeviceTokens(): Promise<OAuthTokens> {
    if (!this.deviceEnabled || !this._resourceUrl) throw new Error("Device authorization disabled");
    const client = this._clientsStore.getClient(DEVICE_CLIENT_ID)!;
    return (await this._connect(client, ["mcp"], this._resourceUrl.href)).tokens;
  }

  /**
   * Verify a presented bearer token (JWT) and return AuthInfo for the request.
   */
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const verified = await verifyToken(token, this._jwtSecret);

    if (verified.type !== "access") {
      throw new Error("Token is not an access token");
    }
    if (!this._clientsStore.getClient(verified.clientId)) {
      throw new Error("OAuth client is no longer registered");
    }
    if (verified.connection === undefined || !this._connections.isOpen(verified.connection)) {
      throw new Error("This connection has ended");
    }

    const info: AuthInfo = {
      token,
      clientId: verified.clientId,
      scopes: verified.scopes,
      expiresAt: verified.expiresAt,
      extra: { connection: verified.connection },
    };
    if (verified.resource !== undefined) {
      info.resource = new URL(verified.resource);
    }
    return info;
  }

  /**
   * Internal: shut down the auth code cleanup timer.
   * Call when stopping the server.
   */
  stop(): void {
    this._authCodes.stop();
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /** Open a connection the owner has just approved. */
  private async _connect(
    client: OAuthClientInformationFull,
    scopes: string[],
    resource: string | undefined
  ): Promise<{ connection: string; tokens: OAuthTokens }> {
    const refresh = nextRefreshToken();
    const connection = await this._connections.open(agentOf(client), refresh);
    const grant = { clientId: client.client_id, scopes, resource, connection, refresh };
    return { connection, tokens: await this._issueTokens(grant) };
  }

  private async _issueTokens({ refresh, ...grant }: Grant): Promise<OAuthTokens> {
    const [accessToken, refreshToken] = await Promise.all([
      signToken(
        { ...grant, type: "access", ttlSeconds: ACCESS_TOKEN_TTL_SECONDS },
        this._jwtSecret
      ),
      signToken(
        { ...grant, type: "refresh", ttlSeconds: REFRESH_TOKEN_TTL_SECONDS, jti: refresh.id },
        this._jwtSecret
      ),
    ]);

    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshToken,
      scope: grant.scopes.join(" "),
    };
  }
}

// ---------------------------------------------------------------------------
// Express app factory: password-prompt UI in front of the SDK's auth router
// ---------------------------------------------------------------------------

const HTML_FORBIDDEN = /[&<>"']/g;
const HTML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(HTML_FORBIDDEN, (c) => HTML_ENTITIES[c] ?? c);
}

/** Constant-time password compare (hashes both sides to avoid length leak). */
function comparePassword(provided: string, expected: string): boolean {
  if (provided.length === 0 || expected.length === 0) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

const AUTHORIZE_PARAMS = [
  "client_id",
  "redirect_uri",
  "response_type",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
  "resource",
] as const;

function describeCallback(callback: URL | undefined): string {
  if (!callback)
    return "<p>Unverified callback destination. Do not enter your password unless you initiated a trusted connection.</p>";
  const type =
    callback.protocol === "http:"
      ? "Native application"
      : callback.origin === "https://chatgpt.com"
        ? "ChatGPT callback"
        : callback.origin === "https://claude.ai"
          ? "Claude callback"
          : "Registered hosted application";
  return (
    "<p>Connection: <strong>" +
    type +
    '</strong><br>Callback destination: <code style="overflow-wrap:anywhere">' +
    escapeHtml(callback.origin + callback.pathname) +
    "</code></p>"
  );
}

function renderPasswordPage(
  params: Record<string, string>,
  callback: URL | undefined,
  error?: string
): string {
  const hidden = AUTHORIZE_PARAMS.map((k) => {
    const v = params[k];
    if (v === undefined) return "";
    return `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`;
  }).join("\n      ");

  const errorBlock = error
    ? `<p style="color:#c00;margin:0 0 12px 0;">${escapeHtml(error)}</p>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>WHOOP MCP — Authorize Connection</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f7f7f8; margin: 0; display: flex; align-items: center;
      justify-content: center; min-height: 100vh; padding: 20px; }
    .card { background: #fff; border-radius: 12px; padding: 32px; max-width: 400px;
      width: 100%; box-shadow: 0 1px 3px rgba(0,0,0,.06), 0 8px 24px rgba(0,0,0,.04); }
    h1 { font-size: 18px; margin: 0 0 8px 0; }
    p { color: #555; font-size: 14px; line-height: 1.5; margin: 0 0 16px 0; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 6px; }
    input[type=password] { width: 100%; padding: 10px 12px; border: 1px solid #ddd;
      border-radius: 6px; font-size: 14px; box-sizing: border-box; }
    button { margin-top: 16px; width: 100%; padding: 10px; border: 0;
      border-radius: 6px; background: #111; color: #fff; font-size: 14px;
      font-weight: 500; cursor: pointer; }
    button:hover { background: #333; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize WHOOP MCP connection</h1>
    <p>Enter the connector password to grant this client read-only access to your WHOOP data. Only approve a connection you initiated.</p>
    ${describeCallback(callback)}
    ${errorBlock}
    <form method="POST" action="/authorize" autocomplete="off">
      ${hidden}
      <label for="connector_password">Connector password</label>
      <input id="connector_password" name="connector_password" type="password"
             required autofocus>
      <button type="submit">Authorize</button>
    </form>
  </div>
</body>
</html>`;
}

/** Apply anti-clickjacking + tight CSP headers to the password-prompt response. */
function applyAuthorizePageHeaders(res: Response, redirectOrigins: string[]): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${redirectOrigins.join(" ")}; frame-ancestors 'none'; base-uri 'none'`
  );
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

export interface CreateOAuthAppOptions {
  /** Plain-text connector password (validated; must be ≥12 chars) */
  connectorPassword: string;
  /** Public origin (must be https://) — used as OAuth issuer */
  publicUrl: string;
  /** Allowed redirect URIs (exact match) */
  allowedRedirectUris: string[];
  /** JWT signing secret (32 bytes from HKDF or MCP_JWT_SECRET) */
  jwtSecret: Uint8Array;
  /** Default scopes granted to the connector */
  scopes: string[];
  /** Static client config */
  client: ConnectorClientConfig;
  /**
   * Configures Express's `trust proxy` setting so `express-rate-limit` and
   * `req.ip` reflect the real client IP behind a reverse proxy. Pass a number
   * of trusted hops (recommended) or a CIDR/IP string. Defaults to `false`
   * (no proxy trust) for safe local-dev behaviour.
   */
  trustProxy?: boolean | number | string | string[];
  /** Pre-built provider (for tests) — overrides internal construction */
  provider?: OAuthConnectorProvider;
  /** Opt out of trusted dynamic registration. */
  dynamicClients?: boolean;
  /** Extra exact HTTPS redirects for hosted agents; does not change legacy client. */
  dynamicRedirectUris?: string[];
  deviceAuth?: boolean;
  /** Who is connected. By default it is forgotten with the process. */
  connections?: ConnectionStore;
  /** The server's own token, which lets the owner list and end connections. */
  ownerToken?: string;
  logger?: Pick<Logger, "warn">;
}

export interface CreateOAuthAppResult {
  app: express.Express;
  provider: OAuthConnectorProvider;
  /** Stops periodic timers (auth code cleanup) */
  close: () => void;
}

/**
 * Build an Express app exposing the OAuth 2.1 connector endpoints:
 *   GET  /authorize       — password prompt page
 *   POST /authorize       — password verification → SDK authorize handler
 *   POST /token           — SDK token handler (PKCE-verified)
 *   POST /revoke          — SDK revocation: an agent ends its own connection
 *   POST /register        — SDK dynamic client registration
 *   /connections          — the owner lists and ends connections
 *   GET  /.well-known/oauth-authorization-server  — metadata
 *
 * Caller is responsible for mounting on an HTTP server and adding /mcp routes.
 *
 * @throws Error if connectorPassword is too short or publicUrl isn't https://
 */
export function createOAuthApp(options: CreateOAuthAppOptions): CreateOAuthAppResult {
  // Startup validation — fail fast on misconfiguration
  validateConnectorPassword(options.connectorPassword);
  const publicUrl = validatePublicUrl(options.publicUrl);
  const redirectOrigins = [
    ...new Set(options.allowedRedirectUris.map((uri) => new URL(uri).origin)),
  ];

  const connections = options.connections ?? createConnectionStore();
  const provider =
    options.provider ??
    new OAuthConnectorProvider({
      connections,
      logger: options.logger,
      client: options.client,
      allowedRedirectUris: options.allowedRedirectUris,
      jwtSecret: options.jwtSecret,
      scopes: options.scopes,
      resourceUrl: new URL("/mcp", publicUrl),
      ...(options.deviceAuth !== undefined && { deviceAuth: options.deviceAuth }),
      ...(options.dynamicRedirectUris !== undefined && {
        dynamicRedirectUris: options.dynamicRedirectUris,
      }),
      ...(options.dynamicClients !== undefined && { dynamicClients: options.dynamicClients }),
    });

  const app = express();
  app.disable("x-powered-by");
  if (options.trustProxy !== undefined) {
    app.set("trust proxy", options.trustProxy);
  }

  // Body parser for the password form (also used downstream by SDK)
  const formParser = express.urlencoded({ extended: false });

  // Per-endpoint rate limits (override the SDK's built-in rate limiting)
  const authorizeLimiter = rateLimit({
    windowMs: 60_000,
    limit: 3,
    standardHeaders: true,
    legacyHeaders: false,
  });
  const tokenLimiter = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
  });

  // GET /authorize — render password prompt with OAuth params as hidden fields
  // Allow the registered callback origin, including the native request-time port,
  // in the form redirect CSP. Never trust an unregistered redirect.
  function validatedCallback(params: Record<string, unknown>): URL | undefined {
    const { client_id, redirect_uri } = params;
    if (
      typeof client_id !== "string" ||
      typeof redirect_uri !== "string" ||
      !provider.allowsRedirect(client_id, redirect_uri)
    )
      return undefined;
    return new URL(redirect_uri);
  }

  function originsFor(callback: URL | undefined): string[] {
    return callback ? [...new Set([...redirectOrigins, callback.origin])] : redirectOrigins;
  }

  app.get("/authorize", authorizeLimiter, (req: Request, res: Response) => {
    const params: Record<string, string> = {};
    for (const k of AUTHORIZE_PARAMS) {
      const v = req.query[k];
      if (typeof v === "string") params[k] = v;
    }
    const callback = validatedCallback(params);
    applyAuthorizePageHeaders(res, originsFor(callback));
    res.status(200).send(renderPasswordPage(params, callback));
  });

  // POST /authorize — verify password, then forward to SDK authorize handler
  app.post(
    "/authorize",
    authorizeLimiter,
    formParser,
    (req: Request, res: Response, next: NextFunction) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const provided = typeof body.connector_password === "string" ? body.connector_password : "";

      if (!comparePassword(provided, options.connectorPassword)) {
        const params: Record<string, string> = {};
        for (const k of AUTHORIZE_PARAMS) {
          const v = body[k];
          if (typeof v === "string") params[k] = v;
        }
        const callback = validatedCallback(params);
        applyAuthorizePageHeaders(res, originsFor(callback));
        res
          .status(401)
          .send(renderPasswordPage(params, callback, "Incorrect password. Try again."));
        return;
      }

      // Strip the password before forwarding so it never reaches downstream logs
      delete body.connector_password;
      next();
    }
  );

  if (provider.deviceEnabled) {
    mountDeviceAuthorization(app, {
      publicUrl,
      verifyPassword: (password) => comparePassword(password, options.connectorPassword),
      issueTokens: () => provider.issueDeviceTokens(),
    });
    app.get("/.well-known/oauth-authorization-server", (_req, res) => {
      const metadata = createOAuthMetadata({
        provider,
        issuerUrl: publicUrl,
        scopesSupported: options.scopes,
      });
      res.setHeader("Cache-Control", "no-store");
      res.json({
        ...metadata,
        device_authorization_endpoint: new URL("/device_authorization", publicUrl).href,
        grant_types_supported: [...(metadata.grant_types_supported ?? []), DEVICE_GRANT_TYPE],
      });
    });
  }

  if (options.ownerToken) mountConnectionsForOwner(app, connections, options.ownerToken);

  // Apply a separate token rate limit before the SDK router handles /token
  app.post("/token", tokenLimiter);

  // RFC 9728 puts the protected-resource document at the path-suffixed URL
  // derived from the resource — /.well-known/oauth-protected-resource/mcp.
  // The SDK's handler matches its mount path exactly, so the root path needs
  // its own mount for clients that only probe there.
  const resourceServerUrl = new URL("/mcp", publicUrl);
  app.use(
    "/.well-known/oauth-protected-resource",
    metadataHandler({
      resource: resourceServerUrl.href,
      authorization_servers: [publicUrl.href],
      scopes_supported: options.scopes,
      resource_name: "WHOOP MCP",
    })
  );

  // SDK auth router: handles /authorize (POST forwarded), /token, /register,
  // metadata endpoints. Disable its own rate limiting since we set our own.
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: publicUrl,
      resourceServerUrl,
      scopesSupported: options.scopes,
      authorizationOptions: { rateLimit: false },
      tokenOptions: { rateLimit: false },
    })
  );

  return {
    app,
    provider,
    close: () => provider.stop(),
  };
}
