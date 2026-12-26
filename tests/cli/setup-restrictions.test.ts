/** What a client sees before and after `setup`: the server is started from the configuration itself. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { launchCommand } from "../../src/cli/config-generators.js";
import { runSetup } from "../../src/cli/setup.js";

const AGGREGATE_TOOLS = [
  "compare_periods",
  "get_baselines",
  "get_sleep_debt",
  "get_trend",
  "get_weekly_summary",
];

let home: string;
let config: string;
let envFile: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "whoop-setup-"));
  config = join(home, "claude_desktop_config.json");
  envFile = join(home, "whoop settings.env");
  await mkdir(join(home, ".whoop-mcp"));
  await writeFile(
    join(home, ".whoop-mcp", "tokens.json"),
    JSON.stringify({ access_token: "a", refresh_token: "r", expires_at: Date.now() + 3_600_000 })
  );
});
afterEach(() => rm(home, { recursive: true, maxRetries: 5 }));

interface Seen {
  tools: string[];
  resources: string[];
  prompts: string[];
}

/** Starts what the entry says, from the sources instead of the build, and asks it. */
async function askEntry(): Promise<Seen> {
  const { mcpServers } = JSON.parse(await readFile(config, "utf-8")) as {
    mcpServers: { whoop: { args: string[]; env: Record<string, string> } };
  };
  const { args, env } = mcpServers.whoop;
  const [built] = launchCommand().args;
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: args.flatMap((arg) => (arg === built ? ["--import", "tsx", "src/index.ts"] : [arg])),
      env: { ...env, HOME: home, USERPROFILE: home },
      stderr: "ignore",
    })
  );
  const offered = client.getServerCapabilities();
  const { tools } = await client.listTools();
  const { resources } = offered?.resources ? await client.listResources() : { resources: [] };
  const { prompts } = offered?.prompts ? await client.listPrompts() : { prompts: [] };
  await client.close();
  const names = (list: Array<{ name: string }>): string[] => list.map(({ name }) => name).sort();
  return { tools: names(tools), resources: names(resources), prompts: names(prompts) };
}

it.each([
  ["--env-file=", 1],
  ["--env-file", 2],
  ["--env-file-if-exists=", 1],
  ["--env-file-if-exists", 2],
])(
  "keeps a client to aggregates whose entry says so in a file named by %s",
  async (option, parts) => {
    await writeFile(
      envFile,
      "WHOOP_CLIENT_ID=id\nWHOOP_CLIENT_SECRET=s\nWHOOP_MCP_PRIVACY_MODE=aggregate\n"
    );
    const args = parts === 1 ? [`${option}${envFile}`] : [option, envFile];
    const whoop = { command: "node", args: [...args, ...launchCommand().args], env: {} };
    await writeFile(config, JSON.stringify({ mcpServers: { whoop } }));
    const before = await askEntry();
    expect(before).toMatchObject({ tools: AGGREGATE_TOOLS, resources: [] });

    const io = { input: process.stdin, output: { write: () => true } as never };
    const target = { client: "claude-desktop", configPath: config } as const;
    await runSetup(target, { io });
    expect(await askEntry()).toEqual(before);
    // New credentials write the entry anew
    await runSetup({ ...target, clientId: "new", clientSecret: "new" }, { io });
    expect(await askEntry()).toEqual(before);
  },
  30_000
);
