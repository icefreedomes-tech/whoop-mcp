/**
 * Tests for the `setup` wizard and config generators. What a client receives
 * from the printed commands is tested in client-commands.test.ts.
 *
 * Pure-function tests run without I/O. End-to-end wizard tests inject a
 * stub filesystem + auth, so nothing touches the real disk or network.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  claudeDesktopConfigPath,
  generateClaudeDesktopEntry,
  launchCommand,
  mergeClaudeDesktopConfig,
} from "../../src/cli/config-generators.js";
import type { OAuthConfig } from "../../src/auth/oauth.js";
import { runDoctor } from "../../src/cli/doctor.js";
import { parseSetupArgs, runSetup, type SetupOptions } from "../../src/cli/setup.js";

const noTokens = async (): Promise<null> => null;

/** Setup hands its settings to the sign-in through the environment. */
const environment = { ...process.env };
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
  Object.assign(process.env, environment);
});

// ---------------------------------------------------------------------------
// config-generators
// ---------------------------------------------------------------------------

describe("claudeDesktopConfigPath", () => {
  it("returns a path containing 'Claude' under the home dir", () => {
    const path = claudeDesktopConfigPath();
    expect(path.startsWith(homedir())).toBe(true);
    expect(path).toMatch(/Claude/);
    expect(path.endsWith("claude_desktop_config.json")).toBe(true);
  });
});

describe("generateClaudeDesktopEntry", () => {
  it("starts the built server of this folder, not a package from npm", () => {
    const entry = generateClaudeDesktopEntry({
      WHOOP_CLIENT_ID: "id-123",
      WHOOP_CLIENT_SECRET: "secret-xyz",
    });
    expect(entry).toEqual({
      command: "node",
      args: [resolve("dist/index.js").replaceAll("\\", "/")],
      env: { WHOOP_CLIENT_ID: "id-123", WHOOP_CLIENT_SECRET: "secret-xyz" },
    });
  });
});

describe("mergeClaudeDesktopConfig", () => {
  const entry = generateClaudeDesktopEntry({
    WHOOP_CLIENT_ID: "id",
    WHOOP_CLIENT_SECRET: "s",
  });

  it("creates mcpServers when none exist", () => {
    const merged = mergeClaudeDesktopConfig(null, entry);
    expect(merged.mcpServers?.whoop).toEqual(entry);
  });

  it("preserves other MCP servers", () => {
    const existing = {
      mcpServers: {
        github: { command: "node", args: ["x"], env: { TOKEN: "t" } },
      },
    } as Parameters<typeof mergeClaudeDesktopConfig>[0];
    const merged = mergeClaudeDesktopConfig(existing, entry);
    expect(merged.mcpServers?.github).toBeDefined();
    expect(merged.mcpServers?.whoop).toEqual(entry);
  });

  it("preserves unrelated top-level keys", () => {
    const existing = { theme: "dark" } as unknown as Parameters<typeof mergeClaudeDesktopConfig>[0];
    const merged = mergeClaudeDesktopConfig(existing, entry);
    expect((merged as { theme?: string }).theme).toBe("dark");
  });

  it("replaces an existing whoop entry rather than duplicating", () => {
    const existing = {
      mcpServers: {
        whoop: {
          command: "old",
          args: [],
          env: { WHOOP_CLIENT_ID: "old", WHOOP_CLIENT_SECRET: "old" },
        },
      },
    } as Parameters<typeof mergeClaudeDesktopConfig>[0];
    const merged = mergeClaudeDesktopConfig(existing, entry);
    expect(merged.mcpServers?.whoop).toEqual(entry);
    expect(Object.keys(merged.mcpServers ?? {})).toEqual(["whoop"]);
  });
});

// ---------------------------------------------------------------------------
// parseSetupArgs
// ---------------------------------------------------------------------------

describe("parseSetupArgs", () => {
  it("returns empty options for empty argv", () => {
    expect(parseSetupArgs([])).toEqual({});
  });

  it("parses --flag=value form", () => {
    const opts = parseSetupArgs([
      "--client-id=abc",
      "--client-secret=xyz",
      "--client=claude-desktop",
      "--verify",
    ]);
    expect(opts).toEqual({
      clientId: "abc",
      clientSecret: "xyz",
      client: "claude-desktop",
      verify: true,
    });
  });

  it("parses --flag value form (space-separated)", () => {
    const opts = parseSetupArgs(["--client-id", "abc", "--client", "claude-code"]);
    expect(opts.clientId).toBe("abc");
    expect(opts.client).toBe("claude-code");
  });

  it("accepts codex and copilot client targets", () => {
    expect(parseSetupArgs(["--client=codex"]).client).toBe("codex");
    expect(parseSetupArgs(["--client=copilot"]).client).toBe("copilot");
  });

  it("rejects invalid --client values", () => {
    expect(() => parseSetupArgs(["--client=bogus"])).toThrow(/Invalid --client/);
  });

  it("rejects unknown flags", () => {
    expect(() => parseSetupArgs(["--nope=1"])).toThrow(/Unknown flag/);
  });

  it("rejects --flag with no value", () => {
    expect(() => parseSetupArgs(["--client-id"])).toThrow(/Missing value/);
  });

  it("treats a following flag as 'no value'", () => {
    expect(() => parseSetupArgs(["--client-id", "--verify"])).toThrow(/Missing value/);
  });

  it.each([
    [["--verify"], true],
    [["--verify=true"], true],
    [["--verify", "true"], true],
    [["--verify=false"], false],
    [["--verify", "false"], false],
    [["--verify", "--client=codex"], true],
  ])("reads whether to verify: %j", (argv, verify) => {
    expect(parseSetupArgs(argv).verify).toBe(verify);
  });

  // A sign-in changes the saved tokens, so nobody may get one by a slip.
  it.each([
    [["--verify=no"]],
    [["--verify="]],
    [["--verify=0"]],
    [["--verify", "no"]],
    [["--verify", "0"]],
    [["--verify", ""]],
    [["--verify", "False", "--client=codex"]],
  ])("rejects %j", (argv) => {
    expect(() => parseSetupArgs(argv)).toThrow(/Invalid --verify value.*"true" or "false"/);
  });

  it("captures --config-path", () => {
    expect(parseSetupArgs(["--config-path=/tmp/c.json"]).configPath).toBe("/tmp/c.json");
  });
});

// ---------------------------------------------------------------------------
// runSetup — non-interactive, with stub fs + auth
// ---------------------------------------------------------------------------

interface FakeFs {
  files: Map<string, string>;
  fs: {
    readFile: (path: string, encoding: "utf8") => Promise<string>;
    writeFile: (path: string, data: string) => Promise<void>;
  };
}

function makeFakeFs(seed: Record<string, string> = {}): FakeFs {
  const files = new Map(Object.entries(seed));
  const fakeFs = {
    readFile: async (path: string): Promise<string> => {
      const v = files.get(path);
      if (v === undefined) {
        const err = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      }
      return v;
    },
    writeFile: async (path: string, data: string): Promise<void> => {
      files.set(path, data);
    },
  };
  return { files, fs: fakeFs };
}

function makeIo(): {
  io: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream };
  output: () => string;
} {
  let captured = "";
  const writable: NodeJS.WritableStream = {
    write: (chunk: string | Uint8Array): boolean => {
      captured += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  // input is unused in non-interactive mode but must be present
  const input = { on: () => undefined, off: () => undefined } as unknown as NodeJS.ReadableStream;
  return { io: { input, output: writable }, output: () => captured };
}

describe("runSetup — non-interactive", () => {
  beforeEach(() => {
    delete process.env.WHOOP_CLIENT_ID;
    delete process.env.WHOOP_CLIENT_SECRET;
  });

  it("writes a fresh Claude Desktop config when none exists", async () => {
    const { io, output } = makeIo();
    const fake = makeFakeFs();

    await runSetup(
      {
        clientId: "id-1",
        clientSecret: "secret-1",
        client: "claude-desktop",
        configPath: "/fake/config.json",
      },
      { io, fs: fake.fs }
    );

    const written = fake.files.get("/fake/config.json");
    expect(written).toBeDefined();
    const parsed = JSON.parse(written ?? "{}") as {
      mcpServers: Record<string, { env: { WHOOP_CLIENT_ID: string } }>;
    };
    expect(parsed.mcpServers.whoop.env.WHOOP_CLIENT_ID).toBe("id-1");
    expect(fake.files.has("/fake/config.json.bak")).toBe(false);
    expect(output()).toContain("Claude Desktop config written");
  });

  it("backs up an existing config before overwriting", async () => {
    const { io } = makeIo();
    const original = JSON.stringify({ mcpServers: { other: { command: "x", args: [], env: {} } } });
    const fake = makeFakeFs({ "/fake/config.json": original });

    await runSetup(
      {
        clientId: "id-2",
        clientSecret: "secret-2",
        client: "claude-desktop",
        configPath: "/fake/config.json",
      },
      { io, fs: fake.fs }
    );

    expect(fake.files.get("/fake/config.json.bak")).toBe(original);
    const merged = JSON.parse(fake.files.get("/fake/config.json") ?? "{}") as {
      mcpServers: Record<string, unknown>;
    };
    expect(merged.mcpServers.other).toBeDefined();
    expect(merged.mcpServers.whoop).toBeDefined();
  });

  it("leaves the config as it was when the new one cannot be written", async () => {
    const { io } = makeIo();
    const original = JSON.stringify({ mcpServers: { other: { command: "x", args: [], env: {} } } });
    const fake = makeFakeFs({ "/fake/config.json": original });
    const write = fake.fs.writeFile;
    fake.fs.writeFile = async (path, data): Promise<void> => {
      if (path === "/fake/config.json") throw new Error("disk full");
      await write(path, data);
    };

    await expect(
      runSetup(
        {
          clientId: "id",
          clientSecret: "s",
          client: "claude-desktop",
          configPath: "/fake/config.json",
        },
        { io, fs: fake.fs }
      )
    ).rejects.toThrow(/Failed to write Claude Desktop config: disk full/);

    expect(fake.files.get("/fake/config.json")).toBe(original);
  });

  it("puts new files that only their owner may read in place of the config and its backup", async () => {
    const folder = await mkdtemp(join(tmpdir(), "whoop-setup-"));
    const configPath = join(folder, "config.json");
    const files = [configPath, `${configPath}.bak`];
    // An older file keeps its mode when it is written over, so it has to be replaced
    for (const file of files) await writeFile(file, "{}", { mode: 0o644 });
    const before = await Promise.all(files.map((file) => stat(file)));

    await runSetup(
      { clientId: "id", clientSecret: "s", client: "claude-desktop", configPath },
      { io: makeIo().io }
    );

    const after = await Promise.all(files.map((file) => stat(file)));
    expect(after.map(({ ino }, index) => ino === before[index]!.ino)).toEqual([false, false]);
    if (process.platform !== "win32") {
      expect(after.map(({ mode }) => (mode & 0o777).toString(8))).toEqual(["600", "600"]);
    }
    expect((await readdir(folder)).sort()).toEqual(["config.json", "config.json.bak"]);
    await rm(folder, { recursive: true });
  });

  it("refuses to overwrite a corrupt config file", async () => {
    const { io } = makeIo();
    const fake = makeFakeFs({ "/fake/config.json": "{not valid json" });

    await expect(
      runSetup(
        {
          clientId: "id",
          clientSecret: "s",
          client: "claude-desktop",
          configPath: "/fake/config.json",
        },
        { io, fs: fake.fs }
      )
    ).rejects.toThrow(/Refusing to overwrite/);

    // Original untouched
    expect(fake.files.get("/fake/config.json")).toBe("{not valid json");
  });

  it.each([
    ["is busy", () => Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" }))],
    ["is only half written", async () => '{"mcpServers": {"whoop": {'],
  ])("keeps the restrictions of a config that %s when it is first read", async (_what, first) => {
    const env = {
      WHOOP_CLIENT_ID: "id",
      WHOOP_CLIENT_SECRET: "s",
      WHOOP_MCP_PRIVACY_MODE: "aggregate",
    };
    const config = JSON.stringify({ mcpServers: { whoop: { ...launchCommand(), env } } });
    const { files, fs } = makeFakeFs({ "/fake/config.json": config });
    const readFile = vi.fn(fs.readFile).mockImplementationOnce(first);
    const setup = runSetup(
      {
        clientId: "n",
        clientSecret: "n",
        client: "claude-desktop",
        configPath: "/fake/config.json",
      },
      { io: makeIo().io, fs: { ...fs, readFile } }
    );
    await expect(setup).rejects.toThrow(/Refusing to overwrite/);
    expect([...files]).toEqual([["/fake/config.json", config]]);
  });

  it.runIf(process.platform === "win32")(
    "knows its own entry in whatever case Windows gives the path",
    async () => {
      const { command, args } = launchCommand();
      const env = { WHOOP_CLIENT_ID: "id", WHOOP_CLIENT_SECRET: "s" };
      const whoop = { command, args: [args[0]!.toUpperCase()], env };
      const config = JSON.stringify({ mcpServers: { whoop } });
      const { files, fs } = makeFakeFs({ "/fake/config.json": config });
      const { io, output } = makeIo();
      await runSetup({ client: "claude-desktop", configPath: "/fake/config.json" }, { io, fs });
      expect(output()).toContain("Re-run with --verify");
      expect([...files]).toEqual([["/fake/config.json", config]]);
    }
  );

  it("prints the claude mcp add command for claude-code target", async () => {
    const { io, output } = makeIo();
    const fake = makeFakeFs();

    await runSetup(
      {
        clientId: "id",
        clientSecret: "secret",
        client: "claude-code",
      },
      { io, fs: fake.fs }
    );

    expect(output()).toContain("claude mcp add whoop");
    expect(output()).toContain("WHOOP_CLIENT_ID='id'");
    // No file should have been written for the claude-code path
    expect(fake.files.size).toBe(0);
  });

  it("prints the codex mcp add command for codex target", async () => {
    const { io, output } = makeIo();
    const fake = makeFakeFs();

    await runSetup(
      {
        clientId: "id",
        clientSecret: "secret",
        client: "codex",
      },
      { io, fs: fake.fs }
    );

    expect(output()).toContain("codex mcp add whoop");
    expect(output()).toContain("WHOOP_CLIENT_ID='id'");
    expect(fake.files.size).toBe(0);
  });

  it("prints the code --add-mcp command for copilot target", async () => {
    const { io, output } = makeIo();
    const fake = makeFakeFs();

    await runSetup(
      {
        clientId: "id",
        clientSecret: "secret",
        client: "copilot",
      },
      { io, fs: fake.fs }
    );

    expect(output()).toContain("code --add-mcp");
    expect(output()).toContain("WHOOP_CLIENT_ID");
    expect(fake.files.size).toBe(0);
  });

  it("--verify runs authenticate + fetchProfile and prints success", async () => {
    const { io, output } = makeIo();
    const fake = makeFakeFs();
    const authenticate = vi.fn(async () => "access-token-abc");
    const fetchProfile = vi.fn(async () => ({ user_id: 42 }));

    await runSetup(
      {
        clientId: "id",
        clientSecret: "secret",
        client: "claude-code",
        verify: true,
      },
      { io, fs: fake.fs, authenticate, fetchProfile, loadTokens: noTokens }
    );

    const credentials = { clientId: "id", clientSecret: "secret" };
    expect(authenticate).toHaveBeenCalledWith(
      expect.objectContaining({ ...credentials, reserveRequest: expect.any(Function) })
    );
    expect(fetchProfile).toHaveBeenCalledWith(
      "access-token-abc",
      expect.objectContaining(credentials)
    );
    expect(output()).toContain("Verifying credentials");
    expect(output()).toContain("Profile OK");
  });

  const verifyCodex = { clientId: "id", clientSecret: "secret", client: "codex", verify: true };
  const savedTokens = {
    access_token: "saved-token",
    refresh_token: "saved-refresh",
    expires_at: Date.parse("2026-01-01T10:00:00Z"),
    token_type: "bearer",
  };
  it.each([
    ["a saved sign-in answered", "saved-token", "never", false],
    ["another process renewed the saved sign-in meanwhile", "their-token", "never", false],
    ["the saved sign-in was renewed or replaced", "new-token", "signing in", true],
    ["WHOOP refused the saved token and it was renewed", "saved-token", "reading", true],
  ])("--verify when %s", async (_what, accessToken, exchange, checked) => {
    const { io, output } = makeIo();
    await runSetup(verifyCodex as SetupOptions, {
      io,
      authenticate: async ({ onAccepted }) => {
        if (exchange === "signing in") onAccepted?.();
        return accessToken;
      },
      fetchProfile: async (_token, { onAccepted }) => {
        if (exchange === "reading") onAccepted?.();
      },
      loadTokens: async () => savedTokens,
    });
    expect(output().includes("client ID and secret accepted by WHOOP")).toBe(checked);
    expect(output().includes("client ID and secret were not checked")).toBe(!checked);
    expect(output().includes("after 2026-01-01T10:00:00.000Z")).toBe(!checked);
    expect(output()).not.toMatch(/saved-token|saved-refresh/);
  });

  it.each([
    ["after the sign-in", async () => ({})],
    ["when the profile cannot be read", () => Promise.reject(new Error("WHOOP is away"))],
  ])("--verify says that the new tokens are lost, %s", async (_when, fetchProfile) => {
    const { io, output } = makeIo();
    const setup = runSetup(verifyCodex as SetupOptions, {
      io,
      authenticate: async ({ onAccepted }) => {
        onAccepted?.();
        return "new-token";
      },
      fetchProfile,
      storeTokens: async () => false,
    });
    await expect(setup).rejects.toThrow(/could not be stored.*sign in again/s);
    expect(output()).not.toContain("codex mcp add");
  });

  it("does not call an existing config verified by a saved sign-in", async () => {
    const { io, output } = makeIo();
    const env = { WHOOP_CLIENT_ID: "existing-id", WHOOP_CLIENT_SECRET: "existing-secret" };
    const config = JSON.stringify({
      mcpServers: { whoop: { command: "node", args: [resolve("dist/index.js")], env } },
    });
    await runSetup(
      { client: "claude-desktop", configPath: "/fake/config.json", verify: true },
      {
        io,
        fs: makeFakeFs({ "/fake/config.json": config }).fs,
        authenticate: async () => "saved-token",
        fetchProfile: async () => ({}),
        loadTokens: async () => savedTokens,
      }
    );
    expect(output()).toContain("client ID and secret were not checked");
    expect(output()).not.toContain("Existing config verified");
  });

  it("--verify signs in at the redirect URI of the environment", async () => {
    vi.stubEnv("WHOOP_REDIRECT_URI", "http://localhost:4567/callback");
    const authenticate = vi.fn(async () => "token");
    await runSetup(verifyCodex as SetupOptions, {
      io: makeIo().io,
      authenticate,
      fetchProfile: async () => ({}),
      loadTokens: noTokens,
    });
    vi.unstubAllEnvs();
    expect(authenticate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        clientId: "id",
        clientSecret: "secret",
        redirectUri: "http://localhost:4567/callback",
      })
    );
  });

  it("falls back to WHOOP_CLIENT_ID/SECRET env vars when flags are absent", async () => {
    const { io, output } = makeIo();
    const fake = makeFakeFs();
    process.env.WHOOP_CLIENT_ID = "env-id";
    process.env.WHOOP_CLIENT_SECRET = "env-secret";
    const authenticate = vi.fn(async () => "access-token-from-env");
    const fetchProfile = vi.fn(async () => ({ user_id: 99 }));

    await runSetup(
      { client: "claude-code", verify: true },
      { io, fs: fake.fs, authenticate, fetchProfile, loadTokens: noTokens }
    );

    const credentials = { clientId: "env-id", clientSecret: "env-secret" };
    expect(authenticate).toHaveBeenCalledWith(expect.objectContaining(credentials));
    expect(fetchProfile).toHaveBeenCalledWith(
      "access-token-from-env",
      expect.objectContaining(credentials)
    );
    expect(output()).toContain("Using credentials from environment");
    expect(output()).toContain("Profile OK");
  });

  it("reuses existing Claude Desktop whoop config without rewriting (verify-only)", async () => {
    const { io, output } = makeIo();
    const existingConfig = JSON.stringify({
      mcpServers: {
        whoop: {
          command: "node",
          args: [resolve("dist/index.js")],
          env: { WHOOP_CLIENT_ID: "existing-id", WHOOP_CLIENT_SECRET: "existing-secret" },
        },
      },
    });
    const fake = makeFakeFs({ "/fake/config.json": existingConfig });
    const authenticate = vi.fn(async ({ onAccepted }: OAuthConfig) => {
      onAccepted?.();
      return "tok-existing";
    });
    const fetchProfile = vi.fn(async () => ({ user_id: 7 }));

    await runSetup(
      { client: "claude-desktop", configPath: "/fake/config.json", verify: true },
      { io, fs: fake.fs, authenticate, fetchProfile, loadTokens: noTokens }
    );

    // Existing config is unchanged
    expect(fake.files.get("/fake/config.json")).toBe(existingConfig);
    // No backup created (we didn't rewrite)
    expect(fake.files.has("/fake/config.json.bak")).toBe(false);
    // Used existing creds for verification
    expect(authenticate).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "existing-id", clientSecret: "existing-secret" })
    );
    expect(output()).toContain("Existing whoop entry found");
    expect(output()).toContain("Profile OK");
    expect(output()).toContain("Existing config verified");
    expect(output()).not.toContain("Claude Desktop config written");
  });

  it("reuses existing Claude Desktop whoop config without verification (no --verify)", async () => {
    const { io, output } = makeIo();
    const existingConfig = JSON.stringify({
      mcpServers: {
        whoop: {
          command: "node",
          args: [resolve("dist/index.js")],
          env: { WHOOP_CLIENT_ID: "existing-id", WHOOP_CLIENT_SECRET: "existing-secret" },
        },
      },
    });
    const fake = makeFakeFs({ "/fake/config.json": existingConfig });
    const authenticate = vi.fn(async () => "tok");
    const fetchProfile = vi.fn(async () => ({ user_id: 7 }));

    await runSetup(
      { client: "claude-desktop", configPath: "/fake/config.json" },
      { io, fs: fake.fs, authenticate, fetchProfile, loadTokens: noTokens }
    );

    expect(fake.files.get("/fake/config.json")).toBe(existingConfig);
    expect(authenticate).not.toHaveBeenCalled();
    expect(fetchProfile).not.toHaveBeenCalled();
    expect(output()).toContain("Existing whoop entry found");
    expect(output()).toContain("Re-run with --verify");
    expect(output()).not.toContain("Claude Desktop config written");
  });

  it("lets an entry of the npm package start this server and keeps its settings", async () => {
    const { io, output } = makeIo();
    const env = {
      WHOOP_CLIENT_ID: "existing-id",
      WHOOP_CLIENT_SECRET: "existing-secret",
      WHOOP_MCP_PRIVACY_MODE: "aggregate",
    };
    const github = { command: "x", args: [], env: {} };
    const old = JSON.stringify({
      mcpServers: { github, whoop: { command: "npx", args: ["-y", "whoop-ai-mcp"], env } },
    });
    const fake = makeFakeFs({ "/fake/config.json": old });

    await runSetup(
      { client: "claude-desktop", configPath: "/fake/config.json" },
      { io, fs: fake.fs }
    );

    expect(JSON.parse(fake.files.get("/fake/config.json")!)).toEqual({
      mcpServers: { github, whoop: { ...launchCommand(), env } },
    });
    expect(fake.files.get("/fake/config.json.bak")).toBe(old);
    expect(output()).toContain("starts another program");
    expect(output()).not.toContain("existing-secret");
  });

  const server = resolve("dist/index.js");
  it.each([
    ["the npm package", { command: "npx.cmd", args: ["--yes", "whoop-ai-mcp@0.7.0"] }],
    ["another command of this server", { command: "node", args: [server, "doctor"] }],
    ["Node without a script", { command: "node", args: [] }],
  ])("corrects an entry that starts %s", async (_what, launch) => {
    const env = { WHOOP_CLIENT_ID: "id", WHOOP_CLIENT_SECRET: "s" };
    const config = JSON.stringify({ mcpServers: { whoop: { ...launch, env } } });
    const fake = makeFakeFs({ "/fake/config.json": config });
    await runSetup(
      { client: "claude-desktop", configPath: "/fake/config.json" },
      { io: makeIo().io, fs: fake.fs }
    );
    expect(JSON.parse(fake.files.get("/fake/config.json")!)).toEqual({
      mcpServers: { whoop: { ...launchCommand(), env } },
    });
  });

  // What these do before the server starts, if they start it, is not visible in the entry.
  it.each([
    ["another program", { command: "python", args: [server] }],
    ["a script of the system", { command: "cmd", args: ["/c", "whoop.cmd"] }],
    ["a container", { command: "docker", args: ["run", "-e", "WHOOP_MCP_PRIVACY_MODE", "whoop"] }],
    ["another package", { command: "npx", args: ["-y", "whoop-ai-mcp", "--import", "x.js"] }],
    ["another program of Node", { command: "node", args: ["other.js"] }],
    ["another script of Node, given this server", { command: "node", args: ["other.js", server] }],
    ["a module loaded first", { command: "node", args: ["--import", "/x.js", server] }],
    ["an unnamed env file", { command: "node", args: ["--env-file"] }],
    ["an env file behind the script", { command: "node", args: [server, "--env-file", "/x"] }],
    ["an env file of an unknown folder", { command: "node", args: ["--env-file", ".env", server] }],
    ["an env file that is not there", { command: "node", args: ["--env-file=/none", server] }],
    ["no program", { url: "https://whoop.example/mcp" }],
  ])(
    "refuses to change an entry with %s, whose restrictions it cannot see",
    async (_what, launch) => {
      const env = { WHOOP_CLIENT_ID: "id", WHOOP_CLIENT_SECRET: "s3cret" };
      const config = JSON.stringify({ mcpServers: { whoop: { ...launch, env } } });
      // The file is there, in the folder of setup and perhaps not in that of the client
      const seed = { "/fake/config.json": config, ".env": "WHOOP_MCP_PRIVACY_MODE=aggregate" };
      const { files, fs } = makeFakeFs(seed);
      const authenticate = vi.fn();
      const setup = runSetup(
        { client: "claude-desktop", configPath: "/fake/config.json", clientId: "n", verify: true },
        { io: makeIo().io, fs, authenticate }
      );
      await expect(setup).rejects.toThrow(/cannot tell what the whoop entry .*Nothing was changed/);
      await expect(setup).rejects.not.toThrow(/s3cret/);
      expect([...files]).toEqual(Object.entries(seed));
      expect(authenticate).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["the full path of Node", { command: process.execPath, args: [server] }],
    ["Node of Windows", { command: "C:\\Program Files\\nodejs\\node.exe", args: [server] }],
    ["an optional env file", { command: "node", args: ["--env-file-if-exists", "/none", server] }],
  ])("leaves an entry alone that starts this server with %s", async (_what, launch) => {
    const env = { WHOOP_CLIENT_ID: "id", WHOOP_CLIENT_SECRET: "s" };
    const config = JSON.stringify({ mcpServers: { whoop: { ...launch, env } } });
    const fake = makeFakeFs({ "/fake/config.json": config });
    await runSetup(
      { client: "claude-desktop", configPath: "/fake/config.json" },
      { io: makeIo().io, fs: fake.fs }
    );
    expect(fake.files.get("/fake/config.json")).toBe(config);
  });

  it.each(["claude-desktop", "claude-code"] as const)(
    "gives %s the redirect URI that it was run with",
    async (client) => {
      vi.stubEnv("WHOOP_REDIRECT_URI", "http://localhost:4000/callback");
      const { io, output } = makeIo();
      const fake = makeFakeFs();
      await runSetup(
        { clientId: "id", clientSecret: "s", client, configPath: "/fake/config.json" },
        { io, fs: fake.fs }
      );
      vi.unstubAllEnvs();
      expect((fake.files.get("/fake/config.json") ?? "") + output()).toContain(
        "http://localhost:4000/callback"
      );
    }
  );

  it("--verify signs in at the redirect URI of the existing config", async () => {
    const { io } = makeIo();
    const env = {
      WHOOP_CLIENT_ID: "existing-id",
      WHOOP_CLIENT_SECRET: "existing-secret",
      WHOOP_REDIRECT_URI: "http://localhost:4000/callback",
    };
    const config = JSON.stringify({ mcpServers: { whoop: { ...launchCommand(), env } } });
    const authenticate = vi.fn(async () => "token");
    await runSetup(
      { client: "claude-desktop", configPath: "/fake/config.json", verify: true },
      {
        io,
        fs: makeFakeFs({ "/fake/config.json": config }).fs,
        authenticate,
        fetchProfile: async () => ({}),
        loadTokens: noTokens,
      }
    );
    expect(authenticate).toHaveBeenCalledWith(
      expect.objectContaining({ redirectUri: "http://localhost:4000/callback" })
    );
  });

  it("explicit --client-id flag forces rewrite even when existing whoop entry is present", async () => {
    const { io, output } = makeIo();
    const existingConfig = JSON.stringify({
      mcpServers: {
        whoop: {
          command: "npx",
          args: ["-y", "whoop-ai-mcp"],
          env: { WHOOP_CLIENT_ID: "old-id", WHOOP_CLIENT_SECRET: "old-secret" },
        },
      },
    });
    const fake = makeFakeFs({ "/fake/config.json": existingConfig });

    await runSetup(
      {
        client: "claude-desktop",
        configPath: "/fake/config.json",
        clientId: "new-id",
        clientSecret: "new-secret",
      },
      { io, fs: fake.fs }
    );

    // Config rewritten with new creds
    const written = JSON.parse(fake.files.get("/fake/config.json") ?? "{}") as {
      mcpServers: { whoop: { env: { WHOOP_CLIENT_ID: string } } };
    };
    expect(written.mcpServers.whoop.env.WHOOP_CLIENT_ID).toBe("new-id");
    expect(fake.files.get("/fake/config.json.bak")).toBe(existingConfig);
    expect(output()).toContain("Claude Desktop config written");
    expect(output()).not.toContain("Existing whoop entry found");
  });

  it("--verify surfaces a clear error if authenticate fails", async () => {
    const { io } = makeIo();
    const fake = makeFakeFs();
    const authenticate = vi.fn(async () => {
      throw new Error("invalid_grant");
    });
    const fetchProfile = vi.fn();

    await expect(
      runSetup(
        {
          clientId: "id",
          clientSecret: "wrong",
          client: "claude-code",
          verify: true,
        },
        { io, fs: fake.fs, authenticate, fetchProfile, loadTokens: noTokens }
      )
    ).rejects.toThrow(/Verification failed during OAuth.*invalid_grant/);

    expect(fetchProfile).not.toHaveBeenCalled();
  });

  it("--verify surfaces a clear error if fetchProfile fails", async () => {
    const { io } = makeIo();
    const fake = makeFakeFs();
    const authenticate = vi.fn(async () => "tok");
    const fetchProfile = vi.fn(async () => {
      throw new Error("401 Unauthorized");
    });

    await expect(
      runSetup(
        {
          clientId: "id",
          clientSecret: "s",
          client: "claude-code",
          verify: true,
        },
        { io, fs: fake.fs, authenticate, fetchProfile, loadTokens: noTokens }
      )
    ).rejects.toThrow(/Verification failed fetching profile.*401/);
  });

  it("rejects an empty client id", async () => {
    const { io } = makeIo();
    const fake = makeFakeFs();
    await expect(
      runSetup({ clientId: "   ", clientSecret: "s", client: "claude-code" }, { io, fs: fake.fs })
    ).rejects.toThrow(/WHOOP_CLIENT_ID is required/);
  });
});

describe("runSetup keeps what private data a client may see", () => {
  const CREDENTIALS = { WHOOP_CLIENT_ID: "id", WHOOP_CLIENT_SECRET: "s3cret" };
  const RESTRICTED = { WHOOP_MCP_PRIVACY_MODE: "aggregate", WHOOP_MCP_DISABLE_RESOURCES: "1" };
  const CONFIG = "/fake/config.json";
  const desktop = { client: "claude-desktop", configPath: CONFIG } as const;

  beforeEach(() => {
    for (const name of Object.keys({ ...CREDENTIALS, ...RESTRICTED })) delete process.env[name];
  });

  function configOf(entry: object): string {
    return JSON.stringify({ mcpServers: { whoop: { ...launchCommand(), ...entry } } });
  }

  function entryIn(files: Map<string, string>): { args: string[]; env: Record<string, string> } {
    const config = JSON.parse(files.get(CONFIG)!) as {
      mcpServers: { whoop: { args: string[]; env: Record<string, string> } };
    };
    return config.mcpServers.whoop;
  }

  /** What the server says of itself, started with nothing but this environment. */
  async function serverWith(env: Record<string, string>): Promise<Record<string, unknown>> {
    let text = "";
    await runDoctor(["--json"], {
      env,
      nodeVersion: process.versions.node,
      platform: "linux",
      inspectToken: async () => ({
        exists: true,
        regular: true,
        mode: 0o600,
        directoryMode: 0o700,
      }),
      write: (part) => (text += part),
    });
    return JSON.parse(text) as Record<string, unknown>;
  }

  it("in Claude Desktop: the server started from the file alone is restricted", async () => {
    Object.assign(process.env, RESTRICTED);
    const { files, fs } = makeFakeFs();
    const { io, output } = makeIo();

    await runSetup({ ...desktop, clientId: "id", clientSecret: "s3cret" }, { io, fs });

    expect(await serverWith(entryIn(files).env)).toMatchObject({
      ready: true,
      privacy_mode: "aggregate",
      resources: "off",
    });
    expect(output()).toContain("privacy mode aggregate, resources off");
  });

  it.each(["claude-code", "codex", "copilot"] as const)("in the command for %s", async (client) => {
    Object.assign(process.env, RESTRICTED);
    const { io, output } = makeIo();

    await runSetup({ client, clientId: "id", clientSecret: "s3cret" }, { io });

    expect(output()).toMatch(/WHOOP_MCP_PRIVACY_MODE\W+aggregate/);
    expect(output()).toMatch(/WHOOP_MCP_DISABLE_RESOURCES\W+1/);
  });

  it("says what a client without restrictions will see", async () => {
    const { io, output } = makeIo();
    await runSetup({ client: "codex", clientId: "id", clientSecret: "s3cret" }, { io });
    expect(output()).toContain("privacy mode standard, resources on");
  });

  it("when new credentials replace those of an entry", async () => {
    const env = {
      ...CREDENTIALS,
      ...RESTRICTED,
      WHOOP_REDIRECT_URI: "http://localhost:4000/callback",
    };
    const { files, fs } = makeFakeFs({ [CONFIG]: configOf({ env }) });

    await runSetup({ ...desktop, clientId: "new", clientSecret: "newer" }, { io: makeIo().io, fs });

    expect(entryIn(files).env).toEqual({
      ...env,
      WHOOP_CLIENT_ID: "new",
      WHOOP_CLIENT_SECRET: "newer",
    });
  });

  it("adds them to an entry that starts this server, and names what changes", async () => {
    Object.assign(process.env, RESTRICTED);
    const before = configOf({ env: CREDENTIALS });
    const { files, fs } = makeFakeFs({ [CONFIG]: before });
    const { io, output } = makeIo();

    await runSetup(desktop, { io, fs });

    expect(entryIn(files).env).toEqual({ ...CREDENTIALS, ...RESTRICTED });
    expect(files.get(`${CONFIG}.bak`)).toBe(before);
    expect(output()).toContain(
      "Settings that change: WHOOP_MCP_PRIVACY_MODE, WHOOP_MCP_DISABLE_RESOURCES."
    );
    expect(output()).not.toContain("s3cret");
  });

  it("never loosens an entry, whatever this shell says", async () => {
    Object.assign(process.env, {
      WHOOP_MCP_PRIVACY_MODE: "standard",
      WHOOP_MCP_DISABLE_RESOURCES: "0",
    });
    const before = configOf({ env: { ...CREDENTIALS, ...RESTRICTED } });
    const { files, fs } = makeFakeFs({ [CONFIG]: before });

    await runSetup(desktop, { io: makeIo().io, fs });

    expect(files.get(CONFIG)).toBe(before);
  });

  const file = "/private/.env.local";
  it.each([
    ["this server", [`--env-file=${file}`], launchCommand().args],
    ["this server", ["--env-file", file], launchCommand().args],
    ["this server", [`--env-file-if-exists=${file}`], launchCommand().args],
    ["this server", ["--env-file-if-exists", file], launchCommand().args],
    ["nothing", ["--env-file", file], []],
    ["its doctor", [`--env-file=${file}`], [...launchCommand().args, "doctor"]],
  ])("of an env file in an entry that starts %s with %j", async (_what, option, start) => {
    const text = [
      "WHOOP_CLIENT_ID=id",
      "WHOOP_CLIENT_SECRET=s3cret",
      "WHOOP_MCP_PRIVACY_MODE=aggregate",
    ].join("\n");
    const entry = { args: [...option, ...start], env: {} };
    const { files, fs } = makeFakeFs({ [CONFIG]: configOf(entry), [file]: text });
    const { io, output } = makeIo();

    await runSetup(desktop, { io, fs });

    expect(output()).toContain("privacy mode aggregate, resources off");
    expect(entryIn(files)).toEqual({
      ...launchCommand(),
      args: [...option, ...launchCommand().args],
      env: {},
    });
  });

  it.each([
    { WHOOP_MCP_PRIVACY_MODE: "agregate" },
    { WHOOP_MCP_DISABLE_RESOURCES: "yes please" },
    { WHOOP_REDIRECT_URI: "http://localhost:3000/other" },
    { CALLBACK_TIMEOUT_MS: "5m" },
  ])("refuses %j before it writes anything", async (setting) => {
    Object.assign(process.env, setting);
    const { files, fs } = makeFakeFs();

    await expect(
      runSetup({ ...desktop, clientId: "id", clientSecret: "s3cret" }, { io: makeIo().io, fs })
    ).rejects.toThrow(`Invalid ${Object.keys(setting)[0]}`);
    expect(files.size).toBe(0);
  });

  it("--verify signs in with the settings that the client gets", async () => {
    const env = { ...CREDENTIALS, CALLBACK_TIMEOUT_MS: "900000" };
    const { fs } = makeFakeFs({ [CONFIG]: configOf({ env }) });
    const authenticate = vi.fn(async () => {
      expect(process.env.CALLBACK_TIMEOUT_MS).toBe("900000");
      return "token";
    });

    await runSetup(
      { ...desktop, verify: true },
      { io: makeIo().io, fs, authenticate, fetchProfile: async () => ({}), loadTokens: noTokens }
    );

    expect(authenticate).toHaveBeenCalledOnce();
  });

  it("--verify prints nothing of the profile", async () => {
    const profile = {
      user_id: 424242,
      email: "invented.person@example.com",
      first_name: "Invented",
      last_name: "Person",
    };
    const { io, output } = makeIo();

    await runSetup(
      { client: "codex", clientId: "id", clientSecret: "s3cret", verify: true },
      {
        io,
        authenticate: async () => "token",
        fetchProfile: async () => profile,
        loadTokens: noTokens,
      }
    );

    expect(output()).toContain("Profile OK");
    for (const value of Object.values(profile)) expect(output()).not.toContain(String(value));
  });
});

// ---------------------------------------------------------------------------
// runSetup — interactive prompts (fake PassThrough stdin / capture stdout)
// ---------------------------------------------------------------------------

describe("runSetup — interactive prompts", () => {
  it("prompts for client id, secret, and target when no flags are passed", async () => {
    const { PassThrough } = await import("node:stream");
    const input = new PassThrough();
    let captured = "";
    const output: NodeJS.WritableStream = {
      write: (chunk: string | Uint8Array): boolean => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        captured += text;
        // Feed the next answer as each prompt appears in output. This avoids
        // a race where readline may not pick up data buffered before it
        // attached its 'data' listener.
        if (text.includes("WHOOP Client ID")) input.write("my-id\n");
        else if (text.includes("WHOOP Client Secret")) input.write("my-secret\n");
        else if (text.includes("Target client")) input.write("claude-code\n");
        return true;
      },
    } as unknown as NodeJS.WritableStream;

    const fake = makeFakeFs();
    await runSetup({}, { io: { input, output }, fs: fake.fs });

    expect(captured).toContain("WHOOP Client ID");
    expect(captured).toContain("WHOOP Client Secret");
    expect(captured).toContain("Target client");
    expect(captured).toContain("claude mcp add whoop");
    expect(captured).toContain("WHOOP_CLIENT_ID='my-id'");
    expect(captured).toContain("WHOOP_CLIENT_SECRET='my-secret'");
  });

  it("defaults to claude-desktop when the user accepts the empty target prompt", async () => {
    const { PassThrough } = await import("node:stream");
    const input = new PassThrough();
    let captured = "";
    const output: NodeJS.WritableStream = {
      write: (chunk: string | Uint8Array): boolean => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        captured += text;
        if (text.includes("Target client")) input.write("\n");
        return true;
      },
    } as unknown as NodeJS.WritableStream;
    const fake = makeFakeFs();

    await runSetup(
      {
        clientId: "id",
        clientSecret: "s",
        configPath: "/fake/config.json",
      },
      { io: { input, output }, fs: fake.fs }
    );

    expect(fake.files.get("/fake/config.json")).toBeDefined();
    expect(captured).toContain("Claude Desktop config written");
  });

  it("rejects an unknown target value typed at the prompt", async () => {
    const { PassThrough } = await import("node:stream");
    const input = new PassThrough();
    const output: NodeJS.WritableStream = {
      write: (chunk: string | Uint8Array): boolean => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        if (text.includes("Target client")) input.write("bogus\n");
        return true;
      },
    } as unknown as NodeJS.WritableStream;
    const fake = makeFakeFs();

    await expect(
      runSetup({ clientId: "id", clientSecret: "s" }, { io: { input, output }, fs: fake.fs })
    ).rejects.toThrow(/Invalid client target/);
  });
});

// ---------------------------------------------------------------------------
// runSetup — masked-secret raw-mode path
// ---------------------------------------------------------------------------

describe("runSetup — masked-secret prompt", () => {
  /**
   * Build a fake TTY stdin that supports setRawMode + emits chunks of typed
   * keystrokes via the EventEmitter 'data' event. Mirrors the surface
   * `promptSecret` actually consumes.
   */
  function makeFakeTtyStdin(chunks: readonly string[]): {
    input: NodeJS.ReadableStream;
    rawModeCalls: boolean[];
  } {
    const listeners: Array<(chunk: string) => void> = [];
    const rawModeCalls: boolean[] = [];
    const stdin = {
      isTTY: true,
      setRawMode(value: boolean): void {
        rawModeCalls.push(value);
      },
      resume(): void {
        // Emit all chunks asynchronously after consumer is ready.
        setImmediate(() => {
          for (const chunk of chunks) {
            for (const fn of listeners) fn(chunk);
          }
        });
      },
      pause(): void {
        // no-op
      },
      setEncoding(): void {
        // no-op
      },
      on(event: string, fn: (chunk: string) => void): unknown {
        if (event === "data") listeners.push(fn);
        return stdin;
      },
      removeListener(event: string, fn: (chunk: string) => void): unknown {
        if (event === "data") {
          const idx = listeners.indexOf(fn);
          if (idx !== -1) listeners.splice(idx, 1);
        }
        return stdin;
      },
    };
    return { input: stdin as unknown as NodeJS.ReadableStream, rawModeCalls };
  }

  it("masks input characters as asterisks and returns the typed secret", async () => {
    const { PassThrough } = await import("node:stream");

    let captured = "";
    const output: NodeJS.WritableStream = {
      write: (chunk: string | Uint8Array): boolean => {
        captured += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    } as unknown as NodeJS.WritableStream;

    // Sequence: type "abXc", press backspace once (deleting "c"), type "9", Enter
    const { input: secretInput, rawModeCalls } = makeFakeTtyStdin([
      "ab",
      "X",
      "c",
      "\x7f", // DEL / backspace
      "9",
      "\n",
    ]);

    // We need a *separate* readable for the non-secret prompts (Target client),
    // because the wizard creates a readline on the same input. Simplest: pass
    // clientId via flag so only the secret + target prompts run, and wire the
    // target via output side-effect on a PassThrough.
    const targetInput = new PassThrough();
    const fake = makeFakeFs();

    // Compose: chain the secret raw-mode stdin through, then switch to the
    // target PassThrough by re-wrapping. Simpler: use the same fake-TTY for
    // promptSecret and a *different* underlying readable for the target
    // prompt by routing through a duplex. But the wizard passes one input
    // per runSetup invocation. So instead, drive both via the fake-TTY:
    // the target prompt uses `createInterface` which reads via 'data'/'line'
    // events. Since our fake stdin's `on('data')` accepts listeners and we
    // can emit on demand, we'll feed "claude-code\n" after the secret resolves.
    const baseEmit = secretInput as unknown as { _emit?: () => void };
    void baseEmit; // unused — see below

    // We schedule the target answer by writing to output and detecting it.
    let targetSent = false;
    const composedOutput: NodeJS.WritableStream = {
      write: (chunk: string | Uint8Array): boolean => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        captured += text;
        if (!targetSent && text.includes("Target client")) {
          targetSent = true;
          targetInput.write("claude-code\n");
        }
        return true;
      },
    } as unknown as NodeJS.WritableStream;
    void composedOutput; // unused — kept for clarity

    // Since composing two inputs is awkward, take the simpler path: pass
    // `client: "claude-code"` so only the secret prompt runs interactively.
    await runSetup(
      { clientId: "id", client: "claude-code" },
      { io: { input: secretInput, output }, fs: fake.fs }
    );

    // Raw mode toggled on then off
    expect(rawModeCalls).toEqual([true, false]);
    // 4 typed chars + 1 deleted = "ab", "X", "9" (the "c" got backspaced).
    // Output should contain 4 asterisks (a/b/X/c), then a backspace-erase
    // sequence (\x08 \x08), then 1 more asterisk for "9".
    expect(captured).toMatch(/\*\*\*\*\x08 \x08\*/);
    // Final command should embed the resolved secret "abX9"
    expect(captured).toContain("WHOOP_CLIENT_SECRET='abX9'");
  });
});
