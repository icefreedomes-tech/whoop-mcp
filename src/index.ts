#!/usr/bin/env node

/**
 * WHOOP MCP Server entry point.
 *
 * Reads OAuth credentials and transport configuration from environment
 * variables, authenticates with WHOOP, creates the API client (with
 * automatic token refresh), builds the MCP server, and connects it to
 * the configured transport(s).
 *
 * Supported transports (via `MCP_TRANSPORT`):
 *   stdio  — local Claude Desktop / Claude Code (default)
 *   http   — remote HTTP transport (claude.ai, Cursor, custom integrations)
 *   both   — stdio AND HTTP simultaneously
 *
 * All logging goes to stderr — stdout is reserved for the MCP stdio channel.
 */

import {
  getRequiredEnv,
  parseAllowedOrigins,
  parseLogFormat,
  parseLogLevel,
  parsePort,
  parseTransport,
} from "./config.js";
import { authenticate, refreshAccessToken, toOAuthTokens } from "./auth/oauth.js";
import type { OAuthConfig } from "./auth/oauth.js";
import { DATA_DIRECTORY } from "./auth/private-file.js";
import { createTokenKeeper, type TokenKeeper } from "./auth/token-keeper.js";
import { loadTokens, saveTokens } from "./auth/token-store.js";
import { isWhoopOutage } from "./api/errors.js";
import { createWhoopClient, type WhoopClient } from "./api/client.js";
import { MemoryCache } from "./cache/memory-cache.js";
import { createWhoopServer } from "./server.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { connectStdioTransport } from "./transport/stdio.js";
import type { BearerVerdict } from "./transport/bearer-auth.js";
import { openConnectionFile, type ConnectionStore } from "./transport/connections.js";
import { createHttpServer } from "./transport/http.js";
import { createLogger, type Logger } from "./logging/logger.js";
import { redactError, redactText } from "./logging/redact.js";
import type { RequestListener } from "node:http";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { privacyModeSchema } from "./privacy.js";

// ---------------------------------------------------------------------------
// WHOOP access
// ---------------------------------------------------------------------------

/**
 * The access token to start with. While WHOOP is down that is the last known
 * one, even if it has expired: the server then answers its clients with the
 * reason, and the first call after the outage refreshes the token.
 */
async function firstAccessToken(
  config: OAuthConfig,
  keeper: TokenKeeper,
  logger: Logger
): Promise<string> {
  try {
    const accessToken = await authenticate(config, { keeper, logger });
    logger.info("whoop authentication complete");
    return accessToken;
  } catch (error: unknown) {
    const last = isWhoopOutage(error) ? await keeper.load() : null;
    if (!last) throw error;
    logger.warn("whoop is not available, starting with the last known token", {
      error: error instanceof Error ? error.message : String(error),
    });
    return last.access_token;
  }
}

/** Exchanges the stored refresh token for new tokens and answers with the access token. */
function createTokenRefresh(
  config: OAuthConfig,
  keeper: TokenKeeper,
  cache: MemoryCache
): () => Promise<string> {
  return async () => {
    const tokens = await keeper.load();
    if (!tokens) {
      throw new Error(
        "Token refresh failed: no stored tokens found. Re-authentication may be required."
      );
    }

    const refreshed = await refreshAccessToken(tokens.refresh_token, config);
    const newTokens = toOAuthTokens(refreshed);
    await keeper.keep(newTokens);

    cache.clear();
    return newTokens.access_token;
  };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/** The OAuth 2.1 connector, served on the port of the HTTP transport. */
interface Connector {
  publicUrl: string;
  handler: RequestListener;
  validateBearerToken: (token: string) => Promise<BearerVerdict>;
  resourceMetadataUrl: string;
  connections: ConnectionStore;
  close: () => void;
}

/**
 * Opens the connector if all its required variables are set. Letting any of
 * them be missing simply disables it (keeps stdio/http parity for local dev).
 */
async function openConnector(
  ownerToken: string,
  trustProxy: boolean,
  logger: Logger
): Promise<Connector | undefined> {
  const { env } = process;
  const connectorPassword = env.MCP_CONNECTOR_PASSWORD;
  const publicUrl = env.PUBLIC_URL;
  const allowedRedirectUris = env.ALLOWED_REDIRECT_URIS;
  if (!connectorPassword || !publicUrl || !allowedRedirectUris) return undefined;

  const { createOAuthApp } = await import("./transport/oauth-connector.js");
  const { deriveJwtSecret, parseAllowedRedirectUris } =
    await import("./transport/oauth-helpers.js");
  const { createBearerValidator } = await import("./transport/bearer-auth.js");
  const jwtSecret = env.MCP_JWT_SECRET
    ? Buffer.from(env.MCP_JWT_SECRET, "utf-8")
    : await deriveJwtSecret(ownerToken);
  const redirectUris = parseAllowedRedirectUris(allowedRedirectUris);
  const connections = await openConnectionFile(join(DATA_DIRECTORY, "connections.json"), logger);
  const { app, provider, close } = createOAuthApp({
    connections,
    ownerToken,
    logger,
    connectorPassword,
    publicUrl,
    allowedRedirectUris: redirectUris,
    jwtSecret,
    scopes: ["mcp"],
    client: {
      clientId: env.MCP_OAUTH_CLIENT_ID ?? "whoop-mcp-connector",
      clientName: "WHOOP MCP Connector",
      redirectUris,
    },
    dynamicClients: env.MCP_DYNAMIC_CLIENTS !== "false",
    deviceAuth: env.MCP_DEVICE_AUTH !== "false",
    dynamicRedirectUris: parseAllowedRedirectUris(env.MCP_DYNAMIC_REDIRECT_URIS),
    trustProxy: trustProxy ? 1 : false,
  });
  logger.info("oauth connector mounted", { publicUrl });
  return {
    publicUrl,
    handler: app as unknown as RequestListener,
    validateBearerToken: createBearerValidator(ownerToken, provider, new URL("/mcp", publicUrl)),
    resourceMetadataUrl: new URL("/.well-known/oauth-protected-resource/mcp", publicUrl).href,
    connections,
    close,
  };
}

/** Starts the HTTP transport, with the connector if it is set up. Returns how to end both. */
async function startHttp(
  createMcpServer: () => McpServer,
  client: WhoopClient,
  logger: Logger
): Promise<() => Promise<void>> {
  const authToken = getRequiredEnv(process.env, "MCP_AUTH_TOKEN");
  const port = parsePort(process.env);
  const host = process.env.MCP_HOST ?? "0.0.0.0";
  const allowedOrigins = parseAllowedOrigins(process.env);
  const trustProxy = process.env.MCP_TRUST_PROXY === "1";
  const connector = await openConnector(authToken, trustProxy, logger);

  const http = await createHttpServer({
    createMcpServer,
    authToken,
    port,
    host,
    allowedOrigins,
    publicUrl: connector?.publicUrl,
    trustProxy,
    // Lightweight upstream WHOOP health probe used by GET /health (authed).
    healthCheck: () =>
      client.get("/v2/user/profile/basic").then(
        () => true,
        () => false
      ),
    oauthHandler: connector?.handler,
    validateBearerToken: connector?.validateBearerToken,
    resourceMetadataUrl: connector?.resourceMetadataUrl,
    logger,
  });
  connector?.connections.onClosed((id) => void http.closeConnection(id));
  logger.info("http transport listening", {
    port,
    host,
    allowedOriginsCount: allowedOrigins.length,
    oauthMounted: connector !== undefined,
  });

  return async () => {
    try {
      connector?.close();
    } catch {
      /* ignore */
    }
    try {
      await http.close();
    } catch (err) {
      logger.error("error closing http server", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
}

/** Graceful shutdown: close the HTTP server on SIGTERM/SIGINT and lose no tokens. */
function stopOnSignal(closeHttp: () => Promise<void>, keeper: TokenKeeper, logger: Logger): void {
  const shutdown = async (): Promise<void> => {
    logger.info("shutting down");
    // First of all, since the platform may not wait for the rest
    await keeper.flush();
    await closeHttp();
    // Requests that were still running may have refreshed the tokens
    await keeper.flush();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function main(): Promise<void> {
  // 1. Settings that need nothing else; a wrong one ends the start here
  const privacyMode = privacyModeSchema.parse(process.env.WHOOP_MCP_PRIVACY_MODE ?? "standard");
  const transportMode = parseTransport(process.env);
  const logger = createLogger({
    level: parseLogLevel(process.env),
    format: parseLogFormat(process.env),
  });
  const oauthConfig: OAuthConfig = {
    clientId: getRequiredEnv(process.env, "WHOOP_CLIENT_ID"),
    clientSecret: getRequiredEnv(process.env, "WHOOP_CLIENT_SECRET"),
    redirectUri: process.env.WHOOP_REDIRECT_URI,
  };

  // 2. Authenticate with WHOOP — uses cached tokens, refreshes, or runs full flow
  logger.info("Authenticating with WHOOP...");
  const keeper = createTokenKeeper({
    load: () => loadTokens(),
    save: (tokens) => saveTokens(tokens),
    logger,
  });
  const accessToken = await firstAccessToken(oauthConfig, keeper, logger);

  // 3. Create the WHOOP API client with automatic token refresh.
  // A single process-wide cache is shared by the client (opt-in per request)
  // and the MCP resources; it is cleared whenever tokens are refreshed.
  const cache = new MemoryCache();
  const onTokenRefresh = createTokenRefresh(oauthConfig, keeper, cache);
  const client = createWhoopClient({ accessToken, onTokenRefresh, logger, cache });

  // 4. The MCP server with all WHOOP tools and resources.
  // An McpServer binds to exactly one transport, so HTTP builds one per
  // session rather than sharing a single instance across every client.
  const disableResources = process.env.WHOOP_MCP_DISABLE_RESOURCES === "1";
  const newMcpServer = (): McpServer =>
    createWhoopServer(client, { disableResources, privacyMode, logger }).server;

  // 5. Connect the transports MCP_TRANSPORT asks for
  if (transportMode !== "http") await connectStdioTransport(newMcpServer());
  if (transportMode !== "stdio") {
    stopOnSignal(await startHttp(newMcpServer, client, logger), keeper, logger);
  }
  logger.info("whoop mcp server started", { transport: transportMode });
}

// ---------------------------------------------------------------------------
// Auto-execute when run directly (not when imported in tests)
// ---------------------------------------------------------------------------

/**
 * Determine if this file is the Node.js entry point.
 *
 * Uses `realpathSync` to resolve symlinks — critical for `npx`, `npm link`,
 * and Claude Desktop's `{ "command": "npx" }` config, which all invoke the
 * binary through a symlink.
 */
function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const subcommand = process.argv[2];

  if (subcommand === "doctor") {
    void import("./cli/doctor.js")
      .then(async ({ runDoctor }) => {
        process.exitCode = await runDoctor(process.argv.slice(3));
      })
      .catch(() => {
        console.error("Local diagnostics failed.");
        process.exitCode = 1;
      });
  } else if (subcommand === "setup") {
    // Lazy-load so the setup CLI's deps aren't pulled into the hot stdio path.
    void (async (): Promise<void> => {
      try {
        const { runSetup, parseSetupArgs } = await import("./cli/setup.js");
        const opts = parseSetupArgs(process.argv.slice(3));
        await runSetup(opts);
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(redactText(`Setup failed: ${reason}`));
        process.exit(1);
      }
    })();
  } else {
    main().catch((error: unknown) => {
      console.error("Fatal error:", redactError(error));
      process.exit(1);
    });
  }
}
