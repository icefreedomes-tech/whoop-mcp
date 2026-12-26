/**
 * Pure functions for generating MCP client configuration.
 *
 * No I/O — all functions take inputs and return objects/strings. The wizard
 * (src/cli/setup.ts) handles file reads, writes, and prompting.
 */

import { homedir, platform } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ClientTarget = "claude-desktop" | "claude-code" | "codex" | "copilot";

/** Settings of the server; more than these two are passed on as they are. */
export type ServerEnv = Readonly<
  Record<string, string> & { WHOOP_CLIENT_ID: string; WHOOP_CLIENT_SECRET: string }
>;

/** What a client runs to start the server. */
export interface LaunchCommand {
  readonly command: string;
  readonly args: readonly string[];
}

export interface ClaudeDesktopServerEntry extends LaunchCommand {
  readonly env: Readonly<Record<string, string>>;
}

export interface ClaudeDesktopConfig {
  mcpServers?: Record<string, ClaudeDesktopServerEntry>;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Config paths
// ---------------------------------------------------------------------------

/**
 * OS-specific path to Claude Desktop's `claude_desktop_config.json`.
 *
 * - macOS:   ~/Library/Application Support/Claude/claude_desktop_config.json
 * - Windows: %APPDATA%/Claude/claude_desktop_config.json
 * - Linux:   ~/.config/Claude/claude_desktop_config.json
 */
export function claudeDesktopConfigPath(): string {
  const home = homedir();
  switch (platform()) {
    case "darwin":
      return join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
    case "win32": {
      const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
      return join(appData, "Claude", "claude_desktop_config.json");
    }
    default:
      return join(home, ".config", "Claude", "claude_desktop_config.json");
  }
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const SERVER_NAME = "whoop";

/**
 * Starts the built server of this folder. It is not on npm: the package
 * `whoop-ai-mcp` there belongs to the original project.
 * Slashes, because Node.js takes them on Windows too and no shell alters them.
 */
export function launchCommand(): LaunchCommand {
  const entry = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
  return { command: "node", args: [entry.split(sep).join("/")] };
}

/** Build the server entry for Claude Desktop's `mcpServers` map. */
export function generateClaudeDesktopEntry(env: ServerEnv): ClaudeDesktopServerEntry {
  return { ...launchCommand(), env: { ...env } };
}

/**
 * Merge a new whoop server entry into an existing Claude Desktop config,
 * preserving any other configured MCP servers and top-level keys.
 */
export function mergeClaudeDesktopConfig(
  existing: ClaudeDesktopConfig | null,
  entry: ClaudeDesktopServerEntry,
  serverName: string = SERVER_NAME
): ClaudeDesktopConfig {
  const base: ClaudeDesktopConfig = existing ? { ...existing } : {};
  base.mcpServers = {
    ...(base.mcpServers ?? {}),
    [serverName]: entry,
  };
  return base;
}

/** The `claude mcp add` command for Claude Code. */
export function generateClaudeCodeCommand(env: ServerEnv): string {
  return mcpAddCommand("claude", env);
}

/** The `codex mcp add` command; it registers the server in `~/.codex/config.toml`. */
export function generateCodexCommand(env: ServerEnv): string {
  return mcpAddCommand("codex", env);
}

/** Options belong before `--`: what follows it goes to the server untouched. */
function mcpAddCommand(client: "claude" | "codex", env: ServerEnv): string {
  const settings = Object.entries(env).map(([name, value]) => `--env ${name}=${shellQuote(value)}`);
  const { command, args } = launchCommand();
  // Quoted, because PowerShell keeps a bare -- from the .ps1 that npm installs
  const start = [shellQuote("--"), command, ...args.map(shellQuote)];
  return [client, "mcp", "add", SERVER_NAME, ...settings, ...start].join(" ");
}

/** The `code --add-mcp` command for GitHub Copilot in VS Code; it takes a definition in JSON. */
export function generateCopilotCommand(env: ServerEnv): string {
  const definition = JSON.stringify({ name: SERVER_NAME, ...launchCommand(), env });
  if (platform() !== "win32") return `code --add-mcp ${shellQuote(definition)}`;
  // Windows PowerShell drops double quotes that are not escaped and may split at a space
  const escaped = definition.replaceAll(" ", "\\u0020").replace(/(\\*)"/g, '$1$1\\"');
  return `code --add-mcp ${shellQuote(escaped)}`;
}

/** Quote a value for the shell of this system: PowerShell on Windows, else a POSIX shell. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", platform() === "win32" ? "''" : "'\\''")}'`;
}
