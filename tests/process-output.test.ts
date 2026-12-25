/** What the program itself prints when it ends with an error, past the logger. */
import { execFile } from "node:child_process";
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
