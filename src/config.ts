/**
 * How the environment variables of the server are read. The server refuses a
 * wrong value at its start, and `doctor` asks the same functions, so that it
 * never calls settings ready with which the server would not start.
 */

import type { LogLevel } from "./logging/logger.js";
import type { CreateOAuthAppOptions } from "./transport/oauth-connector.js";
import { parseAllowedRedirectUris } from "./transport/oauth-helpers.js";

type Env = NodeJS.ProcessEnv;

export type TransportMode = "stdio" | "http" | "both";

/** The versions in `engines` of package.json. */
export function isSupportedNode(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return (major === 22 && minor >= 12) || major === 24 || major >= 26;
}

export function getRequiredEnv(env: Env, name: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(
      `Missing required environment variable: ${name}.\n` +
        `Set it in your Claude Desktop config or shell environment.\n` +
        `See: https://github.com/shashankswe2020-ux/whoop-mcp#configuration`
    );
  }
  return value;
}

export function parseTransport(env: Env): TransportMode {
  const raw = (env.MCP_TRANSPORT ?? "stdio").toLowerCase().trim();
  if (raw === "stdio" || raw === "http" || raw === "both") {
    return raw;
  }
  throw new Error(
    `Invalid MCP_TRANSPORT: "${env.MCP_TRANSPORT}". ` + `Must be one of: stdio, http, both.`
  );
}

export function parsePort(env: Env): number {
  // An explicitly configured MCP_PORT wins: a platform's injected PORT is a
  // default, and silently overriding the operator's choice leaves the server
  // listening where nothing routes to it.
  const raw = env.MCP_PORT ?? env.PORT ?? "3000";
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`Invalid MCP_PORT: "${raw}". Must be an integer 0-65535.`);
  }
  return n;
}

export function parseLogLevel(env: Env): LogLevel {
  const raw = (env.LOG_LEVEL ?? "info").toLowerCase().trim();
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") {
    return raw;
  }
  throw new Error(
    `Invalid LOG_LEVEL: "${env.LOG_LEVEL}". ` + `Must be one of: debug, info, warn, error.`
  );
}

export function parseLogFormat(env: Env): "json" | "pretty" {
  const raw = (env.LOG_FORMAT ?? "json").toLowerCase().trim();
  if (raw === "json" || raw === "pretty") return raw;
  throw new Error(`Invalid LOG_FORMAT: "${env.LOG_FORMAT}". Must be one of: json, pretty.`);
}

/** What the environment says of the OAuth connector. */
export type ConnectorSettings = Pick<
  CreateOAuthAppOptions,
  | "connectorPassword"
  | "publicUrl"
  | "allowedRedirectUris"
  | "scopes"
  | "client"
  | "dynamicClients"
  | "deviceAuth"
  | "dynamicRedirectUris"
>;

/**
 * Undefined while a required variable is missing, which simply leaves the
 * connector out (keeps stdio/http parity for local dev). Whether the values
 * are good is for `createOAuthApp` to say.
 */
export function parseConnector(env: Env): ConnectorSettings | undefined {
  const connectorPassword = env.MCP_CONNECTOR_PASSWORD;
  const publicUrl = env.PUBLIC_URL;
  if (!connectorPassword || !publicUrl || !env.ALLOWED_REDIRECT_URIS) return undefined;
  const redirectUris = parseAllowedRedirectUris(env.ALLOWED_REDIRECT_URIS);
  return {
    connectorPassword,
    publicUrl,
    allowedRedirectUris: redirectUris,
    scopes: ["mcp"],
    client: {
      clientId: env.MCP_OAUTH_CLIENT_ID ?? "whoop-mcp-connector",
      clientName: "WHOOP MCP Connector",
      redirectUris,
    },
    dynamicClients: env.MCP_DYNAMIC_CLIENTS !== "false",
    deviceAuth: env.MCP_DEVICE_AUTH !== "false",
    dynamicRedirectUris: parseAllowedRedirectUris(env.MCP_DYNAMIC_REDIRECT_URIS),
  };
}

export function parseAllowedOrigins(env: Env): string[] {
  const raw = env.MCP_ALLOWED_ORIGINS;
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
