import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  WhoopApiError,
  WhoopNetworkError,
  WhoopAuthError,
  createWhoopClient,
} from "../../src/api/client.js";
import type { WhoopClient } from "../../src/api/client.js";
import { WhoopTokenError } from "../../src/api/errors.js";

// ---------------------------------------------------------------------------
// Task 4a: WhoopApiError
// ---------------------------------------------------------------------------

describe("WhoopApiError", () => {
  it("extends Error", () => {
    const error = new WhoopApiError(401, "Unauthorized", { message: "Invalid token" });

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(WhoopApiError);
  });

  it("has name 'WhoopApiError'", () => {
    const error = new WhoopApiError(500, "Internal Server Error", null);

    expect(error.name).toBe("WhoopApiError");
  });

  it("carries statusCode, statusText, and body", () => {
    const body = { error: "rate_limited", retry_after: 30 };
    const error = new WhoopApiError(429, "Too Many Requests", body);

    expect(error.statusCode).toBe(429);
    expect(error.statusText).toBe("Too Many Requests");
    expect(error.body).toEqual(body);
  });

  it("has a human-readable message", () => {
    const error = new WhoopApiError(401, "Unauthorized", null);

    expect(error.message).toBe("WHOOP API error: 401 Unauthorized");
  });
});

// ---------------------------------------------------------------------------
// Task 4b: createWhoopClient + successful GET
// ---------------------------------------------------------------------------

describe("createWhoopClient", () => {
  const TEST_BASE_URL = "https://test.whoop.api";
  const TEST_TOKEN = "test_access_token_abc123";

  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Helper to create a mock Response for successful JSON responses */
  function mockJsonResponse(data: unknown, status = 200): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 200 ? "OK" : "Error",
      json: () => Promise.resolve(data),
      text: () => Promise.resolve(JSON.stringify(data)),
    } as Response;
  }

  describe("get (happy path)", () => {
    it("calls fetch with the correct URL (baseUrl + path)", async () => {
      mockFetch.mockResolvedValue(mockJsonResponse({ user_id: 1 }));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await client.get("/v2/user/profile/basic");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://test.whoop.api/v2/user/profile/basic",
        expect.objectContaining({ method: "GET", redirect: "manual" })
      );
    });

    it("sends Authorization: Bearer <token> header", async () => {
      mockFetch.mockResolvedValue(mockJsonResponse({}));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await client.get("/v2/recovery");

      const callArgs = mockFetch.mock.calls[0] as [string, RequestInit];
      const headers = callArgs[1].headers as Record<string, string>;
      expect(headers["Authorization"]).toBe(`Bearer ${TEST_TOKEN}`);
    });

    it("sends Content-Type: application/json header", async () => {
      mockFetch.mockResolvedValue(mockJsonResponse({}));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await client.get("/v2/recovery");

      const callArgs = mockFetch.mock.calls[0] as [string, RequestInit];
      const headers = callArgs[1].headers as Record<string, string>;
      expect(headers["Content-Type"]).toBe("application/json");
    });

    it("parses and returns the JSON response body", async () => {
      const responseData = {
        user_id: 10129,
        email: "test@whoop.com",
        first_name: "Test",
        last_name: "User",
      };
      mockFetch.mockResolvedValue(mockJsonResponse(responseData));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const result = await client.get<{ user_id: number; email: string }>("/v2/user/profile/basic");

      expect(result.user_id).toBe(10129);
      expect(result.email).toBe("test@whoop.com");
    });

    it("defaults to WHOOP_API_BASE_URL when baseUrl not provided", async () => {
      mockFetch.mockResolvedValue(mockJsonResponse({}));
      const client = createWhoopClient({ accessToken: TEST_TOKEN });

      await client.get("/v2/recovery");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.prod.whoop.com/developer/v2/recovery",
        expect.anything()
      );
    });

    it("sends AbortSignal.timeout for request timeout", async () => {
      mockFetch.mockResolvedValue(mockJsonResponse({ ok: true }));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await client.get("/v2/recovery");

      const callArgs = mockFetch.mock.calls[0] as [string, RequestInit];
      expect(callArgs[1].signal).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // Task 4c: Error handling - non-2xx responses
  // -------------------------------------------------------------------------

  describe("get (error responses)", () => {
    /** Helper to create a mock error Response with JSON body */
    function mockErrorResponse(status: number, statusText: string, body: unknown): Response {
      return {
        ok: false,
        status,
        statusText,
        json: () => Promise.resolve(body),
        text: () => Promise.resolve(JSON.stringify(body)),
      } as Response;
    }

    it("throws WhoopApiError on 401 Unauthorized", async () => {
      mockFetch.mockResolvedValue(
        mockErrorResponse(401, "Unauthorized", { message: "Invalid token" })
      );
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await expect(client.get("/v2/recovery")).rejects.toThrow(WhoopApiError);

      try {
        await client.get("/v2/recovery");
      } catch (error) {
        expect(error).toBeInstanceOf(WhoopApiError);
        const apiError = error as WhoopApiError;
        expect(apiError.statusCode).toBe(401);
        expect(apiError.statusText).toBe("Unauthorized");
        expect(apiError.body).toEqual({ message: "Invalid token" });
      }
    });

    it("throws WhoopApiError on 429 Too Many Requests (after retries)", async () => {
      vi.useFakeTimers();
      const response429 = {
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: { get: () => null },
        json: () => Promise.resolve({ retry_after: 30 }),
        text: () => Promise.resolve('{"retry_after":30}'),
      } as unknown as Response;
      mockFetch
        .mockResolvedValueOnce(response429)
        .mockResolvedValueOnce(response429)
        .mockResolvedValueOnce(response429)
        .mockResolvedValueOnce(response429);
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const promise = client.get("/v2/recovery");
      // Prevent PromiseRejectionHandledWarning - rejection is handled below
      promise.catch(() => {});
      // Advance through all retries
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(2000);
      await vi.advanceTimersByTimeAsync(4000);

      try {
        await promise;
        expect.fail("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(WhoopApiError);
        const apiError = error as WhoopApiError;
        expect(apiError.statusCode).toBe(429);
        expect(apiError.body).toEqual({ retry_after: 30 });
      }
      vi.useRealTimers();
    });

    it("throws WhoopApiError on 500 Internal Server Error", async () => {
      mockFetch.mockResolvedValue(
        mockErrorResponse(500, "Internal Server Error", { error: "unexpected" })
      );
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await expect(client.get("/v2/recovery")).rejects.toThrow(WhoopApiError);

      try {
        await client.get("/v2/recovery");
      } catch (error) {
        const apiError = error as WhoopApiError;
        expect(apiError.statusCode).toBe(500);
        expect(apiError.statusText).toBe("Internal Server Error");
      }
    });

    it("includes status code and text in error message", async () => {
      mockFetch.mockResolvedValue(mockErrorResponse(403, "Forbidden", null));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await expect(client.get("/v2/recovery")).rejects.toThrow("WHOOP API error: 403 Forbidden");
    });

    it("falls back to text body when error response is not valid JSON", async () => {
      const htmlBody = "<html>Service Unavailable</html>";
      const response = {
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        json: () => Promise.reject(new SyntaxError("Unexpected token")),
        text: () => Promise.resolve(htmlBody),
      } as Response;
      mockFetch.mockResolvedValue(response);
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      try {
        await client.get("/v2/recovery");
        expect.fail("should have thrown");
      } catch (error) {
        const apiError = error as WhoopApiError;
        expect(apiError.statusCode).toBe(503);
        expect(apiError.body).toBe(htmlBody);
      }
    });
  });

  // -------------------------------------------------------------------------
  // Task 8b: 429 retry with backoff
  // -------------------------------------------------------------------------

  describe("get (429 retry)", () => {
    /** Helper to create a 429 response with optional Retry-After header */
    function mock429Response(retryAfter?: string): Response {
      const headers = new Map<string, string>();
      if (retryAfter !== undefined) {
        headers.set("retry-after", retryAfter);
      }
      return {
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
        json: () => Promise.resolve({ error: "rate_limited" }),
        text: () => Promise.resolve("rate limited"),
      } as unknown as Response;
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("retries on 429 and succeeds on 2nd attempt", async () => {
      mockFetch
        .mockResolvedValueOnce(mock429Response())
        .mockResolvedValueOnce(mockJsonResponse({ user_id: 1 }));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const promise = client.get<{ user_id: number }>("/v2/recovery");
      await vi.advanceTimersByTimeAsync(1000);

      const result = await promise;
      expect(result.user_id).toBe(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("retries on 429 and succeeds on 3rd attempt", async () => {
      mockFetch
        .mockResolvedValueOnce(mock429Response())
        .mockResolvedValueOnce(mock429Response())
        .mockResolvedValueOnce(mockJsonResponse({ ok: true }));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const promise = client.get("/v2/recovery");
      await vi.advanceTimersByTimeAsync(1000); // 1st retry
      await vi.advanceTimersByTimeAsync(2000); // 2nd retry

      const result = await promise;
      expect(result).toEqual({ ok: true });
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it("throws WhoopApiError after max retries exhausted", async () => {
      mockFetch
        .mockResolvedValueOnce(mock429Response())
        .mockResolvedValueOnce(mock429Response())
        .mockResolvedValueOnce(mock429Response())
        .mockResolvedValueOnce(mock429Response());
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const promise = client.get("/v2/recovery");
      // Prevent PromiseRejectionHandledWarning - rejection is handled below
      promise.catch(() => {});
      // Advance through all 3 retry delays: 1s, 2s, 4s
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(2000);
      await vi.advanceTimersByTimeAsync(4000);

      try {
        await promise;
        expect.fail("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(WhoopApiError);
        expect((error as WhoopApiError).statusCode).toBe(429);
      }
      // 1 initial + 3 retries = 4 total calls
      expect(mockFetch).toHaveBeenCalledTimes(4);
    });

    it("respects Retry-After header (seconds)", async () => {
      mockFetch
        .mockResolvedValueOnce(mock429Response("5"))
        .mockResolvedValueOnce(mockJsonResponse({ ok: true }));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const promise = client.get("/v2/recovery");

      // Should not resolve before 5 seconds
      await vi.advanceTimersByTimeAsync(4000);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Should resolve after 5 seconds
      await vi.advanceTimersByTimeAsync(1000);
      const result = await promise;
      expect(result).toEqual({ ok: true });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("caps Retry-After to 60 seconds maximum", async () => {
      // Server says wait 999999 seconds - should be capped to 60s
      mockFetch
        .mockResolvedValueOnce(mock429Response("999999"))
        .mockResolvedValueOnce(mockJsonResponse({ ok: true }));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const promise = client.get("/v2/recovery");

      // Should not resolve before 60 seconds
      await vi.advanceTimersByTimeAsync(59_000);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Should resolve at 60 seconds (the cap), not 999999 seconds
      await vi.advanceTimersByTimeAsync(1000);
      const result = await promise;
      expect(result).toEqual({ ok: true });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("honors WHOOP's X-RateLimit-Reset header before retrying", async () => {
      mockFetch
        .mockResolvedValueOnce(
          new Response("{}", { status: 429, headers: { "X-RateLimit-Reset": "5" } })
        )
        .mockResolvedValueOnce(mockJsonResponse({ ok: true }));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });
      const promise = client.get("/v2/recovery");
      await vi.advanceTimersByTimeAsync(4000);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(promise).resolves.toEqual({ ok: true });
    });

    it("does not retry a rate limit whose reset exceeds the bounded wait", async () => {
      mockFetch.mockResolvedValue(
        new Response("{}", { status: 429, headers: { "X-RateLimit-Reset": "3600" } })
      );
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });
      const promise = client.get("/v2/recovery");
      const outcome = promise.catch((err) => err);
      await vi.advanceTimersByTimeAsync(7000);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(await outcome).toBeInstanceOf(WhoopApiError);
    });

    it("does NOT retry a request WHOOP rejects", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: "Not Found",
        json: () => Promise.resolve({ error: "not_found" }),
        text: () => Promise.resolve("not found"),
      } as unknown as Response);
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await expect(client.get("/v2/recovery")).rejects.toThrow(WhoopApiError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("uses exponential backoff: 1s, 2s, 4s", async () => {
      mockFetch
        .mockResolvedValueOnce(mock429Response()) // initial call
        .mockResolvedValueOnce(mock429Response()) // retry 1
        .mockResolvedValueOnce(mock429Response()) // retry 2
        .mockResolvedValueOnce(mock429Response()); // retry 3 (still fails)
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const promise = client.get("/v2/recovery");
      // Prevent PromiseRejectionHandledWarning - rejection is handled below
      promise.catch(() => {});

      // After 999ms: only 1 call (initial)
      await vi.advanceTimersByTimeAsync(999);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // After 1s: retry 1 fires
      await vi.advanceTimersByTimeAsync(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);

      // After 2s more: retry 2 fires
      await vi.advanceTimersByTimeAsync(2000);
      expect(mockFetch).toHaveBeenCalledTimes(3);

      // After 4s more: retry 3 fires
      await vi.advanceTimersByTimeAsync(4000);
      expect(mockFetch).toHaveBeenCalledTimes(4);

      // All retries exhausted -> throws
      try {
        await promise;
        expect.fail("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(WhoopApiError);
      }
    });
  });

  describe("get (5xx retry)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const failing = {
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
      text: () => Promise.resolve(""),
    };

    it("repeats a read once, a second after WHOOP failed", async () => {
      mockFetch
        .mockResolvedValueOnce(failing)
        .mockResolvedValueOnce(mockJsonResponse({ records: [] }));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const answer = client.get("/v2/recovery");
      await vi.advanceTimersByTimeAsync(999);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);

      expect(await answer).toEqual({ records: [] });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("gives up after that one repeat", async () => {
      mockFetch.mockResolvedValue(failing);
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const failure = client.get("/v2/recovery").catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await failure).toMatchObject({ name: "WhoopApiError", statusCode: 503 });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe("get (an answer that breaks off)", () => {
    it("is told apart from a fault of this server", async () => {
      const cut = new TypeError("terminated");
      mockFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.reject(cut) });
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      const error = await client.get("/v2/recovery").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(WhoopNetworkError);
      expect((error as WhoopNetworkError).cause).toBe(cut);
    });
  });

  // -------------------------------------------------------------------------
  // Task 4d + Task 8a: Network errors
  // -------------------------------------------------------------------------

  describe("get (network errors)", () => {
    it("wraps network errors in WhoopNetworkError", async () => {
      mockFetch.mockRejectedValue(new TypeError("fetch failed"));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await expect(client.get("/v2/recovery")).rejects.toThrow(WhoopNetworkError);
    });

    it("WhoopNetworkError has a user-friendly message", async () => {
      mockFetch.mockRejectedValue(new TypeError("fetch failed"));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await expect(client.get("/v2/recovery")).rejects.toThrow(
        "Network error: Unable to reach the WHOOP API. WHOOP may be down or slow; try again in a few minutes."
      );
    });

    it("WhoopNetworkError preserves the original error as cause", async () => {
      const originalError = new TypeError("fetch failed");
      mockFetch.mockRejectedValue(originalError);
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      try {
        await client.get("/v2/recovery");
        expect.fail("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(WhoopNetworkError);
        expect((error as WhoopNetworkError).cause).toBe(originalError);
      }
    });

    it("WhoopNetworkError has name 'WhoopNetworkError'", async () => {
      mockFetch.mockRejectedValue(new TypeError("fetch failed"));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      try {
        await client.get("/v2/recovery");
        expect.fail("should have thrown");
      } catch (error) {
        expect((error as WhoopNetworkError).name).toBe("WhoopNetworkError");
      }
    });

    it("wraps non-TypeError network errors too", async () => {
      mockFetch.mockRejectedValue(new Error("DNS resolution failed"));
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await expect(client.get("/v2/recovery")).rejects.toThrow(WhoopNetworkError);
    });

    it("does not wrap WhoopApiError as WhoopNetworkError", async () => {
      // Simulate a case where response processing throws a WhoopApiError
      // (this shouldn't be wrapped in network error)
      const apiError = new WhoopApiError(500, "Internal Server Error", null);
      mockFetch.mockRejectedValue(apiError);
      const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

      await expect(client.get("/v2/recovery")).rejects.toThrow(WhoopApiError);
      await expect(client.get("/v2/recovery")).rejects.not.toThrow(WhoopNetworkError);
    });
  });

  // -------------------------------------------------------------------------
  // Task 8c: 401 token refresh
  // -------------------------------------------------------------------------

  describe("get (401 token refresh)", () => {
    function mock401Response(): Response {
      return {
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        headers: { get: () => null },
        json: () => Promise.resolve({ message: "Invalid token" }),
        text: () => Promise.resolve("Unauthorized"),
      } as unknown as Response;
    }

    it("refreshes token and retries on 401", async () => {
      const NEW_TOKEN = "refreshed_token_xyz";
      mockFetch
        .mockResolvedValueOnce(mock401Response())
        .mockResolvedValueOnce(mockJsonResponse({ user_id: 42 }));
      const onTokenRefresh = vi.fn().mockResolvedValue(NEW_TOKEN);
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh,
      });

      const result = await client.get<{ user_id: number }>("/v2/user/profile/basic");

      expect(result.user_id).toBe(42);
      // With the refused token, so that newer ones of another process are not spent
      expect(onTokenRefresh.mock.calls).toEqual([[TEST_TOKEN]]);
      // Second fetch should use the refreshed token
      expect(mockFetch).toHaveBeenCalledTimes(2);
      const retryCall = mockFetch.mock.calls[1] as [string, RequestInit];
      expect(retryCall[1].headers).toEqual(
        expect.objectContaining({ Authorization: `Bearer ${NEW_TOKEN}` })
      );
    });

    const bearerOf = (init: RequestInit): string =>
      (init.headers as Record<string, string>).Authorization ?? "";

    // Regression: get_today fires four requests at once. On an expired token all
    // four got 401 and each refreshed on its own. WHOOP refresh tokens are single
    // use - a second simultaneous refresh fails - so sleep and workouts came back
    // fetch_failed while cycle and recovery, which won the race, succeeded.
    it("shares one token refresh across concurrent requests that hit 401", async () => {
      const NEW_TOKEN = "refreshed_token_shared";
      mockFetch.mockImplementation((_url: string, init: RequestInit) =>
        Promise.resolve(
          bearerOf(init) === `Bearer ${NEW_TOKEN}`
            ? mockJsonResponse({ ok: true })
            : mock401Response()
        )
      );
      let releaseRefresh!: () => void;
      const refreshGate = new Promise<void>((resolve) => (releaseRefresh = resolve));
      const onTokenRefresh = vi.fn(async (): Promise<string> => {
        await refreshGate;
        return NEW_TOKEN;
      });
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh,
      });

      const requests = [
        "/v2/recovery",
        "/v2/activity/sleep",
        "/v2/cycle",
        "/v2/activity/workout",
      ].map((path) => client.get(path));
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(4));
      releaseRefresh();

      await expect(Promise.all(requests)).resolves.toHaveLength(4);
      expect(onTokenRefresh).toHaveBeenCalledOnce();
    });

    // A request sent with the old token can receive its 401 after another request
    // has already refreshed. Refreshing again would burn the new refresh token
    // and invalidate the access token the other requests are using.
    it("retries a late 401 with the already-refreshed token instead of refreshing again", async () => {
      const NEW_TOKEN = "refreshed_token_earlier";
      let releaseSlow!: () => void;
      const slowGate = new Promise<void>((resolve) => (releaseSlow = resolve));
      mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
        if (bearerOf(init) === `Bearer ${NEW_TOKEN}`) return mockJsonResponse({ ok: true });
        if (url.includes("/v2/cycle")) await slowGate;
        return mock401Response();
      });
      const onTokenRefresh = vi.fn().mockResolvedValue(NEW_TOKEN);
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh,
      });

      const slow = client.get("/v2/cycle");
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
      await client.get("/v2/recovery");
      releaseSlow();

      await expect(slow).resolves.toEqual({ ok: true });
      expect(onTokenRefresh).toHaveBeenCalledOnce();
    });

    it("throws WhoopApiError if retry after refresh also returns 401", async () => {
      mockFetch.mockResolvedValueOnce(mock401Response()).mockResolvedValueOnce(mock401Response());
      const onTokenRefresh = vi.fn().mockResolvedValue("new_token");
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh,
      });

      try {
        await client.get("/v2/recovery");
        expect.fail("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(WhoopApiError);
        expect((error as WhoopApiError).statusCode).toBe(401);
      }
      // Should NOT retry again (no infinite loop)
      expect(onTokenRefresh).toHaveBeenCalledOnce();
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("throws WhoopApiError immediately when no onTokenRefresh callback", async () => {
      mockFetch.mockResolvedValueOnce(mock401Response());
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        // no onTokenRefresh
      });

      try {
        await client.get("/v2/recovery");
        expect.fail("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(WhoopApiError);
        expect((error as WhoopApiError).statusCode).toBe(401);
      }
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("throws WhoopAuthError when onTokenRefresh callback fails", async () => {
      mockFetch.mockResolvedValueOnce(mock401Response());
      const refreshError = new Error("Refresh token expired");
      const onTokenRefresh = vi.fn().mockRejectedValue(refreshError);
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh,
      });

      try {
        await client.get("/v2/recovery");
        expect.fail("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(WhoopAuthError);
        expect((error as WhoopAuthError).message).toContain("refresh token");
        expect((error as WhoopAuthError).cause).toBe(refreshError);
      }
    });

    it("does not ask for a new authorization while WHOOP is down", async () => {
      mockFetch.mockResolvedValueOnce(mock401Response());
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh: () => Promise.reject(new WhoopNetworkError(new Error("timeout"))),
      });

      const error = await client.get("/v2/recovery").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(WhoopAuthError);
      expect((error as Error).message).toContain("Try again in a few minutes");
      expect((error as Error).message).not.toMatch(/re-?authenticat/i);
    });

    it("says what is known when a refresh was not sent or got no answer", async () => {
      const failWith = (cause: unknown): WhoopAuthError => new WhoopAuthError(cause);
      const blocked = failWith(new WhoopTokenError("No lock. Nothing was sent.", "blocked"));
      expect(blocked).toMatchObject({ message: "No lock. Nothing was sent.", needsConsent: false });
      expect(failWith(new WhoopTokenError("lost", "unknown")).needsConsent).toBe(true);
    });

    it("WhoopAuthError has name 'WhoopAuthError'", async () => {
      mockFetch.mockResolvedValueOnce(mock401Response());
      const onTokenRefresh = vi.fn().mockRejectedValue(new Error("fail"));
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh,
      });

      try {
        await client.get("/v2/recovery");
        expect.fail("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(WhoopAuthError);
        expect((error as WhoopAuthError).name).toBe("WhoopAuthError");
      }
    });

    it("does not call onTokenRefresh for non-401 errors", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        headers: { get: () => null },
        json: () => Promise.resolve({ message: "Forbidden" }),
        text: () => Promise.resolve("Forbidden"),
      } as unknown as Response);
      const onTokenRefresh = vi.fn().mockResolvedValue("new_token");
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh,
      });

      await expect(client.get("/v2/recovery")).rejects.toThrow(WhoopApiError);
      expect(onTokenRefresh).not.toHaveBeenCalled();
    });

    it("refreshes token when 401 body is plain text and not valid JSON", async () => {
      const NEW_TOKEN = "refreshed_token_plain_text";
      let bodyUsed = false;
      const nonJson401Response = {
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        headers: { get: () => null },
        // Simulate undici behavior where parsing JSON consumes body and fails.
        json: async () => {
          bodyUsed = true;
          throw new SyntaxError("Unexpected token U in JSON at position 0");
        },
        text: async () => {
          if (bodyUsed) {
            throw new TypeError("Body is unusable: Body has already been read");
          }
          bodyUsed = true;
          return "Unauthorized";
        },
      } as unknown as Response;

      mockFetch
        .mockResolvedValueOnce(nonJson401Response)
        .mockResolvedValueOnce(mockJsonResponse({ user_id: 42 }));
      const onTokenRefresh = vi.fn().mockResolvedValue(NEW_TOKEN);
      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh,
      });

      const result = await client.get<{ user_id: number }>("/v2/user/profile/basic");

      expect(result.user_id).toBe(42);
      expect(onTokenRefresh).toHaveBeenCalledOnce();
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("persists refreshed token across sequential requests", async () => {
      const NEW_TOKEN = "refreshed_token_persisted";
      const onTokenRefresh = vi.fn().mockResolvedValue(NEW_TOKEN);

      mockFetch.mockImplementation((_url: string, init?: RequestInit) => {
        const authHeader = (init?.headers as Record<string, string>)["Authorization"];

        if (authHeader === `Bearer ${TEST_TOKEN}`) {
          return Promise.resolve({
            ok: false,
            status: 401,
            statusText: "Unauthorized",
            headers: { get: () => null },
            json: () => Promise.resolve({ message: "Invalid token" }),
            text: () => Promise.resolve("Unauthorized"),
          } as unknown as Response);
        }

        if (authHeader === `Bearer ${NEW_TOKEN}`) {
          return Promise.resolve(
            mockJsonResponse({ user_id: 42, tokenUsed: NEW_TOKEN }) as unknown as Response
          );
        }

        return Promise.reject(new Error(`unexpected authorization header: ${authHeader}`));
      });

      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
        onTokenRefresh,
      });

      await client.get<{ user_id: number }>("/v2/user/profile/basic");
      await client.get<{ user_id: number }>("/v2/user/profile/basic");

      expect(onTokenRefresh).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });
  });

  // -------------------------------------------------------------------------
  // Task 4d: Edge cases
  // -------------------------------------------------------------------------

  describe("get (edge cases)", () => {
    it("WhoopClient type can be used to type a variable", () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({}),
      } as Response);

      const client: WhoopClient = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
      });

      expect(client).toBeDefined();
      expect(typeof client.get).toBe("function");
    });

    it("falls back to exponential backoff when Retry-After header is non-numeric", async () => {
      // 429 with a non-numeric Retry-After header -> parseRetryAfter returns null -> exponential backoff
      const headers429 = new Headers();
      headers429.set("retry-after", "not-a-number");

      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: "Too Many Requests",
          headers: headers429,
          json: () => Promise.resolve({ message: "rate limited" }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ data: "ok" }),
        } as Response);

      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
      });

      const result = await client.get<{ data: string }>("/v2/recovery");
      expect(result).toEqual({ data: "ok" });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("falls back to exponential backoff when Retry-After header is negative", async () => {
      const headers429 = new Headers();
      headers429.set("retry-after", "-5");

      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: "Too Many Requests",
          headers: headers429,
          json: () => Promise.resolve({ message: "rate limited" }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ data: "ok" }),
        } as Response);

      const client = createWhoopClient({
        accessToken: TEST_TOKEN,
        baseUrl: TEST_BASE_URL,
      });

      const result = await client.get<{ data: string }>("/v2/recovery");
      expect(result).toEqual({ data: "ok" });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });
});

// ---------------------------------------------------------------------------
// Logging integration
// ---------------------------------------------------------------------------

describe("createWhoopClient - logger integration", () => {
  const TEST_BASE_URL = "https://test.whoop.api";
  const TEST_TOKEN = "test_access_token_abc123";

  let mockFetch: ReturnType<typeof vi.fn>;
  let logger: {
    debug: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);
    logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs successful GET at debug level with durationMs and requestId", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ user_id: 1 }),
    } as Response);

    const client = createWhoopClient({
      accessToken: TEST_TOKEN,
      baseUrl: TEST_BASE_URL,
      logger,
      requestId: "req-abc",
    });
    await client.get("/v2/user/profile/basic");

    expect(logger.debug).toHaveBeenCalledTimes(1);
    const [msg, extra] = logger.debug.mock.calls[0] as [string, Record<string, unknown>];
    expect(msg).toBe("whoop api request");
    expect(extra.requestId).toBe("req-abc");
    expect(extra.status).toBe(200);
    expect(typeof extra.durationMs).toBe("number");
    expect(extra.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("logs 429 responses at warn level with attempt + retryAfterMs", async () => {
    const headers429 = new Headers();
    headers429.set("retry-after", "0"); // zero so test is fast
    mockFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: headers429,
        json: () => Promise.resolve({ message: "rate limited" }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: "ok" }),
      } as Response);

    const client = createWhoopClient({
      accessToken: TEST_TOKEN,
      baseUrl: TEST_BASE_URL,
      logger,
      requestId: "req-rate",
    });
    await client.get("/v2/recovery");

    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [msg, extra] = logger.warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(msg).toBe("whoop api rate limited");
    expect(extra.requestId).toBe("req-rate");
    expect(extra.attempt).toBe(0);
    expect(extra.retryAfterMs).toBe(0);
  });

  it("logs network/timeout errors at error level", async () => {
    const timeoutErr = new Error("The operation timed out.");
    timeoutErr.name = "TimeoutError";
    mockFetch.mockRejectedValueOnce(timeoutErr);

    const client = createWhoopClient({
      accessToken: TEST_TOKEN,
      baseUrl: TEST_BASE_URL,
      logger,
    });

    await expect(client.get("/v2/recovery")).rejects.toBeInstanceOf(WhoopNetworkError);
    expect(logger.error).toHaveBeenCalledTimes(1);
    const [msg, extra] = logger.error.mock.calls[0] as [string, Record<string, unknown>];
    expect(msg).toBe("whoop api timeout");
    expect(typeof extra.durationMs).toBe("number");
  });

  // A failed refresh surfaced only as a source marked fetch_failed inside an
  // otherwise successful tool result, so it left no trace in the server logs.
  it("logs at error level when a token refresh fails", async () => {
    const onTokenRefresh = vi
      .fn()
      .mockRejectedValue(new Error("Token refresh failed (400): invalid_grant"));
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: () => Promise.resolve({ error: "invalid_token" }),
      text: () => Promise.resolve('{"error":"invalid_token"}'),
    } as Response);

    const client = createWhoopClient({
      accessToken: TEST_TOKEN,
      baseUrl: TEST_BASE_URL,
      onTokenRefresh,
      logger,
    });
    await expect(client.get("/v2/activity/sleep")).rejects.toThrow(WhoopAuthError);

    expect(logger.error).toHaveBeenCalledWith(
      "whoop token refresh failed",
      expect.objectContaining({
        endpoint: "/v2/activity/sleep",
        error: "Token refresh failed (400): invalid_grant",
      })
    );
  });

  it("logs at info level when token is refreshed after 401", async () => {
    const onTokenRefresh = vi.fn().mockResolvedValue("new_token");
    mockFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: () => Promise.resolve({ error: "invalid_token" }),
        text: () => Promise.resolve('{"error":"invalid_token"}'),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ user_id: 1 }),
      } as Response);

    const client = createWhoopClient({
      accessToken: TEST_TOKEN,
      baseUrl: TEST_BASE_URL,
      onTokenRefresh,
      logger,
    });
    await client.get("/v2/user/profile/basic");

    expect(logger.info).toHaveBeenCalledWith(
      "whoop token refreshed",
      expect.objectContaining({ endpoint: "/v2/user/profile/basic" })
    );
  });

  // The dates and record ids of a request tell of the person, and logs are read by others.
  it.each([
    ["/v2/recovery?start=2026-03-01T00:00:00.000Z&nextToken=page-two&limit=25", "/v2/recovery"],
    ["/v2/activity/sleep/3b1f0c52-7a55-4f0e-9d53-0f1f6f0c1a2b", "/v2/activity/sleep/{id}"],
    ["/v2/activity/workout/tuesday-run", "/v2/activity/workout/{id}"],
    ["/v2/cycle/-918273645/recovery", "/v2/cycle/{id}/recovery"],
    ["/v1/activity-mapping/918273645", "/v1/activity-mapping/{id}"],
  ])("logs %s without its dates and ids, whatever happens", async (path, endpoint) => {
    const answer = (status: number): Response =>
      new Response(JSON.stringify({}), { status, headers: { "retry-after": "0" } });
    const url = `${TEST_BASE_URL}${path}`;
    mockFetch
      .mockResolvedValueOnce(answer(429))
      .mockResolvedValueOnce(answer(401))
      .mockResolvedValueOnce(answer(200))
      .mockRejectedValueOnce(Object.assign(new Error("timed out"), { name: "TimeoutError" }))
      .mockRejectedValueOnce(new TypeError(`Failed to parse URL from ${url}`));
    const client = createWhoopClient({
      accessToken: TEST_TOKEN,
      baseUrl: TEST_BASE_URL,
      onTokenRefresh: async () => "new_token",
      logger,
    });

    await client.get(path);
    await expect(client.get(path)).rejects.toBeInstanceOf(WhoopNetworkError);
    await expect(client.get(path)).rejects.toBeInstanceOf(WhoopNetworkError);

    const lines = Object.values(logger).flatMap((level) => level.mock.calls) as unknown[][];
    expect(lines).toHaveLength(7);
    for (const [, extra] of lines) expect(extra).toMatchObject({ endpoint });
    const text = JSON.stringify(lines);
    expect(text).not.toMatch(/2026-03|page-two|3b1f0c52|tuesday|918273645/);
  });
});

// ---------------------------------------------------------------------------
// Cache integration
// ---------------------------------------------------------------------------

describe("createWhoopClient - cache integration", () => {
  const TEST_BASE_URL = "https://test.whoop.api";
  const TEST_TOKEN = "test_access_token_abc123";

  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function jsonOk(data: unknown): Response {
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: () => Promise.resolve(data),
      text: () => Promise.resolve(JSON.stringify(data)),
    } as Response;
  }

  it("does not cache when no cache is configured even if cache:true is passed", async () => {
    mockFetch.mockResolvedValue(jsonOk({ ok: 1 }));
    const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL });

    await client.get("/v2/recovery?limit=1", { cache: true });
    await client.get("/v2/recovery?limit=1", { cache: true });

    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("does not cache when cache option is absent", async () => {
    const { MemoryCache } = await import("../../src/cache/memory-cache.js");
    const cache = new MemoryCache();
    mockFetch.mockResolvedValue(jsonOk({ ok: 1 }));
    const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL, cache });

    await client.get("/v2/recovery?limit=1");
    await client.get("/v2/recovery?limit=1");

    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("serves a cache hit from a single fetch when cache:true", async () => {
    const { MemoryCache } = await import("../../src/cache/memory-cache.js");
    const cache = new MemoryCache();
    mockFetch.mockResolvedValue(jsonOk({ value: 42 }));
    const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL, cache });

    const first = await client.get<{ value: number }>("/v2/recovery?limit=1", { cache: true });
    const second = await client.get<{ value: number }>("/v2/recovery?limit=1", { cache: true });

    expect(first).toEqual({ value: 42 });
    expect(second).toEqual({ value: 42 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("caches by normalized key regardless of query param order", async () => {
    const { MemoryCache } = await import("../../src/cache/memory-cache.js");
    const cache = new MemoryCache();
    mockFetch.mockResolvedValue(jsonOk({ value: 1 }));
    const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL, cache });

    await client.get("/v2/recovery?limit=1&start=a", { cache: true });
    await client.get("/v2/recovery?start=a&limit=1", { cache: true });

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the answers to different queries of one path apart", async () => {
    const { MemoryCache } = await import("../../src/cache/memory-cache.js");
    mockFetch.mockImplementation((url: string) =>
      Promise.resolve(jsonOk({ value: new URL(url).searchParams.get("limit") }))
    );
    const client = createWhoopClient({
      accessToken: TEST_TOKEN,
      baseUrl: TEST_BASE_URL,
      cache: new MemoryCache(),
    });

    for (const limit of ["1", "25", "1", "25"])
      expect(await client.get(`/v2/recovery?limit=${limit}`, { cache: true })).toEqual({
        value: limit,
      });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("deduplicates concurrent identical requests (stampede prevention)", async () => {
    const { MemoryCache } = await import("../../src/cache/memory-cache.js");
    const cache = new MemoryCache();
    let resolveFetch: (r: Response) => void = () => {};
    mockFetch.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );
    const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL, cache });

    const p1 = client.get("/v2/recovery?limit=1", { cache: true });
    const p2 = client.get("/v2/recovery?limit=1", { cache: true });

    resolveFetch(jsonOk({ value: 7 }));
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toEqual({ value: 7 });
    expect(r2).toEqual({ value: 7 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("shares cache across the resource and tool paths for the same key", async () => {
    const { MemoryCache } = await import("../../src/cache/memory-cache.js");
    const cache = new MemoryCache();
    mockFetch.mockResolvedValue(jsonOk({ value: 99 }));
    const client = createWhoopClient({ accessToken: TEST_TOKEN, baseUrl: TEST_BASE_URL, cache });

    // First caller (e.g. resource) populates, second caller (e.g. get_today) hits.
    await client.get("/v2/cycle?limit=1", { cache: true });
    await client.get("/v2/cycle?limit=1", { cache: true });

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
