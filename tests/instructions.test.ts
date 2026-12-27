/** What the instructions for people and agents say of the code, compared with the code. */
import { existsSync, globSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { outputSchemas } from "../src/tools/output-contracts.js";

const { scripts, dependencies } = JSON.parse(readFileSync("package.json", "utf-8")) as {
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
};

describe.each(["CLAUDE.md", "CONTRIBUTING.md", ".github/copilot-instructions.md"])("%s", (file) => {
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

  it("names functions that exist", () => {
    const sources = globSync(["src/**/*.ts", "tests/**/*.ts"]);
    const code = sources.map((path) => readFileSync(path, "utf-8")).join("\n");
    const functions = all(/`([a-z]+[A-Z]\w*)(?:\(\))?`/g);
    const examples = ["camelCase"];
    const claimed = functions.filter((name) => !examples.includes(name));
    expect(claimed.filter((name) => !new RegExp(`\\b${name}\\b`).test(code))).toEqual([]);
  });

  it("names every runtime dependency", () => {
    const missing = Object.keys(dependencies).filter((name) => !text.includes(`\`${name}\``));
    expect(missing).toEqual([]);
  });
});

it("CLAUDE.md names every class that is not an error", () => {
  const rule = /^- Functional style.*$/m.exec(readFileSync("CLAUDE.md", "utf-8"))?.[0] ?? "";
  const classes = globSync("src/**/*.ts").flatMap((path) =>
    [...readFileSync(path, "utf-8").matchAll(/^(?:export )?class (\w+)\b(?! extends Error)/gm)].map(
      (match) => match[1]!
    )
  );
  expect(classes).not.toEqual([]);
  expect(classes.filter((name) => !rule.includes(`\`${name}\``))).toEqual([]);
});

it("CLAUDE.md names every tool", () => {
  const text = readFileSync("CLAUDE.md", "utf-8");
  const tools = Object.keys(outputSchemas);
  expect(tools.filter((tool) => !text.includes(`\`${tool}\``))).toEqual([]);
  expect(text).toContain(`\`src/server.ts\`: ${tools.length} tool registrations`);
});

it("agent-usage-instructions.md names every Copilot agent, and no others", () => {
  const text = readFileSync("agent-usage-instructions.md", "utf-8");
  const named = [...text.matchAll(/^\| \*\*.+?\*\* \| `@([\w-]+)`/gm)].map((match) => match[1]!);
  const files = globSync(".github/agents/*.agent.md").map((file) => basename(file, ".agent.md"));
  expect(named.sort()).toEqual(files.sort());
});

/** The repository is public, and so are its issues and every committed report. */
describe("agents that may find a vulnerability", () => {
  const agent = (name: string): string =>
    readFileSync(`.github/agents/${name}.agent.md`, "utf-8").replaceAll("\r\n", "\n");

  it("the security auditor opens no public issue and commits no open finding", () => {
    const text = agent("security-auditor");
    expect(text).not.toMatch(/gh (?:issue|label) /);
    expect(text).not.toMatch(/creates? (?:a )?GitHub issues?/i);
    expect(text).toContain("security-advisories");
    expect(text).toMatch(/never commit/i);
  });

  it.each(["code-reviewer", "review", "issue-orchestrator"])(
    "%s knows where security findings go",
    (name) => {
      expect(agent(name)).toMatch(/security findings? (?:never|goes|go)[^.]*private/i);
    }
  );
});

/** The heading as GitHub names it in a link. */
const anchor = (heading: string): string =>
  heading
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s/g, "-");

describe.each(["README.md", "SECURITY.md", "CONTRIBUTING.md", "adapters/dot-bridge/README.md"])(
  "links of %s",
  (file) => {
    const text = readFileSync(file, "utf-8");
    const targets = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!);

    it("lead to files and headings that exist", () => {
      const headings = [...text.matchAll(/^#+ (.+?)\r?$/gm)].map((match) => anchor(match[1]!));
      const broken = targets.filter((target) => {
        if (/^https?:/.test(target)) return false;
        if (target.startsWith("#")) return !headings.includes(target.slice(1));
        return !existsSync(join(dirname(file), target));
      });
      expect(broken).toEqual([]);
    });
  }
);

describe("README.md", () => {
  const text = readFileSync("README.md", "utf-8");
  const source = globSync("src/**/*.ts").map((file) => readFileSync(file, "utf-8"));

  it("names every tool, and says how many there are", () => {
    const tools = Object.keys(outputSchemas);
    expect(tools.filter((tool) => !text.includes(`| \`${tool}\` |`))).toEqual([]);
    expect(text).toContain(`## All ${tools.length} tools`);
  });

  it("names the settings of the server, and no others", () => {
    const setting = /\b(?:WHOOP|MCP|LOG|CALLBACK|PUBLIC|ALLOWED)_[A-Z_]+\b/g;
    const named = new Set(text.match(setting));
    const read = new Set(
      source.flatMap((code) => [...code.matchAll(/\benv\.([A-Z_]+)\b/g)].map((match) => match[1]!))
    );
    read.delete("APPDATA");
    expect([...read].filter((name) => name !== "PORT" && !named.has(name))).toEqual([]);
    expect([...named].filter((name) => !read.has(name))).toEqual([]);
  });

  it("has the headings to which the server sends people", () => {
    const sent = source.flatMap((code) =>
      [...code.matchAll(/icefreedomes-tech\/whoop-mcp#([\w-]+)/g)].map((match) => match[1]!)
    );
    expect(sent.length).toBeGreaterThan(0);
    const headings = [...text.matchAll(/^#+ (.+?)\r?$/gm)].map((match) => anchor(match[1]!));
    expect(sent.filter((name) => !headings.includes(name))).toEqual([]);
  });
});

it("keeps the governance guide and optional Probot checks in sync with CI", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const names = [...workflow.matchAll(/^    name: (.+?)\r?$/gm)].map((m) => m[1]!);
  const values = (key: string): string[] =>
    new RegExp(key + String.raw`: \[([^\]]+)\]`).exec(workflow)![1]!.split(", ");
  const matrix = values("os").flatMap((os) =>
    values("node-version").map((node) => names[0] + " (" + os + ", " + node + ")")
  );
  const expected = [...matrix, ...names.slice(1)].sort();
  const settings = readFileSync(".github/settings.yml", "utf8");
  const guide = readFileSync("docs/github-governance.md", "utf8")
    .split("Require status checks")[1]!
    .split("- Require branches")[0]!;
  expect([...guide.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort()).toEqual(expected);
  expect([...settings.matchAll(/- context: "([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(expected);
});
