/**
 * Tests for the entry point (src/index.ts).
 *
 * All dependencies are mocked - no real OAuth, no real fetch, no real filesystem.
 * Verifies env var validation, authentication wiring, client creation with
 * token refresh, MCP server creation, and stdio transport connection.
 */

import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WhoopNetworkError, WhoopTokenError } from "../src/api/errors.js";
import type { TokenFiles } from "../src/auth/token-store.js";
import { createConnectionStore } from "../src/transport/connections.js";

// ---------------------------------------------------------------------------
// Mocks - must be declared before importing the module under test
// ---------------------------------------------------------------------------

const mockAuthenticate = vi.fn<() => Promise<string>>();
const mockRefreshAccessToken = vi.fn();
const mockToOAuthTokens = vi.fn();

vi.mock("../src/auth/oauth.js", () => ({
  authenticate: (...args: unknown[]) =>
    mockAuthenticate(...(args as Parameters<typeof mockAuthenticate>)),
  refreshAccessToken: (...args: unknown[]) => mockRefreshAccessToken(...args),
  toOAuthTokens: (...args: unknown[]) => mockToOAuthTokens(...args),
}));

const mockLoadTokens = vi.fn();
const mockSaveTokens = vi.fn();
const mockLockTokens = vi.fn();

vi.mock("../src/auth/token-store.js", () => ({
  isTokenExpired: ({ expires_at }: { expires_at: number }) => expires_at <= Date.now(),
  openTokenFiles: (): TokenFiles => ({
    load: mockLoadTokens,
    stored: mockLoadTokens,
    save: mockSaveTokens,
    lock: mockLockTokens,
    markSent: async () => {},
    wasSent: async () => false,
    clearSent: async () => {},
  }),
}));

vi.mock("../src/api/request-budget.js", () => ({ requestBudget: () => async () => {} }));
const mockCreateWhoopClient = vi.fn();

vi.mock("../src/api/client.js", () => ({
  createWhoopClient: (...args: unknown[]) => mockCreateWhoopClient(...args),
}));

const mockConnect = vi.fn<() => Promise<void>>();
const mockCreateWhoopServer = vi.fn();

vi.mock("../src/server.js", () => ({
  createWhoopServer: (...args: unknown[]) => mockCreateWhoopServer(...args),
}));

const mockStdioTransportInstance = { _mock: true };
const MockStdioServerTransport = vi.fn();

vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: MockStdioServerTransport,
}));

const mockCreateHttpServer = vi.fn();
const mockHttpClose = vi.fn(() => Promise.resolve());

vi.mock("../src/transport/http.js", () => ({
  createHttpServer: (...args: unknown[]) => mockCreateHttpServer(...args),
}));

const mockOpenConnectionFile = vi.fn();

vi.mock("../src/transport/connections.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/transport/connections.js")>()),
  openConnectionFile: (...args: unknown[]) => mockOpenConnectionFile(...args),
}));

// ---------------------------------------------------------------------------
// Import the module under test - must be after mocks
// ---------------------------------------------------------------------------

// We dynamically import so vi.mock() hoists above the import.
// Note: ESM import() caches - every call returns the same module.
// This works because main() reads process.env at call time, not import time.
async function importMain(): Promise<{ main: () => Promise<void> }> {
  const mod = await import("../src/index.js");
  return mod;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Set up mocks for the happy path */
function setupHappyPath(): void {
  mockAuthenticate.mockResolvedValue("test-access-token");
  mockLockTokens.mockImplementation((work: () => Promise<unknown>) => work());
  const mockClient = { get: vi.fn() };
  mockCreateWhoopClient.mockReturnValue(mockClient);
  const mockServer = { connect: mockConnect };
  mockCreateWhoopServer.mockReturnValue({ server: mockServer });
  mockConnect.mockResolvedValue(undefined);
  MockStdioServerTransport.mockImplementation(
    class {
      _mock = true;
      constructor() {
        return mockStdioTransportInstance;
      }
    }
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("main() entry point", () => {
  const originalEnv = { ...process.env };
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetAllMocks();
    // Suppress console.error output during tests
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // Set required env vars by default
    process.env.WHOOP_CLIENT_ID = "test-client-id";
    process.env.WHOOP_CLIENT_SECRET = "test-client-secret";
    // Silence logger output during tests (existing tests still validate console.error)
    process.env.LOG_LEVEL = "error";
    // Reset transport-related env vars so tests start from a clean slate
    delete process.env.MCP_TRANSPORT;
    delete process.env.MCP_PORT;
    delete process.env.PORT;
    delete process.env.MCP_AUTH_TOKEN;
    delete process.env.MCP_HOST;
    delete process.env.MCP_ALLOWED_ORIGINS;
    delete process.env.LOG_FORMAT;
    delete process.env.WHOOP_MCP_PRIVACY_MODE;
  });

  afterEach(() => {
    // Restore env
    process.env = { ...originalEnv };
    consoleErrorSpy.mockRestore();
  });

  // -------------------------------------------------------------------------
  // Env var validation
  // -------------------------------------------------------------------------

  describe("environment variable validation", () => {
    it("validates privacy before authentication", async () => {
      process.env.WHOOP_MCP_PRIVACY_MODE = "raw";
      setupHappyPath();
      const { main } = await importMain();
      await expect(main()).rejects.toThrow();
      expect(mockAuthenticate).not.toHaveBeenCalled();
    });

    it.each([
      ["WHOOP_MCP_DISABLE_RESOURCES", "yes please"],
      ["WHOOP_REDIRECT_URI", "http://localhost:3000/other"],
      ["CALLBACK_TIMEOUT_MS", "5m"],
    ])("refuses %s=%s before authentication", async (name, value) => {
      process.env[name] = value;
      setupHappyPath();
      const { main } = await importMain();
      await expect(main()).rejects.toThrow(`Invalid ${name}`);
      expect(mockAuthenticate).not.toHaveBeenCalled();
    });

    it("takes empty sign-in settings for unset", async () => {
      process.env.WHOOP_REDIRECT_URI = "";
      process.env.CALLBACK_TIMEOUT_MS = "";
      setupHappyPath();
      const { main } = await importMain();
      await main();
      const [config] = mockAuthenticate.mock.calls[0]! as [{ redirectUri?: string }];
      expect(config.redirectUri).toBeUndefined();
    });

    it("passes disabled resources to the server", async () => {
      process.env.WHOOP_MCP_DISABLE_RESOURCES = "true";
      setupHappyPath();
      const { main } = await importMain();
      await main();
      expect(mockCreateWhoopServer).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ disableResources: true })
      );
    });

    it("passes aggregate privacy to the server", async () => {
      process.env.WHOOP_MCP_PRIVACY_MODE = "aggregate";
      setupHappyPath();
      const { main } = await importMain();
      await main();
      expect(mockCreateWhoopServer).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ privacyMode: "aggregate" })
      );
    });

    it("throws when WHOOP_CLIENT_ID is missing", async () => {
      delete process.env.WHOOP_CLIENT_ID;
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow("WHOOP_CLIENT_ID");
    });

    it("throws when WHOOP_CLIENT_ID is empty string", async () => {
      process.env.WHOOP_CLIENT_ID = "";
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow("WHOOP_CLIENT_ID");
    });

    it("throws when WHOOP_CLIENT_SECRET is missing", async () => {
      delete process.env.WHOOP_CLIENT_SECRET;
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow("WHOOP_CLIENT_SECRET");
    });

    it("throws when WHOOP_CLIENT_SECRET is empty string", async () => {
      process.env.WHOOP_CLIENT_SECRET = "";
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow("WHOOP_CLIENT_SECRET");
    });
  });

  // -------------------------------------------------------------------------
  // Authentication
  // -------------------------------------------------------------------------

  describe("authentication", () => {
    it("calls authenticate with client ID and secret from env", async () => {
      setupHappyPath();
      process.env.WHOOP_REDIRECT_URI = "https://whoop.example/callback";

      const { main } = await importMain();
      await main();

      expect(mockAuthenticate).toHaveBeenCalledOnce();
      expect(mockAuthenticate).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: "test-client-id",
          clientSecret: "test-client-secret",
          redirectUri: "https://whoop.example/callback",
        }),
        expect.objectContaining({
          keeper: expect.objectContaining({
            load: expect.any(Function),
            signIn: expect.any(Function),
          }),
        })
      );
    });

    it("propagates authentication errors", async () => {
      setupHappyPath();
      mockAuthenticate.mockRejectedValue(new Error("OAuth flow failed"));

      const { main } = await importMain();
      await expect(main()).rejects.toThrow("OAuth flow failed");
    });
  });

  describe("a WHOOP outage at startup", () => {
    const stored = {
      access_token: "last-known-access",
      refresh_token: "stored-refresh-token",
      expires_at: 0,
      token_type: "Bearer",
    };

    it.each([
      new WhoopNetworkError(new TypeError("fetch failed")),
      new WhoopTokenError("Token refresh failed (429)", "unavailable"),
      new WhoopTokenError("No tokens.lock can be made", "blocked"),
    ])("starts with the last known token after %s", async (outage) => {
      setupHappyPath();
      mockAuthenticate.mockRejectedValue(outage);
      mockLoadTokens.mockResolvedValue(stored);

      const { main } = await importMain();
      await main();

      // The first call gets a 401 and refreshes, by then WHOOP may be back.
      expect(mockCreateWhoopClient).toHaveBeenCalledWith(
        expect.objectContaining({ accessToken: "last-known-access" })
      );
    });

    it("does not start without any token", async () => {
      setupHappyPath();
      const outage = new WhoopNetworkError(new TypeError("fetch failed"));
      mockAuthenticate.mockRejectedValue(outage);
      mockLoadTokens.mockResolvedValue(null);

      const { main } = await importMain();
      await expect(main()).rejects.toBe(outage);
    });

    it("does not start with wrong client credentials", async () => {
      setupHappyPath();
      mockAuthenticate.mockRejectedValue(new WhoopTokenError("bad client", "misconfigured"));
      mockLoadTokens.mockResolvedValue(stored);

      const { main } = await importMain();
      await expect(main()).rejects.toThrow("bad client");
    });
  });

  // -------------------------------------------------------------------------
  // Client creation
  // -------------------------------------------------------------------------

  describe("WHOOP client creation", () => {
    it("creates a WHOOP client with the access token from authenticate", async () => {
      setupHappyPath();
      mockAuthenticate.mockResolvedValue("my-access-token-123");

      const { main } = await importMain();
      await main();

      expect(mockCreateWhoopClient).toHaveBeenCalledOnce();
      expect(mockCreateWhoopClient).toHaveBeenCalledWith(
        expect.objectContaining({
          accessToken: "my-access-token-123",
          reserveRequest: expect.any(Function),
        })
      );
    });

    it("provides an onTokenRefresh callback to the client", async () => {
      setupHappyPath();

      const { main } = await importMain();
      await main();

      const clientOptions = mockCreateWhoopClient.mock.calls[0][0] as {
        onTokenRefresh?: () => Promise<string>;
      };
      expect(clientOptions.onTokenRefresh).toBeTypeOf("function");
    });
  });

  // -------------------------------------------------------------------------
  // Token refresh callback
  // -------------------------------------------------------------------------

  describe("onTokenRefresh callback", () => {
    it("loads tokens, refreshes, saves, and returns new access token", async () => {
      setupHappyPath();

      const storedTokens = {
        access_token: "old-access",
        refresh_token: "stored-refresh-token",
        expires_at: Date.now() - 1000,
        token_type: "Bearer",
      };
      mockLoadTokens.mockResolvedValue(storedTokens);

      const refreshResponse = {
        access_token: "new-access-token",
        refresh_token: "new-refresh-token",
        expires_in: 3600,
        token_type: "Bearer",
        scope: "read:recovery",
      };
      mockRefreshAccessToken.mockResolvedValue(refreshResponse);

      const newTokens = {
        access_token: "new-access-token",
        refresh_token: "new-refresh-token",
        expires_at: Date.now() + 3_600_000,
        token_type: "Bearer",
      };
      mockToOAuthTokens.mockReturnValue(newTokens);
      mockSaveTokens.mockResolvedValue(undefined);

      const { main } = await importMain();
      await main();

      // Extract the onTokenRefresh callback
      const clientOptions = mockCreateWhoopClient.mock.calls[0][0] as {
        onTokenRefresh: (rejected: string) => Promise<string>;
      };
      const newAccessToken = await clientOptions.onTokenRefresh("old-access");

      expect(mockLockTokens).toHaveBeenCalledOnce();
      expect(mockLoadTokens).toHaveBeenCalled();
      expect(mockRefreshAccessToken).toHaveBeenCalledWith(
        "stored-refresh-token",
        expect.objectContaining({
          clientId: "test-client-id",
          clientSecret: "test-client-secret",
        })
      );
      expect(mockToOAuthTokens).toHaveBeenCalledWith(refreshResponse);
      expect(mockSaveTokens).toHaveBeenCalledWith(newTokens);
      expect(newAccessToken).toBe("new-access-token");
    });

    it("throws when no stored tokens are found", async () => {
      setupHappyPath();
      mockLoadTokens.mockResolvedValue(null);

      const { main } = await importMain();
      await main();

      const clientOptions = mockCreateWhoopClient.mock.calls[0][0] as {
        onTokenRefresh: (rejected: string) => Promise<string>;
      };
      await expect(clientOptions.onTokenRefresh("old")).rejects.toThrow(/no stored tokens/i);
    });

    it("refreshes with the newest token when the last one could not be stored", async () => {
      setupHappyPath();
      const tokens = (name: string): Record<string, unknown> => ({
        access_token: `access-${name}`,
        refresh_token: `refresh-${name}`,
        expires_at: 1_800_000_000_000,
        token_type: "Bearer",
      });
      let stored: unknown = tokens("stored");
      mockLoadTokens.mockImplementation(async () => stored);
      mockToOAuthTokens.mockReturnValueOnce(tokens("second")).mockReturnValueOnce(tokens("third"));
      mockSaveTokens
        .mockRejectedValueOnce(new Error("disk full"))
        .mockImplementation(async (newest: unknown) => {
          stored = newest;
        });

      const { main } = await importMain();
      await main();
      const { onTokenRefresh } = mockCreateWhoopClient.mock.calls[0][0] as {
        onTokenRefresh: (rejected: string) => Promise<string>;
      };

      expect(await onTokenRefresh("access-stored")).toBe("access-second");
      expect(await onTokenRefresh("access-second")).toBe("access-third");
      expect(mockRefreshAccessToken.mock.calls.map(([token]) => token as string)).toEqual([
        "refresh-stored",
        "refresh-second",
      ]);
      expect(mockSaveTokens).toHaveBeenLastCalledWith(tokens("third"));
    });

    it("stores waiting tokens before the server ends", async () => {
      setupHappyPath();
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "test-auth-token";
      const steps: string[] = [];
      let duringClose = (): Promise<unknown> => Promise.resolve();
      mockCreateHttpServer.mockResolvedValue({
        close: async () => {
          await duringClose();
          steps.push("closed");
        },
      });
      mockLoadTokens.mockResolvedValue({ access_token: "stored", refresh_token: "stored" });
      mockToOAuthTokens.mockReturnValue({ access_token: "new", refresh_token: "new" });
      const diskFull = new Error("disk full");
      mockSaveTokens.mockRejectedValueOnce(diskFull).mockImplementation(async () => {
        steps.push("stored");
      });
      const known = new Set(process.listeners("SIGTERM"));

      const { main } = await importMain();
      await main();
      const { onTokenRefresh } = mockCreateWhoopClient.mock.calls[0][0] as {
        onTokenRefresh: (rejected: string) => Promise<string>;
      };
      await onTokenRefresh("stored");
      // A call that is still running refreshes once more, and that write fails as well
      duringClose = () => {
        mockSaveTokens.mockRejectedValueOnce(diskFull);
        return onTokenRefresh("stored");
      };

      const ended = new Promise<void>((resolve) => {
        vi.spyOn(process, "exit").mockImplementation((() => {
          steps.push("exit");
          resolve();
        }) as () => never);
      });
      const [shutdown] = process.listeners("SIGTERM").filter((listener) => !known.has(listener));
      shutdown!("SIGTERM");
      await ended;

      expect(steps).toEqual(["stored", "closed", "stored", "exit"]);
    });

    it("clears the shared cache on token refresh", async () => {
      setupHappyPath();

      const storedTokens = {
        access_token: "old-access",
        refresh_token: "stored-refresh-token",
        expires_at: Date.now() - 1000,
        token_type: "Bearer",
      };
      mockLoadTokens.mockResolvedValue(storedTokens);

      const refreshResponse = {
        access_token: "new-access-token",
        refresh_token: "new-refresh-token",
        expires_in: 3600,
        token_type: "Bearer",
        scope: "read:recovery",
      };
      mockRefreshAccessToken.mockResolvedValue(refreshResponse);
      mockToOAuthTokens.mockReturnValue({
        access_token: "new-access-token",
        refresh_token: "new-refresh-token",
        expires_at: Date.now() + 3_600_000,
        token_type: "Bearer",
      });
      mockSaveTokens.mockResolvedValue(undefined);

      const { main } = await importMain();
      await main();

      // The shared cache is constructed inside main() and passed to the client.
      const clientOptions = mockCreateWhoopClient.mock.calls[0][0] as {
        onTokenRefresh: (rejected: string) => Promise<string>;
        cache: { clear: () => void };
      };
      const clearSpy = vi.spyOn(clientOptions.cache, "clear");

      await clientOptions.onTokenRefresh("old");

      expect(clearSpy).toHaveBeenCalledOnce();
    });
  });

  // -------------------------------------------------------------------------
  // MCP server creation and transport
  // -------------------------------------------------------------------------

  describe("MCP server and stdio transport", () => {
    it("creates the MCP server with the WHOOP client", async () => {
      setupHappyPath();
      const mockClient = { get: vi.fn() };
      mockCreateWhoopClient.mockReturnValue(mockClient);

      const { main } = await importMain();
      await main();

      expect(mockCreateWhoopServer).toHaveBeenCalledOnce();
      expect(mockCreateWhoopServer).toHaveBeenCalledWith(mockClient, {
        disableResources: false,
        privacyMode: "standard",
        logger: expect.objectContaining({ warn: expect.any(Function) }),
      });
    });

    it("creates a StdioServerTransport", async () => {
      setupHappyPath();

      const { main } = await importMain();
      await main();

      expect(MockStdioServerTransport).toHaveBeenCalledOnce();
    });

    it("connects the server to the stdio transport", async () => {
      setupHappyPath();

      const { main } = await importMain();
      await main();

      expect(mockConnect).toHaveBeenCalledOnce();
      expect(mockConnect).toHaveBeenCalledWith(mockStdioTransportInstance);
    });
  });

  // -------------------------------------------------------------------------
  // Logging
  // -------------------------------------------------------------------------

  describe("stderr logging", () => {
    /** The lines of the logger while `act` runs. */
    async function logged(act: () => Promise<unknown>): Promise<string[]> {
      process.env.LOG_LEVEL = "info";
      const written = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      try {
        await act();
        return written.mock.calls.map(([line]) => String(line));
      } finally {
        written.mockRestore();
      }
    }

    it("logs startup message to stderr", async () => {
      setupHappyPath();

      const { main } = await importMain();
      const lines = await logged(main);

      expect(lines.at(-1)).toMatch(/whoop.*mcp.*start.*"transport":"stdio"/i);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it("leaves the message about a refreshed token to the client", async () => {
      setupHappyPath();
      mockLoadTokens.mockResolvedValue({ refresh_token: "old", expires_at: 0 });
      mockToOAuthTokens.mockReturnValue({ access_token: "new", refresh_token: "r", expires_at: 1 });
      const { main } = await importMain();
      await logged(main);

      const { onTokenRefresh } = mockCreateWhoopClient.mock.calls[0]![0] as {
        onTokenRefresh: (rejected: string) => Promise<string>;
      };
      expect(await logged(() => onTokenRefresh("old"))).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Transport selection (MCP_TRANSPORT)
  // -------------------------------------------------------------------------

  describe("transport selection", () => {
    function setupHttpHappyPath(): void {
      mockCreateHttpServer.mockResolvedValue({
        server: {},
        sessionCount: () => 0,
        close: mockHttpClose,
      });
    }

    it("defaults to stdio transport when MCP_TRANSPORT is unset", async () => {
      setupHappyPath();
      const { main } = await importMain();
      await main();

      expect(MockStdioServerTransport).toHaveBeenCalledOnce();
      expect(mockCreateHttpServer).not.toHaveBeenCalled();
    });

    it("explicit MCP_TRANSPORT=stdio behaves identically to default", async () => {
      process.env.MCP_TRANSPORT = "stdio";
      setupHappyPath();
      const { main } = await importMain();
      await main();

      expect(MockStdioServerTransport).toHaveBeenCalledOnce();
      expect(mockCreateHttpServer).not.toHaveBeenCalled();
    });

    it("MCP_TRANSPORT=http starts only the HTTP server (no stdio)", async () => {
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "test-bearer-token-32chars-aaaa";
      process.env.MCP_PORT = "4001";
      setupHappyPath();
      setupHttpHappyPath();

      const { main } = await importMain();
      await main();

      expect(MockStdioServerTransport).not.toHaveBeenCalled();
      expect(mockCreateHttpServer).toHaveBeenCalledOnce();
      expect(mockCreateHttpServer).toHaveBeenCalledWith(
        expect.objectContaining({
          authToken: "test-bearer-token-32chars-aaaa",
          port: 4001,
        })
      );
      // HTTP builds one MCP server per session internally, so nothing is
      // connected to a shared transport here.
      expect(mockCreateHttpServer).toHaveBeenCalledWith(
        expect.objectContaining({ createMcpServer: expect.any(Function) })
      );
      expect(mockConnect).not.toHaveBeenCalled();
    });

    it("keeps connections beside the WHOOP tokens and cuts off the one that ends", async () => {
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "test-bearer-token-32chars-aaaa";
      process.env.MCP_CONNECTOR_PASSWORD = "a-long-test-password";
      process.env.PUBLIC_URL = "https://whoop.example";
      process.env.ALLOWED_REDIRECT_URIS = "https://claude.ai/cb";
      setupHappyPath();
      const closeConnection = vi.fn(() => Promise.resolve());
      mockCreateHttpServer.mockResolvedValue({ close: mockHttpClose, closeConnection });
      const connections = createConnectionStore();
      mockOpenConnectionFile.mockResolvedValue(connections);

      const { main } = await importMain();
      await main();

      expect(mockCreateHttpServer.mock.calls[0]?.[0]).toMatchObject({
        publicUrl: "https://whoop.example",
      });
      expect(mockOpenConnectionFile.mock.calls[0]?.[0]).toBe(
        join(homedir(), ".whoop-mcp", "connections.json")
      );
      const id = await connections.open(
        { clientId: "c", name: "Claude" },
        { id: "r1", expiresAt: Date.now() }
      );
      await connections.close(id);
      expect(closeConnection.mock.calls).toEqual([[id]]);

      // The owner's list is open to the server's own token.
      const { oauthHandler } = mockCreateHttpServer.mock.calls[0]![0] as {
        oauthHandler: RequestListener;
      };
      const server = createServer(oauthHandler).listen(0, "127.0.0.1");
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      const listed = await fetch(`http://127.0.0.1:${port}/connections`, {
        headers: { authorization: `Bearer ${process.env.MCP_AUTH_TOKEN}` },
      });
      expect(await listed.json()).toEqual({ connections: [] });
      await new Promise((resolve) => server.close(resolve));
    });

    it("MCP_TRANSPORT=both starts both stdio AND HTTP", async () => {
      process.env.MCP_TRANSPORT = "both";
      process.env.MCP_AUTH_TOKEN = "test-bearer-token-32chars-aaaa";
      setupHappyPath();
      setupHttpHappyPath();

      const { main } = await importMain();
      await main();

      expect(MockStdioServerTransport).toHaveBeenCalledOnce();
      expect(mockCreateHttpServer).toHaveBeenCalledOnce();
      // Only stdio connects here; HTTP connects per session internally.
      expect(mockConnect).toHaveBeenCalledTimes(1);
    });

    it("uses default port 3000 when MCP_PORT is unset", async () => {
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "tok";
      setupHappyPath();
      setupHttpHappyPath();

      const { main } = await importMain();
      await main();

      expect(mockCreateHttpServer).toHaveBeenCalledWith(expect.objectContaining({ port: 3000 }));
    });

    // Regression: PORT took precedence, so Railway's injected PORT=8080 silently
    // overrode MCP_PORT=3000. The server listened on 8080 while the domain
    // routed to 3000, and every request was refused upstream with a 502.
    it("prefers an explicit MCP_PORT over a platform-injected PORT", async () => {
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "tok";
      process.env.MCP_PORT = "3000";
      process.env.PORT = "8080";
      setupHappyPath();
      setupHttpHappyPath();

      const { main } = await importMain();
      await main();

      expect(mockCreateHttpServer).toHaveBeenCalledWith(expect.objectContaining({ port: 3000 }));
    });

    it("falls back to PORT when MCP_PORT is unset", async () => {
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "tok";
      process.env.PORT = "8080";
      setupHappyPath();
      setupHttpHappyPath();

      const { main } = await importMain();
      await main();

      expect(mockCreateHttpServer).toHaveBeenCalledWith(expect.objectContaining({ port: 8080 }));
    });

    it("forwards MCP_HOST and MCP_ALLOWED_ORIGINS to the HTTP server", async () => {
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "tok";
      process.env.MCP_HOST = "127.0.0.1";
      process.env.MCP_ALLOWED_ORIGINS = "https://claude.ai, https://app.example.com";
      setupHappyPath();
      setupHttpHappyPath();

      const { main } = await importMain();
      await main();

      expect(mockCreateHttpServer).toHaveBeenCalledWith(
        expect.objectContaining({
          host: "127.0.0.1",
          allowedOrigins: ["https://claude.ai", "https://app.example.com"],
        })
      );
    });

    it.each(["1", "true"])("MCP_TRUST_PROXY=%s enables trustProxy", async (word) => {
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "tok";
      process.env.MCP_TRUST_PROXY = word;
      setupHappyPath();
      setupHttpHappyPath();

      const { main } = await importMain();
      await main();
      delete process.env.MCP_TRUST_PROXY;

      expect(mockCreateHttpServer).toHaveBeenCalledWith(
        expect.objectContaining({ trustProxy: true })
      );
    });
  });

  // -------------------------------------------------------------------------
  // Configuration validation errors
  // -------------------------------------------------------------------------

  describe("configuration validation", () => {
    it("throws on invalid MCP_TRANSPORT value", async () => {
      process.env.MCP_TRANSPORT = "websocket";
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow(/MCP_TRANSPORT/);
    });

    it("throws when MCP_TRANSPORT=http but MCP_AUTH_TOKEN is missing", async () => {
      process.env.MCP_TRANSPORT = "http";
      delete process.env.MCP_AUTH_TOKEN;
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow(/MCP_AUTH_TOKEN/);
    });

    it.each(["abc", "3000oops", "3000.5", ""])("throws on malformed MCP_PORT %s", async (value) => {
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "tok";
      process.env.MCP_PORT = value;
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow(/MCP_PORT/);
    });

    it("throws on out-of-range MCP_PORT", async () => {
      process.env.MCP_TRANSPORT = "http";
      process.env.MCP_AUTH_TOKEN = "tok";
      process.env.MCP_PORT = "99999";
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow(/MCP_PORT/);
    });

    it("throws on invalid LOG_LEVEL", async () => {
      process.env.LOG_LEVEL = "verbose";
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow(/LOG_LEVEL/);
    });

    it("throws on invalid LOG_FORMAT", async () => {
      process.env.LOG_FORMAT = "yaml";
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).rejects.toThrow(/LOG_FORMAT/);
    });

    it("accepts LOG_LEVEL=debug", async () => {
      process.env.LOG_LEVEL = "debug";
      setupHappyPath();

      const { main } = await importMain();
      await expect(main()).resolves.toBeUndefined();
    });
  });
});
