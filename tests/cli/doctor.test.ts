import { readFileSync } from "node:fs";
import { describe, it, expect, vi, afterEach } from "vitest";
import { runDoctor, type DoctorDependencies } from "../../src/cli/doctor.js";

function dependencies(overrides: Partial<DoctorDependencies> = {}): DoctorDependencies {
  return {
    env: { WHOOP_CLIENT_ID: "private-id", WHOOP_CLIENT_SECRET: "private-secret" },
    nodeVersion: "22.12.0",
    platform: "darwin",
    inspectToken: vi
      .fn()
      .mockResolvedValue({ exists: true, regular: true, mode: 0o600, directoryMode: 0o700 }),
    write: vi.fn(),
    ...overrides,
  };
}
afterEach(() => vi.unstubAllGlobals());
describe("doctor", () => {
  it("reports local readiness without network requests or secrets", async () => {
    const fetch = vi.fn(() => {
      throw new Error("Unexpected network");
    });
    vi.stubGlobal("fetch", fetch);
    const deps = dependencies();
    expect(await runDoctor(["--json"], deps)).toBe(0);
    const text = vi.mocked(deps.write).mock.calls[0]![0];
    expect(JSON.parse(text)).toMatchObject({
      ready: true,
      scope_status: "unknown",
      token_validity: "unknown",
    });
    expect(text).not.toContain("private-id");
    expect(text).not.toContain("private-secret");
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    { nodeVersion: "18.0.0" },
    { env: {} },
    { env: { WHOOP_CLIENT_ID: "x", WHOOP_CLIENT_SECRET: "y", MCP_TRANSPORT: "http" } },
    {
      inspectToken: vi
        .fn()
        .mockResolvedValue({ exists: false, regular: false, mode: 0, directoryMode: 0 }),
    },
    {
      inspectToken: vi
        .fn()
        .mockResolvedValue({ exists: true, regular: true, mode: 0o644, directoryMode: 0o700 }),
    },
    {
      inspectToken: vi
        .fn()
        .mockResolvedValue({ exists: true, regular: true, mode: 0o600, directoryMode: 0o755 }),
    },
    {
      inspectToken: vi
        .fn()
        .mockResolvedValue({ exists: true, regular: false, mode: 0o600, directoryMode: 0o700 }),
    },
    { platform: "win32" as const },
  ])("returns remediation status for unsafe local state %j", async (overrides) => {
    expect(await runDoctor([], dependencies(overrides))).toBe(1);
  });
  it("rejects unknown arguments without inspecting tokens", async () => {
    const deps = dependencies();
    expect(await runDoctor(["--verify"], deps)).toBe(2);
    expect(deps.inspectToken).not.toHaveBeenCalled();
  });
  it("sanitizes filesystem failures", async () => {
    const deps = dependencies({
      inspectToken: vi.fn().mockRejectedValue(new Error("/private/token/path")),
    });
    expect(await runDoctor(["--json"], deps)).toBe(1);
    expect(vi.mocked(deps.write).mock.calls[0]![0]).not.toContain("/private");
  });

  async function checksWith(overrides: Partial<DoctorDependencies>): Promise<unknown> {
    const deps = dependencies(overrides);
    await runDoctor(["--json"], deps);
    const report = JSON.parse(vi.mocked(deps.write).mock.calls[0]![0]) as { checks: unknown };
    return report.checks;
  }

  // When this list changes, isSupportedNode has to follow.
  it("knows the Node versions of package.json", () => {
    const { engines } = JSON.parse(readFileSync("package.json", "utf-8")) as {
      engines: { node: string };
    };
    expect(engines.node).toBe("^22.12.0 || ^24.0.0 || >=26.0.0");
  });
  it.each([
    ["20.19.0", false],
    ["22.11.0", false],
    ["22.12.0", true],
    ["23.5.0", false],
    ["24.0.0", true],
    ["25.1.0", false],
    ["26.0.0", true],
    ["27.3.1", true],
  ])("judges Node %s as package.json does: %s", async (nodeVersion, runtime) => {
    expect(await checksWith({ nodeVersion })).toMatchObject({ runtime });
  });

  // The server refuses each of these at its start.
  const http = {
    WHOOP_CLIENT_ID: "x",
    WHOOP_CLIENT_SECRET: "y",
    MCP_TRANSPORT: "http",
    MCP_AUTH_TOKEN: "t",
  };
  it.each([
    { MCP_PORT: "" },
    { MCP_PORT: "0x50" },
    { MCP_PORT: "1e3" },
    { PORT: "none" },
    { MCP_TRANSPORT: "websocket" },
    { MCP_AUTH_TOKEN: "" },
    { MCP_AUTH_TOKEN: "  " },
  ])("finds the transport setting %j that stops the server", async (setting) => {
    expect(await checksWith({ env: http })).toMatchObject({ transport_configuration: true });
    expect(await checksWith({ env: { ...http, ...setting } })).toMatchObject({
      transport_configuration: false,
    });
  });
  it.each([{ LOG_LEVEL: "verbose" }, { LOG_FORMAT: "yaml" }])(
    "finds the logging setting %j that stops the server",
    async (setting) => {
      expect(await checksWith({ env: http })).toMatchObject({ logging_configuration: true });
      expect(await checksWith({ env: { ...http, ...setting } })).toMatchObject({
        logging_configuration: false,
      });
    }
  );
});
