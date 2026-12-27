import { lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { checkSignInSettings } from "../auth/callback-server.js";
import { tokenFilePath } from "../auth/token-store.js";
import {
  isSupportedNode,
  parseConnector,
  parseLogFormat,
  parseLogLevel,
  parsePort,
  parsePrivacyMode,
  parseResourcesDisabled,
  parseTransport,
  parseTrustProxy,
  shortSecrets,
  shortSecretWarning,
} from "../config.js";

import type { PrivacyMode } from "../privacy.js";

export interface DoctorDependencies {
  env: NodeJS.ProcessEnv;
  nodeVersion: string;
  platform: NodeJS.Platform;
  inspectToken: () => Promise<{
    exists: boolean;
    regular: boolean;
    mode: number;
    directoryMode: number;
  }>;
  write: (text: string) => void;
}

async function inspectToken(): ReturnType<DoctorDependencies["inspectToken"]> {
  const path = tokenFilePath();
  const [folder, file] = await Promise.all([lstat(dirname(path)), lstat(path)]);
  return {
    exists: true,
    regular:
      folder.isDirectory() && !folder.isSymbolicLink() && file.isFile() && !file.isSymbolicLink(),
    mode: file.mode & 0o777,
    directoryMode: folder.mode & 0o777,
  };
}

/** A setting as the server reads it; undefined where the server would refuse to start. */
function accepted<T>(setting: () => T): T | undefined {
  try {
    return setting();
  } catch {
    return undefined;
  }
}

/**
 * Builds the connector as the server does at its start, and drops it: what it
 * refuses here, it refuses there. Nothing listens and nothing is sent.
 */
async function connectorState(env: NodeJS.ProcessEnv): Promise<"on" | "off" | "invalid"> {
  const { createOAuthApp } = await import("../transport/oauth-connector.js");
  try {
    const settings = parseConnector(env);
    if (!settings) return "off";
    createOAuthApp({ ...settings, jwtSecret: new Uint8Array(32) }).close();
    return "on";
  } catch {
    return "invalid";
  }
}

/** Whether a client is offered the latest records as resources; aggregate mode has none. */
function resourcesState(env: NodeJS.ProcessEnv, mode?: PrivacyMode): "on" | "off" | "invalid" {
  const disabled = accepted(() => parseResourcesDisabled(env));
  if (disabled === undefined) return "invalid";
  return disabled || mode === "aggregate" ? "off" : "on";
}

export async function runDoctor(
  args: string[],
  dependencies: DoctorDependencies = {
    env: process.env,
    nodeVersion: process.versions.node,
    platform: process.platform,
    inspectToken,
    write: (text) => {
      process.stdout.write(`${text}\n`);
    },
  }
): Promise<number> {
  if (args.length > 1 || args.some((arg) => arg !== "--json")) {
    dependencies.write("Usage: whoop-ai-mcp doctor [--json]");
    return 2;
  }
  const { env } = dependencies;
  const transport = accepted(() => parseTransport(env));
  const connector = transport && transport !== "stdio" ? await connectorState(env) : "off";
  const privacyMode = accepted(() => parsePrivacyMode(env));
  const resources = resourcesState(env, privacyMode);
  const checks = {
    runtime: isSupportedNode(dependencies.nodeVersion),
    credentials_configured: Boolean(env.WHOOP_CLIENT_ID?.trim() && env.WHOOP_CLIENT_SECRET?.trim()),
    transport_configuration:
      transport === "stdio" ||
      (transport !== undefined &&
        Boolean(env.MCP_AUTH_TOKEN?.trim()) &&
        accepted(() => parsePort(env)) !== undefined &&
        accepted(() => parseTrustProxy(env)) !== undefined),
    connector_configuration: connector !== "invalid",
    logging_configuration:
      accepted(() => parseLogLevel(env)) !== undefined &&
      accepted(() => parseLogFormat(env)) !== undefined,
    privacy_configuration: privacyMode !== undefined && resources !== "invalid",
    sign_in_configuration: accepted(() => (checkSignInSettings(env), true)) ?? false,
    private_token_file: false,
  };
  try {
    const token = await dependencies.inspectToken();
    checks.private_token_file =
      dependencies.platform !== "win32" &&
      token.exists &&
      token.regular &&
      token.mode === 0o600 &&
      token.directoryMode === 0o700;
  } catch {
    checks.private_token_file = false;
  }
  const ready = Object.values(checks).every(Boolean);
  const report = {
    ready,
    checks,
    transport: transport ?? "invalid",
    connector,
    short_secrets: transport === "stdio" ? [] : shortSecrets(env),
    privacy_mode: privacyMode ?? "invalid",
    resources,
    scope_status: "unknown",
    token_validity: "unknown",
    next_step:
      "Use setup --verify for explicit live authorization verification. No network requests were made.",
  };
  dependencies.write(
    args.includes("--json")
      ? JSON.stringify(report, null, 2)
      : [
          ready ? "Local checks passed." : "Local configuration needs attention.",
          ...Object.entries(checks).map(
            ([name, passed]) => `${name}: ${passed ? "pass" : "needs attention"}`
          ),
          `privacy mode: ${report.privacy_mode}, resources: ${resources}`,
          `connector: ${connector}`,
          ...report.short_secrets.map(shortSecretWarning),
          report.next_step,
        ].join("\n")
  );
  return ready ? 0 : 1;
}
