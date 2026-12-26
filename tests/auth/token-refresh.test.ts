import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTokenRefresh } from "../../src/auth/token-refresh.js";

const config = { clientId: "id", clientSecret: "secret" };
const stored = { access_token: "old", refresh_token: "refresh-old", expires_at: 0 };
const answer = { access_token: "new", refresh_token: "refresh-new", expires_in: 3600 };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ ...answer, token_type: "bearer" }))
  );
});
afterEach(() => vi.unstubAllGlobals());

it("keeps the new tokens before it answers with the access token", async () => {
  const keep = vi.fn(async () => undefined);
  const onRefreshed = vi.fn();
  const refresh = createTokenRefresh(config, { load: async () => stored, keep }, onRefreshed);
  await expect(refresh()).resolves.toBe("new");
  expect(onRefreshed).toHaveBeenCalledOnce();
  expect(keep).toHaveBeenCalledWith(expect.objectContaining({ refresh_token: "refresh-new" }));
});

it("fails when the new tokens cannot be kept", async () => {
  const keep = async (): Promise<void> => {
    throw new Error("disk full");
  };
  const refresh = createTokenRefresh(config, { load: async () => stored, keep });
  await expect(refresh()).rejects.toThrow("disk full");
});

it("asks for a sign-in when nothing is stored, without a request", async () => {
  const refresh = createTokenRefresh(config, { load: async () => null, keep: vi.fn() });
  await expect(refresh()).rejects.toThrow(/no stored tokens/);
  expect(fetch).not.toHaveBeenCalled();
});
