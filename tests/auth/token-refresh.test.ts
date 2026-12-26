import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTokenKeeper } from "../../src/auth/token-keeper.js";
import { createTokenRefresh } from "../../src/auth/token-refresh.js";
import { createTokenDisk, type TokenDisk } from "../helpers/token-disk.js";

const config = { clientId: "id", clientSecret: "secret" };
const stored = {
  access_token: "old",
  refresh_token: "refresh-old",
  expires_at: 0,
  token_type: "Bearer",
};
const later = Date.now() + 3_600_000;
const answer = { access_token: "new", refresh_token: "refresh-new", expires_in: 3600 };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ ...answer, token_type: "bearer" }))
  );
});
afterEach(() => vi.unstubAllGlobals());

function refreshOn(
  disk: TokenDisk,
  onRefreshed?: () => void
): (rejected: string) => Promise<string> {
  return createTokenRefresh(config, createTokenKeeper(disk.files), onRefreshed);
}

it("stores the new tokens before it answers with the access token", async () => {
  const disk = createTokenDisk(stored);
  const onRefreshed = vi.fn();
  await expect(refreshOn(disk, onRefreshed)("old")).resolves.toBe("new");
  expect(onRefreshed).toHaveBeenCalledOnce();
  expect(disk.stored).toMatchObject({ refresh_token: "refresh-new" });
});

it("asks for a sign-in when nothing is stored, without a request", async () => {
  await expect(refreshOn(createTokenDisk(null))("old")).rejects.toThrow(/no stored tokens/);
  expect(fetch).not.toHaveBeenCalled();
});

it("asks for a sign-in when no refresh token is stored, without a request", async () => {
  const disk = createTokenDisk({ ...stored, refresh_token: "" });
  await expect(refreshOn(disk)("old")).rejects.toMatchObject({ kind: "refused" });
  expect(fetch).not.toHaveBeenCalled();
});

// A refresh cancels the access token before it, that of another process too.
describe("tokens that another process has renewed", () => {
  const theirs = { ...stored, access_token: "theirs", expires_at: later };

  it("are used without a request", async () => {
    const disk = createTokenDisk(theirs);
    const onRefreshed = vi.fn();
    await expect(refreshOn(disk, onRefreshed)("old")).resolves.toBe("theirs");
    expect(onRefreshed).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
    expect(disk.writes).toEqual([]);
  });

  it.each([
    ["have run out as well", { ...theirs, expires_at: 0 }, "old"],
    ["are the ones WHOOP refuses", theirs, "theirs"],
  ])("are renewed when they %s", async (_what, tokens, rejected) => {
    await expect(refreshOn(createTokenDisk(tokens))(rejected)).resolves.toBe("new");
  });

  it("are looked for only once the others are done", async () => {
    const disk = createTokenDisk(stored);
    const { lock } = disk.files;
    disk.files.lock = (work) => {
      disk.stored = theirs;
      return lock(work);
    };
    await expect(refreshOn(disk)("old")).resolves.toBe("theirs");
  });
});
