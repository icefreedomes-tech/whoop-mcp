/**
 * Interactive `setup` wizard. Every configuration starts the server of this folder.
 *
 * Walks a user through:
 *   1. WHOOP OAuth credential entry (prompted, secrets masked)
 *   2. (optional) `--verify` signs in to WHOOP, or uses the saved sign-in,
 *      and fetches the profile. It says whether WHOOP saw the credentials
 *   3. Generates client configuration:
 *        - claude-desktop: merges a `whoop` entry into the existing config
 *          file (creates `.bak` first; restores on failure)
 *        - claude-code:    prints the `claude mcp add ...` command to run
 *        - codex:          prints the `codex mcp add ...` command to run
 *        - copilot:        prints the `code --add-mcp ...` command to run
 *
 * No new runtime dependencies — uses only Node's built-in modules.
 * All output goes to stdout; errors throw and surface via the dispatcher.
 */

import { readFile } from "node:fs/promises";
import { resolve, win32 } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { parseEnv } from "node:util";

import { checkSignInSettings } from "../auth/callback-server.js";
import { authenticate } from "../auth/oauth.js";
import type { OAuthConfig } from "../auth/oauth.js";
import { loadTokens, lockTokens, saveTokens } from "../auth/token-store.js";
import { writePrivateFile } from "../auth/private-file.js";
import { createTokenRefresh } from "../auth/token-refresh.js";
import { createWhoopClient } from "../api/client.js";
import { parsePrivacyMode, parseResourcesDisabled } from "../config.js";
import { getProfile } from "../tools/get-profile.js";

import {
  claudeDesktopConfigPath,
  generateClaudeCodeCommand,
  generateClaudeDesktopEntry,
  generateCodexCommand,
  generateCopilotCommand,
  launchCommand,
  mergeClaudeDesktopConfig,
  type ClaudeDesktopConfig,
  type ClaudeDesktopServerEntry,
  type ClientTarget,
  type ServerEnv,
} from "./config-generators.js";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface SetupOptions {
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly client?: ClientTarget;
  readonly verify?: boolean;
  /** Optional override for the Claude Desktop config path (used by tests). */
  readonly configPath?: string;
}

// ---------------------------------------------------------------------------
// Argv parsing
// ---------------------------------------------------------------------------

/**
 * Parse `setup`-subcommand arguments.
 *
 * Supported flags:
 *   --client-id=<value> | --client-id <value>
 *   --client-secret=<value> | --client-secret <value>
 *   --client=<claude-desktop|claude-code|codex|copilot>
 *   --verify
 *   --config-path=<value>   (test hook)
 */
export function parseSetupArgs(argv: readonly string[]): SetupOptions {
  const out: {
    clientId?: string;
    clientSecret?: string;
    client?: ClientTarget;
    verify?: boolean;
    configPath?: string;
  } = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const [key, inlineValue] = arg.startsWith("--") ? splitFlag(arg) : ["", undefined];

    const valueAt = (): string => {
      if (inlineValue !== undefined) return inlineValue;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`Missing value for flag ${key}`);
      }
      i++;
      return next;
    };

    switch (key) {
      case "--client-id":
        out.clientId = valueAt();
        break;
      case "--client-secret":
        out.clientSecret = valueAt();
        break;
      case "--client": {
        const v = valueAt();
        if (!isClientTarget(v)) {
          throw new Error(
            `Invalid --client value: "${v}". Must be "claude-desktop", "claude-code", "codex", or "copilot".`
          );
        }
        out.client = v;
        break;
      }
      case "--verify":
        out.verify = true;
        break;
      case "--config-path":
        out.configPath = valueAt();
        break;
      case "":
        // Ignore positional args (none expected after `setup`)
        break;
      default:
        throw new Error(`Unknown flag: ${key}`);
    }
  }

  return out;
}

function splitFlag(arg: string): [string, string | undefined] {
  const eq = arg.indexOf("=");
  if (eq === -1) return [arg, undefined];
  return [arg.slice(0, eq), arg.slice(eq + 1)];
}

const CLIENT_TARGETS: readonly ClientTarget[] = [
  "claude-desktop",
  "claude-code",
  "codex",
  "copilot",
];

function isClientTarget(value: string): value is ClientTarget {
  return (CLIENT_TARGETS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Prompt helpers
// ---------------------------------------------------------------------------

interface PromptIO {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
}

async function promptText(io: PromptIO, question: string): Promise<string> {
  const rl: Interface = createInterface({ input: io.input, output: io.output });
  try {
    return await new Promise<string>((resolve) => {
      rl.question(question, (answer) => resolve(answer.trim()));
    });
  } finally {
    rl.close();
  }
}

/**
 * Prompt for a secret with no echo. Reads characters from stdin in raw mode
 * and writes asterisks to the output. Falls back to plain readline (with a
 * warning) if raw mode is unavailable (e.g. piped stdin in CI).
 */
async function promptSecret(io: PromptIO, question: string): Promise<string> {
  const stdin = io.input as NodeJS.ReadStream;
  const stdout = io.output;

  if (typeof stdin.setRawMode !== "function" || !stdin.isTTY) {
    stdout.write(`${question}(input will be visible) `);
    const value = await promptText({ input: io.input, output: io.output }, "");
    return value;
  }

  stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");

  return await new Promise<string>((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        const code = ch.charCodeAt(0);
        if (ch === "\n" || ch === "\r") {
          cleanup();
          stdout.write("\n");
          resolve(buffer);
          return;
        }
        if (code === 3) {
          // Ctrl-C
          cleanup();
          stdout.write("\n");
          reject(new Error("Interrupted"));
          return;
        }
        if (code === 127 || code === 8) {
          // Backspace / DEL
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
            stdout.write("\b \b");
          }
          continue;
        }
        if (code < 32) continue; // ignore other control chars
        buffer += ch;
        stdout.write("*");
      }
    };
    const cleanup = (): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
    };
    stdin.on("data", onData);
  });
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------

export interface RunSetupDeps {
  readonly io?: PromptIO;
  readonly authenticate?: (config: OAuthConfig) => Promise<string>;
  /** The sign-in saved before; `--verify` never deletes it. */
  readonly loadTokens?: typeof loadTokens;
  /** Fetch the profile after authenticate() to prove the access token works. */
  readonly fetchProfile?: (accessToken: string) => Promise<unknown>;
  readonly fs?: {
    readFile: (path: string, encoding: "utf8") => Promise<string>;
    /** Replaces the whole file at once, or leaves it as it was. */
    writeFile: (path: string, data: string) => Promise<void>;
  };
}

type SetupDeps = Required<Omit<RunSetupDeps, "io">> & { io: PromptIO };

const DEFAULT_DEPS: SetupDeps = {
  io: { input: process.stdin, output: process.stdout },
  authenticate,
  loadTokens,
  fetchProfile: defaultFetchProfile,
  fs: {
    readFile: (path, encoding) => readFile(path, encoding),
    writeFile: writePrivateFile,
  },
};

/** Fetch the profile as the server would: it renews a sign-in that WHOOP no longer accepts. */
async function defaultFetchProfile(accessToken: string): Promise<unknown> {
  const config = {
    clientId: process.env.WHOOP_CLIENT_ID ?? "",
    clientSecret: process.env.WHOOP_CLIENT_SECRET ?? "",
  };
  const onTokenRefresh = createTokenRefresh(config, {
    load: () => loadTokens(),
    keep: (tokens) => saveTokens(tokens),
    lock: (work) => lockTokens(work),
  });
  return getProfile(createWhoopClient({ accessToken, onTokenRefresh }));
}

/**
 * Run the setup wizard. Resolves after writing config / printing instructions,
 * or rejects with a human-readable Error if anything goes wrong.
 */
export async function runSetup(options: SetupOptions = {}, deps: RunSetupDeps = {}): Promise<void> {
  const merged: SetupDeps = {
    ...DEFAULT_DEPS,
    ...deps,
    fs: { ...DEFAULT_DEPS.fs, ...(deps.fs ?? {}) },
    io: deps.io ?? DEFAULT_DEPS.io,
  };
  const out = merged.io.output;

  out.write("WHOOP MCP — Setup Wizard\n");
  out.write("------------------------\n\n");

  const target = await chooseTarget(options, merged.io);
  const configPath = options.configPath ?? claudeDesktopConfigPath();
  const existing =
    target === "claude-desktop" ? await readExistingEntry(configPath, merged.fs, out) : null;

  // Explicit --client-id / --client-secret flags replace the credentials of an existing entry.
  const explicitFlags = options.clientId !== undefined || options.clientSecret !== undefined;
  const known = explicitFlags ? null : credentialsOf(existing?.settings);
  if (known) out.write(`Existing whoop entry found in ${configPath}.\n`);

  const env: ServerEnv = {
    ...existing?.settings,
    ...(known ?? (await chooseCredentials(options, merged.io))),
    ...signInSettings(process.env),
    ...restrictions(process.env, existing?.settings ?? {}),
  };
  checkSignInSettings(env);
  out.write(`The client will get: ${describePrivacy(env)}.\n`);
  // Expose to downstream calls (authenticate / fetchProfile pull from env)
  process.env.WHOOP_CLIENT_ID = env.WHOOP_CLIENT_ID;
  process.env.WHOOP_CLIENT_SECRET = env.WHOOP_CLIENT_SECRET;
  Object.assign(process.env, signInSettings(env));

  const checked = options.verify ? await verifyCredentials(env, merged, out) : undefined;

  const changed = Object.keys(env).filter((name) => env[name] !== existing?.settings[name]);
  if (existing && startsThisServer(existing.entry) && !changed.length) {
    if (checked === undefined) out.write("Re-run with --verify to confirm credentials work.\n");
    else out.write(checked ? "Existing config verified: no changes made.\n" : "No changes made.\n");
    return;
  }
  if (existing && !startsThisServer(existing.entry)) {
    out.write("It starts another program. Its settings are kept, and it will start this server.\n");
  }
  if (existing && changed.length) out.write(`Settings that change: ${changed.join(", ")}.\n`);
  await emitConfig(target, env, configPath, merged, existing && correctedEntry(existing, env));
}

type Settings = Readonly<Record<string, string | undefined>>;

/** What `--verify` signs in with here, the client needs as well. */
function signInSettings(env: Settings): Record<string, string> {
  const names = ["WHOOP_REDIRECT_URI", "CALLBACK_HOST", "CALLBACK_TIMEOUT_MS"];
  return Object.fromEntries(names.flatMap((name) => (env[name] ? [[name, env[name]]] : [])));
}

/** The strictest of what this shell and the entry ask for: setup never opens more data. */
function restrictions(...sources: Settings[]): Record<string, string> {
  const aggregate = sources.map(parsePrivacyMode).includes("aggregate");
  const withoutResources = sources.map(parseResourcesDisabled).includes(true);
  return {
    ...(aggregate && { WHOOP_MCP_PRIVACY_MODE: "aggregate" }),
    ...(withoutResources && { WHOOP_MCP_DISABLE_RESOURCES: "1" }),
  };
}

function describePrivacy(env: Settings): string {
  const mode = parsePrivacyMode(env);
  const off = mode === "aggregate" || parseResourcesDisabled(env);
  return `privacy mode ${mode}, resources ${off ? "off" : "on"}`;
}

async function chooseTarget(options: SetupOptions, io: PromptIO): Promise<ClientTarget> {
  if (options.client) return options.client;
  const question =
    "Target client (claude-desktop / claude-code / codex / copilot) [claude-desktop]: ";
  const target = (await promptText(io, question)) || "claude-desktop";
  if (!isClientTarget(target)) throw new Error(`Invalid client target: "${target}"`);
  return target;
}

/** Precedence: explicit flags, then WHOOP_CLIENT_ID and WHOOP_CLIENT_SECRET, then a prompt. */
async function chooseCredentials(options: SetupOptions, io: PromptIO): Promise<ServerEnv> {
  const envId = process.env.WHOOP_CLIENT_ID?.trim() ?? "";
  const envSecret = process.env.WHOOP_CLIENT_SECRET?.trim() ?? "";
  const flags = options.clientId !== undefined || options.clientSecret !== undefined;
  if (!flags && envId && envSecret) {
    io.output.write(
      "Using credentials from environment (WHOOP_CLIENT_ID, WHOOP_CLIENT_SECRET).\n\n"
    );
    return { WHOOP_CLIENT_ID: envId, WHOOP_CLIENT_SECRET: envSecret };
  }

  const clientId = (
    options.clientId ??
    (await promptText(io, "WHOOP Client ID (from https://developer.whoop.com): "))
  ).trim();
  if (!clientId) throw new Error("WHOOP_CLIENT_ID is required");
  const clientSecret = (
    options.clientSecret ?? (await promptSecret(io, "WHOOP Client Secret (input hidden): "))
  ).trim();
  if (!clientSecret) throw new Error("WHOOP_CLIENT_SECRET is required");
  return { WHOOP_CLIENT_ID: clientId, WHOOP_CLIENT_SECRET: clientSecret };
}

/** Write the configuration of Claude Desktop, or print the command for another client. */
async function emitConfig(
  target: ClientTarget,
  env: ServerEnv,
  configPath: string,
  { fs: filesystem, io: { output: out } }: SetupDeps,
  entry: ClaudeDesktopServerEntry | null = null
): Promise<void> {
  if (target === "claude-desktop") {
    const whoop = entry ?? generateClaudeDesktopEntry(env);
    await writeClaudeDesktopConfig(configPath, whoop, filesystem, out);
    return;
  }
  const { client, command } = {
    "claude-code": { client: "Claude Code", command: generateClaudeCodeCommand },
    codex: { client: "Codex", command: generateCodexCommand },
    copilot: { client: "GitHub Copilot in VS Code", command: generateCopilotCommand },
  }[target];
  const shell = process.platform === "win32" ? "PowerShell" : "your shell";
  out.write(`\nRun this command in ${shell} to register the server with ${client}:\n\n`);
  out.write(`  ${command(env)}\n\n`);
}

interface ExistingEntry {
  readonly entry: ClaudeDesktopServerEntry;
  /** What the server gets from it: the entry's own settings over those of its env files. */
  readonly settings: Readonly<Record<string, string>>;
}

/** The `whoop` entry of Claude Desktop, if there is one. */
async function readExistingEntry(
  path: string,
  filesystem: Required<RunSetupDeps>["fs"],
  out: NodeJS.WritableStream
): Promise<ExistingEntry | null> {
  let parsed: ClaudeDesktopConfig;
  try {
    parsed = JSON.parse(await filesystem.readFile(path, "utf8")) as ClaudeDesktopConfig;
  } catch {
    return null;
  }
  const entry = parsed.mcpServers?.whoop;
  if (!entry) return null;
  let settings = {};
  for (const option of envFileOptions(entry)) {
    const file = option.slice(option.indexOf("=") + 1);
    try {
      settings = { ...settings, ...parseEnv(await filesystem.readFile(file, "utf8")) };
    } catch {
      out.write(`Could not read ${file}, so the settings in it are not known here.\n`);
    }
  }
  return { entry, settings: { ...settings, ...entry.env } };
}

function envFileOptions({ args = [] }: ClaudeDesktopServerEntry): string[] {
  return args.filter((arg) => /^--env-file(-if-exists)?=/.test(arg));
}

function credentialsOf(settings: Settings = {}): ServerEnv | null {
  const clientId = settings.WHOOP_CLIENT_ID?.trim();
  const clientSecret = settings.WHOOP_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { WHOOP_CLIENT_ID: clientId, WHOOP_CLIENT_SECRET: clientSecret };
}

/** The entry with this server as its program. What an env file says stays in that file. */
function correctedEntry(
  { entry, settings }: ExistingEntry,
  env: ServerEnv
): ClaudeDesktopServerEntry {
  const changes = Object.entries(env).filter(([name, value]) => value !== settings[name]);
  const { command, args } = launchCommand();
  return {
    ...entry,
    ...(!startsThisServer(entry) && { command, args: [...envFileOptions(entry), ...args] }),
    env: { ...entry.env, ...Object.fromEntries(changes) },
  };
}

/** Whether an entry runs Node.js with this server and nothing else, except for an env file. */
function startsThisServer(entry: ClaudeDesktopServerEntry): boolean {
  const { command, args = [] } = entry;
  // win32 finds the name behind both kinds of slashes
  const program = win32.basename(command ?? "").toLowerCase();
  const files = envFileOptions(entry);
  const [script, ...more] = args.filter((arg) => !files.includes(arg));
  return (
    ["node", "node.exe"].includes(program) &&
    script !== undefined &&
    more.length === 0 &&
    resolve(script) === resolve(launchCommand().args[0]!)
  );
}

/**
 * Connect to WHOOP and fetch the profile. True if WHOOP saw the credentials:
 * it does for a new or a renewed sign-in, while a saved one that has not run
 * out yet answers whatever client ID and secret were entered.
 */
async function verifyCredentials(
  env: ServerEnv,
  deps: SetupDeps,
  out: NodeJS.WritableStream
): Promise<boolean> {
  out.write("\nVerifying credentials with WHOOP...\n");
  const saved = await deps.loadTokens();
  let accessToken: string;
  try {
    accessToken = await deps.authenticate({
      clientId: env.WHOOP_CLIENT_ID,
      clientSecret: env.WHOOP_CLIENT_SECRET,
      redirectUri: env.WHOOP_REDIRECT_URI,
    });
  } catch (err) {
    throw new Error(
      `Verification failed during OAuth: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const checked = accessToken !== saved?.access_token;
  out.write(checked ? "Signed in: client ID and secret accepted by WHOOP.\n" : "");
  out.write("Fetching profile...\n");
  try {
    await deps.fetchProfile(accessToken);
    out.write("Profile OK. What it says is not shown here.\n\n");
  } catch (err) {
    throw new Error(
      `Verification failed fetching profile: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (saved && !checked) {
    out.write(
      "The connection works with the sign-in saved on this computer, so the client ID and secret " +
        "were not checked. WHOOP checks them when that sign-in is renewed: run setup --verify " +
        `again after ${new Date(saved.expires_at).toISOString()}. Do not delete the saved sign-in.\n\n`
    );
  }
  return checked;
}

async function writeClaudeDesktopConfig(
  path: string,
  entry: ClaudeDesktopServerEntry,
  filesystem: Required<RunSetupDeps>["fs"],
  out: NodeJS.WritableStream
): Promise<void> {
  let existing: ClaudeDesktopConfig | null = null;
  let existingRaw: string | null = null;
  try {
    existingRaw = await filesystem.readFile(path, "utf8");
    existing = JSON.parse(existingRaw) as ClaudeDesktopConfig;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      // Existing file is unreadable or invalid JSON — refuse to clobber it.
      throw new Error(
        `Could not parse existing Claude Desktop config at ${path}: ${
          err instanceof Error ? err.message : String(err)
        }. Refusing to overwrite — fix or move the file and re-run setup.`
      );
    }
  }

  const merged = mergeClaudeDesktopConfig(existing, entry);
  const serialized = `${JSON.stringify(merged, null, 2)}\n`;

  // Both files hold credentials, so only their owner may read them
  const backupPath = `${path}.bak`;
  try {
    if (existingRaw !== null) await filesystem.writeFile(backupPath, existingRaw);
    await filesystem.writeFile(path, serialized);
  } catch (err) {
    throw new Error(
      `Failed to write Claude Desktop config: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  out.write(`\nClaude Desktop config written: ${path}\n`);
  if (existingRaw !== null) out.write(`Previous config backed up to: ${backupPath}\n`);
  out.write("Restart Claude Desktop to load the new server.\n\n");
}
