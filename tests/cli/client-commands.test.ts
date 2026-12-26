/** The commands that setup prints, run in the shell of this system: what does the client receive? */
import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  generateClaudeCodeCommand,
  generateCodexCommand,
  generateCopilotCommand,
} from "../../src/cli/config-generators.js";

const run = promisify(execFile);
const windows = process.platform === "win32";
const env = {
  WHOOP_CLIENT_ID: "id-123",
  WHOOP_CLIENT_SECRET: "it's a $ecret",
  WHOOP_REDIRECT_URI: "http://localhost:4000/callback",
};
const server = resolve("dist/index.js").replaceAll("\\", "/");
let folder: string;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "whoop clients "));
  const dump = join(folder, "dump.mjs");
  await writeFile(dump, "console.log(JSON.stringify(process.argv.slice(2)));");
  for (const client of ["claude", "codex", "code"]) {
    // On Windows npm installs a .ps1 for its programs, and VS Code brings a .cmd
    const [file, text] = !windows
      ? [client, `#!/bin/sh\nexec node "${dump}" "$@"\n`]
      : client === "code"
        ? ["code.cmd", `@echo off\r\nnode "${dump}" %*\r\n`]
        : [`${client}.ps1`, `& node "${dump}" $args\n`];
    await writeFile(join(folder, file), text);
    await chmod(join(folder, file), 0o755);
  }
});

afterAll(() => rm(folder, { recursive: true }));

/** What a client gets when a person pastes the command into a shell. */
async function received(command: string): Promise<string[]> {
  const script = join(folder, windows ? "paste.ps1" : "paste.sh");
  await writeFile(script, `${command}\n`);
  const path = `${folder}${delimiter}${process.env.PATH}`;
  const [shell, args] = windows
    ? ["powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script]]
    : ["sh", [script]];
  const { stdout } = await run(shell, args, { env: { ...process.env, PATH: path, Path: path } });
  return JSON.parse(stdout) as string[];
}

it.each([
  ["Claude Code", generateClaudeCodeCommand],
  ["Codex", generateCodexCommand],
])(
  "%s gets the settings as its own options and this server as the command",
  async (_client, generate) => {
    const settings = Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
    expect(await received(generate(env))).toEqual([
      ...["mcp", "add", "whoop"],
      ...settings,
      ...["--", "node", server],
    ]);
  },
  20_000
);

it("VS Code gets a definition that starts this server", async () => {
  const [flag, definition] = await received(generateCopilotCommand(env));
  expect(flag).toBe("--add-mcp");
  expect(JSON.parse(definition!)).toEqual({ name: "whoop", command: "node", args: [server], env });
}, 20_000);
