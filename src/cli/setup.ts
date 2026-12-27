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
import { isAbsolute, relative, win32 } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { parseEnv } from "node:util";

import { checkSignInSettings } from "../auth/callback-server.js";
import { authenticate } from "../auth/oauth.js";
import { requestBudget } from "../api/request-budget.js";
import type { OAuthConfig } from "../auth/oauth.js";
import { createTokenKeeper } from "../auth/token-keeper.js";
import { loadTokens, openTokenFiles } from "../auth/token-store.js";
import { reasonOf, writePrivateFile } from "../auth/private-file.js";
import { createTokenRefresh } from "../auth/token-refresh.js";
import { createWhoopClient } from "../api/client.js";
import { parsePrivacyMode, parseResourcesDisabled } from "../config.js";
import { createLogger } from "../logging/logger.js";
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
 *   --verify | --verify=<true|false>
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
      case "--verify": {
        const isBare = inlineValue === undefined && (argv[i + 1]?.startsWith("--") ?? true);
        const given = isBare ? "true" : valueAt();
        if (given !== "true" && given !== "false") {
          throw new Error(`Invalid --verify value: "${given}". Must be "true" or "false".`);
        }
        out.verify = given === "true";
        break;
      }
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
  readonly fetchProfile?: (accessToken: string, config: OAuthConfig) => Promise<unknown>;
  /** Store new tokens that the disk has not taken yet. False when it still does not. */
  readonly storeTokens?: () => Promise<boolean>;
  readonly fs?: {
    readFile: (path: string, encoding: "utf8") => Promise<string>;
    /** Replaces the whole file at once, or leaves it as it was. */
    writeFile: (path: string, data: string) => Promise<void>;
  };
}

type SetupDeps = Required<Omit<RunSetupDeps, "io">> & { io: PromptIO };

const logger = createLogger({ level: "info", format: "pretty" });

/** One for the whole run, so that tokens which the disk did not take are still known at its end. */
const keeper = createTokenKeeper(openTokenFiles(), logger);

const DEFAULT_DEPS: SetupDeps = {
  io: { input: process.stdin, output: process.stdout },
  authenticate: (config) => authenticate(config, { keeper, logger }),
  loadTokens,
  fetchProfile: defaultFetchProfile,
  storeTokens: () => keeper.flush(),
  fs: {
    readFile: (path, encoding) => readFile(path, encoding),
    writeFile: writePrivateFile,
  },
};

/** Fetch the profile as the server would: it renews a sign-in that WHOOP no longer accepts. */
async function defaultFetchProfile(accessToken: string, config: OAuthConfig): Promise<unknown> {
  const onTokenRefresh = createTokenRefresh(config, keeper);
  return getProfile(
    createWhoopClient({ accessToken, onTokenRefresh, reserveRequest: config.reserveRequest })
  );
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
    target === "claude-desktop" ? await readExistingEntry(configPath, merged.fs) : null;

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
  if (existing && startsThisServer(existing.launch) && !changed.length) {
    if (checked === undefined) out.write("Re-run with --verify to confirm credentials work.\n");
    else out.write(checked ? "Existing config verified: no changes made.\n" : "No changes made.\n");
    return;
  }
  if (existing && !startsThisServer(existing.launch)) {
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

/** How an entry starts a server that takes its restrictions only from settings known here. */
interface KnownLaunch {
  /** The options of Node.js that name env files, as they stand in the entry. */
  readonly envOptions: readonly string[];
  readonly envFiles: ReadonlyArray<{ path: string; optional: boolean }>;
  /** The script and its arguments; empty where the entry does not run this server. */
  readonly script: readonly string[];
}

interface ExistingEntry {
  readonly entry: ClaudeDesktopServerEntry;
  readonly launch: KnownLaunch;
  /** What the server gets from it: the entry's own settings over those of its env files. */
  readonly settings: Readonly<Record<string, string>>;
}

/**
 * The configuration of Claude Desktop, or null when there is none yet.
 *
 * @throws when it cannot be read: it may hold an entry with restrictions
 */
async function readConfig(
  path: string,
  filesystem: Required<RunSetupDeps>["fs"]
): Promise<{ raw: string; config: ClaudeDesktopConfig | null } | null> {
  try {
    const raw = await filesystem.readFile(path, "utf8");
    return { raw, config: JSON.parse(raw) as ClaudeDesktopConfig | null };
  } catch (error: unknown) {
    const reason = reasonOf(error);
    if (reason === "ENOENT") return null;
    throw new Error(
      `The Claude Desktop config at ${path} cannot be read (${reason}). ` +
        "Refusing to overwrite it: correct or move the file, then run setup again."
    );
  }
}

/**
 * The `whoop` entry of Claude Desktop, if there is one.
 *
 * @throws when the entry may restrict what a client sees in a way that is not
 *   visible here: a new entry would then open more data without a word
 */
async function readExistingEntry(
  path: string,
  filesystem: Required<RunSetupDeps>["fs"]
): Promise<ExistingEntry | null> {
  const entry = (await readConfig(path, filesystem))?.config?.mcpServers?.whoop;
  if (!entry) return null;
  const launch = knownLaunch(entry);
  if (!launch) throw unknownRestrictions("it starts another program or has other options", path);
  let settings = {};
  for (const file of launch.envFiles) {
    settings = { ...settings, ...(await readEnvFile(file, path, filesystem)) };
  }
  return { entry, launch, settings: { ...settings, ...entry.env } };
}

function unknownRestrictions(why: string, configPath: string): Error {
  return new Error(
    `Setup cannot tell what the whoop entry in ${configPath} lets a client see: ${why}. ` +
      "Nothing was changed. Correct the entry or remove it, then run setup again. For a client " +
      "that may only see aggregates set WHOOP_MCP_PRIVACY_MODE=aggregate before that."
  );
}

async function readEnvFile(
  { path, optional }: KnownLaunch["envFiles"][number],
  configPath: string,
  filesystem: Required<RunSetupDeps>["fs"]
): Promise<NodeJS.Dict<string>> {
  // The client starts the server in a folder of its own choice
  if (!isAbsolute(path)) throw unknownRestrictions(`${path} is not a full path`, configPath);
  try {
    return parseEnv(await filesystem.readFile(path, "utf8"));
  } catch (error: unknown) {
    if (optional && reasonOf(error) === "ENOENT") return {};
    throw unknownRestrictions(`${path} cannot be read (${reasonOf(error)})`, configPath);
  }
}

/**
 * Reads an entry that runs this server with Node.js, and perhaps with env files,
 * or the npm package of its first author, which knows the same settings. Any other
 * program, script or option could restrict the server by itself: null.
 */
function knownLaunch(entry: Partial<ClaudeDesktopServerEntry>): KnownLaunch | null {
  const { command = "", args = [] } = entry;
  // win32 finds the name behind both kinds of slashes
  const program = win32.basename(command).toLowerCase();
  if (/^npx(\.cmd)?$/.test(program)) return packageLaunch(args);
  if (/^node(\.exe)?$/.test(program)) return nodeLaunch(args);
  return null;
}

function packageLaunch(args: readonly string[]): KnownLaunch | null {
  const [name = "", ...more] = args.filter((arg) => arg !== "-y" && arg !== "--yes");
  const isPackage = /^whoop-ai-mcp(@[\w.-]+)?$/.test(name) && !more.length;
  return isPackage ? { envOptions: [], envFiles: [], script: [] } : null;
}

const ENV_FILE_OPTION = /^--env-file(-if-exists)?(?:=(.*))?$/s;

function nodeLaunch(args: readonly string[]): KnownLaunch | null {
  const envFiles: Array<{ path: string; optional: boolean }> = [];
  let at = 0;
  for (; at < args.length; at++) {
    const option = ENV_FILE_OPTION.exec(args[at]!);
    if (!option) break;
    // Node.js takes the path behind "=" or as the next argument
    const path = option[2] ?? args[++at];
    if (!path) return null;
    envFiles.push({ path, optional: option[1] !== undefined });
  }
  const script = args.slice(at);
  // Windows takes a path in upper or lower case, and `relative` knows it
  const isThisServer = relative(script[0] ?? "", launchCommand().args[0]!) === "";
  if (script.length && !isThisServer) return null;
  // Some versions of Node.js read them behind the script as well
  if (script.some((arg) => ENV_FILE_OPTION.test(arg))) return null;
  return { envOptions: args.slice(0, at), envFiles, script };
}

function credentialsOf(settings: Settings = {}): ServerEnv | null {
  const clientId = settings.WHOOP_CLIENT_ID?.trim();
  const clientSecret = settings.WHOOP_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { WHOOP_CLIENT_ID: clientId, WHOOP_CLIENT_SECRET: clientSecret };
}

/** The entry with this server as its program. What an env file says stays in that file. */
function correctedEntry(
  { entry, launch, settings }: ExistingEntry,
  env: ServerEnv
): ClaudeDesktopServerEntry {
  const changes = Object.entries(env).filter(([name, value]) => value !== settings[name]);
  const { command, args } = launchCommand();
  return {
    ...entry,
    ...(!startsThisServer(launch) && { command, args: [...launch.envOptions, ...args] }),
    env: { ...entry.env, ...Object.fromEntries(changes) },
  };
}

/** Whether an entry runs this server itself, and not one of its commands. */
function startsThisServer({ script }: KnownLaunch): boolean {
  return script.length === 1;
}

/**
 * Connect to WHOOP and fetch the profile. True if WHOOP gave tokens to these
 * credentials in this run: it does for a new or a renewed sign-in, while a saved
 * one that has not run out yet answers whatever client ID and secret were entered.
 */
async function verifyCredentials(
  env: ServerEnv,
  deps: SetupDeps,
  out: NodeJS.WritableStream
): Promise<boolean> {
  out.write("\nVerifying credentials with WHOOP...\n");
  let accepted = false;
  const config: OAuthConfig = {
    clientId: env.WHOOP_CLIENT_ID,
    reserveRequest: requestBudget(env.WHOOP_CLIENT_ID, logger),
    clientSecret: env.WHOOP_CLIENT_SECRET,
    redirectUri: env.WHOOP_REDIRECT_URI,
    onAccepted: () => (accepted = true),
  };
  let accessToken: string;
  try {
    accessToken = await deps.authenticate(config);
  } catch (err) {
    throw new Error(
      `Verification failed during OAuth: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  out.write("Fetching profile...\n");
  try {
    await deps.fetchProfile(accessToken, config);
    out.write("Profile OK. What it says is not shown here.\n\n");
  } catch (err) {
    throw new Error(
      `Verification failed fetching profile: ${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    await storeSignIn(deps);
  }
  if (accepted) {
    out.write("Signed in: client ID and secret accepted by WHOOP.\n\n");
    return true;
  }
  const saved = await deps.loadTokens();
  const again = saved ? ` again after ${new Date(saved.expires_at).toISOString()}` : " again later";
  out.write(
    "The connection works with the sign-in saved on this computer, so the client ID and secret " +
      "were not checked. WHOOP checks them when that sign-in is renewed: run setup --verify" +
      `${again}. Do not delete the saved sign-in.\n\n`
  );
  return false;
}

/** The process ends after setup, and with it whatever tokens are only in its memory. */
async function storeSignIn(deps: SetupDeps): Promise<void> {
  if (await deps.storeTokens()) return;
  throw new Error(
    "WHOOP gave new tokens, but they could not be stored in the data directory, so this sign-in " +
      "is lost. The log above names the reason. Correct it, then run setup --verify and sign in again."
  );
}

async function writeClaudeDesktopConfig(
  path: string,
  entry: ClaudeDesktopServerEntry,
  filesystem: Required<RunSetupDeps>["fs"],
  out: NodeJS.WritableStream
): Promise<void> {
  const existing = await readConfig(path, filesystem);
  const merged = mergeClaudeDesktopConfig(existing?.config ?? null, entry);
  const serialized = `${JSON.stringify(merged, null, 2)}\n`;

  // Both files hold credentials, so only their owner may read them
  const backupPath = `${path}.bak`;
  try {
    if (existing) await filesystem.writeFile(backupPath, existing.raw);
    await filesystem.writeFile(path, serialized);
  } catch (err) {
    throw new Error(
      `Failed to write Claude Desktop config: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  out.write(`\nClaude Desktop config written: ${path}\n`);
  if (existing) out.write(`Previous config backed up to: ${backupPath}\n`);
  out.write("Restart Claude Desktop to load the new server.\n\n");
}
