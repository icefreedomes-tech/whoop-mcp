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

  it.each([
    [{}, "standard", "on"],
    [{ WHOOP_MCP_DISABLE_RESOURCES: "1" }, "standard", "off"],
    [{ WHOOP_MCP_DISABLE_RESOURCES: "true" }, "standard", "off"],
    [{ WHOOP_MCP_DISABLE_RESOURCES: "0" }, "standard", "on"],
    [{ WHOOP_MCP_PRIVACY_MODE: "aggregate" }, "aggregate", "off"],
  ])("tells which data %j opens", async (setting, privacy_mode, resources) => {
    expect(await reportOn({ ...http, ...setting })).toMatchObject({
      ready: true,
      privacy_mode,
      resources,
    });
  });
  it.each([
    { WHOOP_MCP_PRIVACY_MODE: "agregate" },
    { WHOOP_MCP_PRIVACY_MODE: "" },
    { WHOOP_MCP_DISABLE_RESOURCES: "yes please" },
  ])("finds the privacy setting %j that stops the server", async (setting) => {
    expect(await reportOn({ ...http, ...setting })).toMatchObject({
      ready: false,
      checks: { privacy_configuration: false },
    });
  });
  it("finds a word for the proxy that stops the server", async () => {
    expect(await reportOn({ ...http, MCP_TRUST_PROXY: "true" })).toMatchObject({ ready: true });
    expect(await reportOn({ ...http, MCP_TRUST_PROXY: "nope" })).toMatchObject({
      ready: false,
      checks: { transport_configuration: false },
    });
  });
  it("names secrets that are short, with which the server starts all the same", async () => {
    const long = "s".repeat(32);
    expect(await reportOn({ ...http, MCP_AUTH_TOKEN: long })).toMatchObject({ short_secrets: [] });
    const report = await reportOn({ ...http, MCP_AUTH_TOKEN: long, MCP_JWT_SECRET: "tiny-key" });
    expect(report).toMatchObject({ ready: true, short_secrets: ["MCP_JWT_SECRET"] });
    expect(JSON.stringify(report)).not.toContain("tiny-key");

    const deps = dependencies({ env: { ...http, MCP_AUTH_TOKEN: "tiny-key" } });
    await runDoctor([], deps);
    expect(vi.mocked(deps.write).mock.calls[0]![0]).toContain(
      "MCP_AUTH_TOKEN has fewer than 32 characters. Use a long random one."
    );
  });
  it.each([
    { WHOOP_REDIRECT_URI: "http://localhost:3000/other" },
    { WHOOP_REDIRECT_URI: "localhost:3000/callback" },
    { CALLBACK_TIMEOUT_MS: "5m" },
    { CALLBACK_TIMEOUT_MS: "0" },
    { CALLBACK_TIMEOUT_MS: "1e6" },
    { CALLBACK_TIMEOUT_MS: "99999999999" },
  ])("finds the sign-in setting %j that stops the server", async (setting) => {
    const empty = Object.fromEntries(Object.keys(setting).map((name) => [name, ""]));
    const checks = await checksWith({ env: { ...http, ...empty } });
    expect(checks).toMatchObject({ sign_in_configuration: true });
    expect(await reportOn({ ...http, ...setting })).toMatchObject({
      ready: false,
      checks: { sign_in_configuration: false },
    });
  });

  const connector = {
    ...http,
    MCP_CONNECTOR_PASSWORD: "a-long-test-password",
    PUBLIC_URL: "https://whoop.example",
    ALLOWED_REDIRECT_URIS: "https://claude.ai/api/mcp/auth_callback",
  };
  async function reportOn(env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
    const deps = dependencies({ env });
    const code = await runDoctor(["--json"], deps);
    const report = JSON.parse(vi.mocked(deps.write).mock.calls[0]![0]) as Record<string, unknown>;
    expect(code).toBe(report.ready ? 0 : 1);
    return report;
  }
  it("accepts the connector settings with which the server starts", async () => {
    expect(await reportOn(connector)).toMatchObject({ ready: true, connector: "on" });
  });
  it.each([
    { MCP_CONNECTOR_PASSWORD: "too-short" },
    { PUBLIC_URL: "http://whoop.example" },
    { PUBLIC_URL: "whoop.example" },
    { PUBLIC_URL: "https://whoop.example/?a=1" },
    { ALLOWED_REDIRECT_URIS: "claude.ai/callback" },
    { MCP_OAUTH_CLIENT_ID: "whoop-device" },
    { MCP_DYNAMIC_CLIENTS: "nope" },
    { MCP_DEVICE_AUTH: "nope" },
  ])("finds the connector setting %j that stops the server", async (setting) => {
    const report = await reportOn({ ...connector, ...setting });
    expect(report).toMatchObject({
      ready: false,
      checks: { transport_configuration: true, connector_configuration: false },
      connector: "invalid",
    });
    expect(JSON.stringify(report)).not.toContain(Object.values(setting)[0]);
  });
  it.each([
    ["a setting is missing", { ...connector, PUBLIC_URL: "" }],
    ["there is no HTTP transport", { ...connector, MCP_TRANSPORT: "stdio", PUBLIC_URL: "x" }],
  ])("says that the connector is off while %s, as the server has it", async (_why, env) => {
    expect(await reportOn(env)).toMatchObject({ ready: true, connector: "off" });
  });
});
