/** What the instructions for people and agents say of the code, compared with the code. */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { outputSchemas } from "../src/tools/output-contracts.js";

const { scripts, dependencies } = JSON.parse(readFileSync("package.json", "utf-8")) as {
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
};

describe.each(["CLAUDE.md", "CONTRIBUTING.md"])("%s", (file) => {
  const text = readFileSync(file, "utf-8");
  const all = (pattern: RegExp): string[] => [...text.matchAll(pattern)].map((match) => match[1]!);

  it("says each thing once", () => {
    const headings = all(/^(#{2,3} .+?)\r?$/gm);
    expect(headings.filter((heading, index) => headings.indexOf(heading) !== index)).toEqual([]);
  });

  it("names commands and files that exist", () => {
    expect(all(/npm run ([\w:]+)/g).filter((name) => !(name in scripts))).toEqual([]);
    const paths = all(/`((?:src|tests|docs|\.github)\/[\w./-]+)`/g);
    expect(paths.filter((path) => !existsSync(path))).toEqual([]);
  });

  it("names every runtime dependency", () => {
    const missing = Object.keys(dependencies).filter((name) => !text.includes(`\`${name}\``));
    expect(missing).toEqual([]);
  });
});

it("CLAUDE.md names every tool", () => {
  const text = readFileSync("CLAUDE.md", "utf-8");
  const tools = Object.keys(outputSchemas);
  expect(tools.filter((tool) => !text.includes(`\`${tool}\``))).toEqual([]);
  expect(text).toContain(`\`src/server.ts\`: ${tools.length} tool registrations`);
});
