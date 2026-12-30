import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // The bridge tests import node:sqlite. Node 22.12 still gates it behind a flag.
    ...(process.versions.node.startsWith("22.12.") ? { execArgv: ["--experimental-sqlite"] } : {}),
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [],
      thresholds: {
        lines: 70,
        functions: 70,
        branches: 70,
        statements: 70,
        "src/{api,auth}/**": { lines: 80, functions: 80, branches: 80, statements: 80 },
      },
    },
  },
});
