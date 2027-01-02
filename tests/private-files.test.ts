import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const TEMPORARY = "0b8f7f0e-3d1c-4c55-9a53-6f0b7d1f2a11.tmp";

/** Files with tokens, connections or settings of one person, as the code and the guides name them. */
const PRIVATE_FILES = [
  "whoop-usage-abc.json",
  "whoop-usage-abc.json.lock",
  `whoop-usage-abc.json.${TEMPORARY}`,
  "tokens.json",
  `tokens.json.${TEMPORARY}`,
  "connections.json",
  `connections.json.${TEMPORARY}`,
  ".whoop-mcp/tokens.json",
  ".env",
  ".env.local",
  ".env.production",
  "adapters/dot-bridge/.env.local",
  "adapters/dot-bridge/.env.production",
  "adapters/dot-bridge/bridge.config.local.json",
  "adapters/dot-bridge/.openai/hosting.json",
];

/** The .gitignore that covers a path; rules of this computer alone do not count. */
function ignoredBy(path: string): string {
  const { stdout } = spawnSync("git", ["check-ignore", "--no-index", "--verbose", path], {
    encoding: "utf-8",
  });
  const [source = "", , pattern = ""] = stdout.split("\t")[0]!.split(":");
  return source.endsWith(".gitignore") && !pattern.startsWith("!") ? source : "";
}

describe("private files", () => {
  it.each(PRIVATE_FILES)("%s stays out of Git", (path) => {
    expect(ignoredBy(path)).not.toBe("");
  });

  it.each([".env.example", "adapters/dot-bridge/.env.example"])("%s stays in Git", (path) => {
    expect(ignoredBy(path)).toBe("");
  });

  it("stay out of the image, in any folder", () => {
    const rules = readFileSync(".dockerignore", "utf-8").split(/\r?\n/);
    expect(rules).toEqual(
      expect.arrayContaining([
        "**/whoop-usage-*.json*",
        "**/tokens.json",
        "**/tokens.json.*.tmp",
        "**/connections.json",
        "**/connections.json.*.tmp",
        "**/.whoop-mcp/",
        "**/.env",
        "**/.env.*",
        "adapters/",
        "worklog/",
      ])
    );
  });
});
