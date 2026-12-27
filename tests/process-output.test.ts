/** What the program itself prints, as a real process: when it starts and when it ends with an error. */
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);

it.each([
  ["the server", [], "Fatal error"],
  ["the setup", ["setup", "--client", "password=s3cr3t"], "Setup failed"],
])(
  "hides a secret in the last words of %s",
  async (_name, args, expected) => {
    const failed = await run(process.execPath, ["--import", "tsx", "src/index.ts", ...args], {
      env: { ...process.env, MCP_TRANSPORT: "password=s3cr3t" },
    }).then(
      () => undefined,
      (error: { stderr: string }) => error
    );
    expect(failed?.stderr).toContain(expected);
    expect(failed?.stderr).toContain("[REDACTED]");
    expect(failed?.stderr).not.toContain("s3cr3t");
  },
  15_000
);

it("finds the stored tokens with doctor and judges who may read them", async () => {
  const home = await mkdtemp(join(tmpdir(), "whoop-doctor-"));
  await mkdir(join(home, ".whoop-mcp"), { mode: 0o700 });
  await writeFile(join(home, ".whoop-mcp", "tokens.json"), "{}", { mode: 0o600 });
  const args = ["--import", "tsx", "src/index.ts", "doctor", "--json"];
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const { stdout } = await run(process.execPath, args, { env }).catch(
    (error: { stdout: string }) => error
  );
  await rm(home, { recursive: true });
  expect(JSON.parse(stdout)).toMatchObject({
    // Windows has no such modes, and doctor does not vouch for its access lists
    checks: { private_token_file: process.platform !== "win32" },
  });
}, 15_000);

/** Every line of a start with stored tokens, until the server says that it runs. */
async function linesOfAStart(env: Record<string, string>): Promise<string[]> {
  const home = await mkdtemp(join(tmpdir(), "whoop-start-"));
  await mkdir(join(home, ".whoop-mcp"));
  await writeFile(
    join(home, ".whoop-mcp", "tokens.json"),
    JSON.stringify({ access_token: "a", refresh_token: "r", expires_at: Date.now() + 3_600_000 })
  );
  const server = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      WHOOP_CLIENT_ID: "id",
      WHOOP_CLIENT_SECRET: "key",
      LOG_LEVEL: "info",
      LOG_FORMAT: "json",
      ...env,
    },
  });
  let said = "";
  await new Promise<void>((resolve) => {
    server.on("exit", () => resolve());
    server.stderr.on("data", (chunk: Buffer) => {
      said += chunk.toString();
      if (/"transport":.*\n/.test(said)) resolve();
    });
  });
  const untilStarted = said; // on Linux the end below adds "shutting down"
  if (server.exitCode === null) {
    const ended = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await ended;
  }
  await rm(home, { recursive: true });
  return untilStarted.trim().split("\n");
}

// Railway takes a plain line on stderr for an error, so five of them hid the real ones.
it.each([
  ["stdio", {}],
  ["http", { MCP_AUTH_TOKEN: "an-invented-token-of-32-characters", MCP_PORT: "0" }],
])(
  "starts over %s without a line that reads as an error",
  async (transport, env) => {
    const lines = await linesOfAStart({ MCP_TRANSPORT: transport, ...env });
    const entries = lines.map((line) => {
      try {
        return JSON.parse(line) as { level: string; msg: string; transport?: string };
      } catch {
        return { level: "plain", msg: line, transport: undefined };
      }
    });
    expect(entries.filter(({ level }) => level !== "info")).toEqual([]);
    expect(entries.at(-1)).toMatchObject({ msg: "whoop mcp server started", transport });
  },
  15_000
);
