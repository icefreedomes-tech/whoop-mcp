/** The script that starts the container, run by a real shell with invented system commands. */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** Every CI system has one; on Windows only a shell such as Git Bash does. */
const hasShell = spawnSync("sh", ["-c", "exit 0"]).status === 0;

describe.skipIf(!hasShell)("docker-entrypoint.sh", () => {
  let commands: string;
  beforeEach(() => {
    commands = mkdtempSync(join(tmpdir(), "whoop-entrypoint-"));
  });
  afterEach(() => rmSync(commands, { recursive: true }));

  function command(name: string, body: string): void {
    const file = join(commands, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  }

  /** Start as this user id; what it would do to the system is printed instead. */
  function start(uid: number): { done: string[]; said: string[] } {
    command("id", `echo ${uid}`);
    for (const name of ["mkdir", "chown", "chmod", "su-exec"]) command(name, `echo "${name} $*"`);
    command("server", 'echo "server $* in $HOME"');
    // Set inside the shell: the sh of Git for Windows puts its own commands before a given PATH
    const invented = 'PATH="$(cd "$0" && pwd):$PATH"; export PATH; exec sh "$@"';
    const args = [commands, "docker-entrypoint.sh", "server", "--flag"];
    const run = spawnSync("sh", ["-c", invented, ...args], { encoding: "utf-8" });
    expect(run.status).toBe(0);
    return { done: run.stdout.trim().split("\n"), said: run.stderr.trim().split("\n") };
  }

  it("hands the token volume to node alone before it gives up root", () => {
    const { done, said } = start(0);
    expect(done).toEqual([
      "mkdir -p /home/node/.whoop-mcp",
      "chown -R node:node /home/node/.whoop-mcp",
      "chmod 700 /home/node/.whoop-mcp",
      "su-exec node server --flag",
    ]);
    expect(said).toHaveLength(1);
    expect(JSON.parse(said[0]!)).toMatchObject({
      level: "info",
      msg: "entrypoint: dropping root, running as node, tokens at /home/node/.whoop-mcp",
    });
  });

  it("starts the server at once when it is not root", () => {
    const { done, said } = start(1000);
    expect(done).toEqual(["server --flag in /home/node"]);
    expect(JSON.parse(said[0]!)).toMatchObject({
      level: "info",
      msg: "entrypoint: already unprivileged (uid 1000), tokens at /home/node/.whoop-mcp",
    });
  });
});
