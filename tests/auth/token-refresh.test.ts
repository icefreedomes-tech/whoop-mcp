import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTokenRefresh } from "../../src/auth/token-refresh.js";

const config = { clientId: "id", clientSecret: "secret" };
const stored = { access_token: "old", refresh_token: "refresh-old", expires_at: 0 };
const later = Date.now() + 3_600_000;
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
  await expect(refresh("old")).resolves.toBe("new");
  expect(onRefreshed).toHaveBeenCalledOnce();
  expect(keep).toHaveBeenCalledWith(expect.objectContaining({ refresh_token: "refresh-new" }));
});

it("fails when the new tokens cannot be kept", async () => {
  const keep = async (): Promise<void> => {
    throw new Error("disk full");
  };
  const refresh = createTokenRefresh(config, { load: async () => stored, keep });
  await expect(refresh("old")).rejects.toThrow("disk full");
});

it("asks for a sign-in when nothing is stored, without a request", async () => {
  const refresh = createTokenRefresh(config, { load: async () => null, keep: vi.fn() });
  await expect(refresh("old")).rejects.toThrow(/no stored tokens/);
  expect(fetch).not.toHaveBeenCalled();
});

// A refresh cancels the access token before it, that of another process too.
describe("tokens that another process has renewed", () => {
  const theirs = { ...stored, access_token: "theirs", expires_at: later };

  it("are used without a request", async () => {
    const keep = vi.fn();
    const onRefreshed = vi.fn();
    const refresh = createTokenRefresh(config, { load: async () => theirs, keep }, onRefreshed);
    await expect(refresh("old")).resolves.toBe("theirs");
    expect(onRefreshed).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
  });

  it.each([
    ["have run out as well", { ...theirs, expires_at: 0 }, "old"],
    ["are the ones WHOOP refuses", theirs, "theirs"],
  ])("are renewed when they %s", async (_what, tokens, rejected) => {
    const refresh = createTokenRefresh(config, { load: async () => tokens, keep: async () => {} });
    await expect(refresh(rejected)).resolves.toBe("new");
  });

  it("are looked for only once the others are done", async () => {
    let current = stored;
    const refresh = createTokenRefresh(config, {
      load: async () => current,
      keep: vi.fn(),
      lock: (work) => {
        current = theirs;
        return work();
      },
    });
    await expect(refresh("old")).resolves.toBe("theirs");
  });
});
