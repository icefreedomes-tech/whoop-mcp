/**
 * How the environment variables of the server are read. The server refuses a
 * wrong value at its start, and `doctor` asks the same functions, so that it
 * never calls settings ready with which the server would not start.
 */

import type { LogLevel } from "./logging/logger.js";
import type { CreateOAuthAppOptions } from "./transport/oauth-connector.js";
import { privacyModeSchema, type PrivacyMode } from "./privacy.js";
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
        `See: https://github.com/icefreedomes-tech/whoop-mcp#quick-start`
    );
  }
  return value;
}

export function parsePrivacyMode(env: Env): PrivacyMode {
  const mode = privacyModeSchema.safeParse(env.WHOOP_MCP_PRIVACY_MODE ?? "standard");
  if (mode.success) return mode.data;
  throw new Error(
    `Invalid WHOOP_MCP_PRIVACY_MODE: "${env.WHOOP_MCP_PRIVACY_MODE}". ` +
      `Must be one of: ${privacyModeSchema.options.join(", ")}.`
  );
}

/** Another word is refused: taken for either, it would open a door or shut one unnoticed. */
function parseSwitch(name: string, value: string | undefined, byDefault: boolean): boolean {
  const raw = (value ?? "").trim().toLowerCase();
  if (raw === "") return byDefault;
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  throw new Error(`Invalid ${name}: "${value}". Must be 1 or 0.`);
}

export function parseResourcesDisabled(env: Env): boolean {
  return parseSwitch("WHOOP_MCP_DISABLE_RESOURCES", env.WHOOP_MCP_DISABLE_RESOURCES, false);
}

/** Whether a reverse proxy in front of the server tells who is calling. */
export function parseTrustProxy(env: Env): boolean {
  return parseSwitch("MCP_TRUST_PROXY", env.MCP_TRUST_PROXY, false);
}

/** As many characters as a key for HS256 has bytes at the least (RFC 7518, 3.2). */
const LONG_SECRET = 32;

/**
 * The secrets that are set and could be guessed for being short. The server starts with
 * them all the same, so that nobody is locked out by a new version.
 */
export function shortSecrets(env: Env): string[] {
  return ["MCP_AUTH_TOKEN", "MCP_JWT_SECRET"].filter((name) => {
    const secret = env[name];
    return !!secret && secret.length < LONG_SECRET;
  });
}

/** What to say of such a secret. */
export function shortSecretWarning(name: string): string {
  return `${name} has fewer than ${LONG_SECRET} characters. Use a long random one.`;
}

/** Two minutes for a person to authorize, unless `CALLBACK_TIMEOUT_MS` says otherwise. */
const DEFAULT_CALLBACK_TIMEOUT_MS = 120_000;
/** A timer of Node.js that is set for longer goes off at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export function parseCallbackTimeout(env: Env): number {
  const raw = env.CALLBACK_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_CALLBACK_TIMEOUT_MS;
  const milliseconds = /^\d+$/.test(raw) ? Number(raw) : 0;
  if (milliseconds > 0 && milliseconds <= MAX_TIMEOUT_MS) return milliseconds;
  throw new Error(
    `Invalid CALLBACK_TIMEOUT_MS: "${raw}". Must be a whole number of milliseconds, such as 900000.`
  );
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
    dynamicClients: parseSwitch("MCP_DYNAMIC_CLIENTS", env.MCP_DYNAMIC_CLIENTS, true),
    deviceAuth: parseSwitch("MCP_DEVICE_AUTH", env.MCP_DEVICE_AUTH, true),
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
