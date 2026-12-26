import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WhoopNetworkError, WhoopTokenError } from "../../src/api/errors.js";
import { createTokenKeeper, type TokenKeeper } from "../../src/auth/token-keeper.js";
import type { OAuthTokens } from "../../src/auth/token-store.js";
import { createTokenDisk, type TokenDisk } from "../helpers/token-disk.js";

function tokens(name: string): OAuthTokens {
  return {
    access_token: `access-${name}`,
    refresh_token: `refresh-${name}`,
    expires_at: Date.now() + 3_600_000,
    token_type: "Bearer",
  };
}

type Said = Record<"info" | "warn" | "error", ReturnType<typeof vi.fn>>;

/** A process with its own keeper; several may share one disk. */
function processOn(disk: TokenDisk): { keeper: TokenKeeper; logger: Said } {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { keeper: createTokenKeeper(disk.files, logger), logger };
}

const OLD = "access-old";

describe("token keeper", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-04-14T10:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("storing", () => {
    it("reads what is stored", async () => {
      const { keeper } = processOn(createTokenDisk(tokens("old")));
      expect(await keeper.load()).toEqual(tokens("old"));
    });

    it("stores new tokens before it answers", async () => {
      const disk = createTokenDisk(tokens("old"));
      await processOn(disk).keeper.renew(OLD, async () => tokens("new"));
      expect(disk).toMatchObject({ stored: tokens("new"), sent: undefined });
    });

    // WHOOP has already cancelled the old refresh token by then: going back to
    // the file would lose the authorization for good.
    it("goes on with new tokens that could not be stored", async () => {
      const disk = createTokenDisk(tokens("old"), 9);
      const { keeper } = processOn(disk);
      expect(await keeper.renew(OLD, async () => tokens("new"))).toEqual(tokens("new"));
      expect(disk.stored).toEqual(tokens("old"));
      expect(await keeper.load()).toEqual(tokens("new"));
      const exchange = vi.fn();
      expect(await keeper.renew(OLD, exchange)).toEqual(tokens("new"));
      expect(exchange).not.toHaveBeenCalled();
    });

    it("tells whether everything is stored", async () => {
      const disk = createTokenDisk(tokens("old"), 2);
      const { keeper } = processOn(disk);
      expect(await keeper.flush()).toBe(true);
      await keeper.renew(OLD, async () => tokens("new"));
      expect(await keeper.flush()).toBe(false);
      expect(await keeper.flush()).toBe(true);
      expect(disk.stored).toEqual(tokens("new"));
    });

    it("repeats the write until it succeeds", async () => {
      const disk = createTokenDisk(tokens("old"), 5);
      await processOn(disk).keeper.renew(OLD, async () => tokens("new"));

      const seen: number[] = [];
      for (const wait of [1_000, 5_000, 30_000, 60_000, 60_000]) {
        await vi.advanceTimersByTimeAsync(wait - 1);
        seen.push(disk.writes.length);
        await vi.advanceTimersByTimeAsync(1);
      }

      expect(seen).toEqual([1, 2, 3, 4, 5]);
      expect(disk).toMatchObject({ stored: { access_token: "access-new" }, sent: undefined });
      await vi.advanceTimersByTimeAsync(600_000);
      expect(disk.writes).toHaveLength(6);
    });

    it("reads the file again once the write went through", async () => {
      const disk = createTokenDisk(tokens("old"), 1);
      const { keeper } = processOn(disk);
      await keeper.renew(OLD, async () => tokens("new"));
      await vi.advanceTimersByTimeAsync(1_000);
      disk.stored = tokens("from setup");
      expect(await keeper.load()).toEqual(tokens("from setup"));
    });

    it("tries once more at shutdown, without waiting for its turn", async () => {
      const disk = createTokenDisk(tokens("old"), 1);
      const { keeper } = processOn(disk);
      await keeper.renew(OLD, async () => tokens("new"));
      await keeper.flush();
      expect(disk.stored).toEqual(tokens("new"));
      await keeper.flush();
      expect(disk.writes).toHaveLength(2);
    });

    it("waits at shutdown for the answer to a refresh token that was sent", async () => {
      const disk = createTokenDisk(tokens("old"));
      const { keeper } = processOn(disk);
      let answer = (_tokens: OAuthTokens): void => {};
      const renewed = keeper.renew(OLD, () => new Promise((resolve) => (answer = resolve)));
      await vi.waitFor(() => expect(disk.sent).toBe("refresh-old"));
      const stopped = keeper.flush().then(() => disk.stored);
      answer(tokens("new"));
      expect(await stopped).toEqual(tokens("new"));
      await renewed;
    });

    it("tries again when the lock could not be had for the write", async () => {
      const disk = createTokenDisk(tokens("old"), 1);
      const { keeper, logger } = processOn(disk);
      await keeper.renew(OLD, async () => tokens("new"));
      const { lock } = disk.files;
      disk.files.lock = () => Promise.reject(new WhoopTokenError("no lock", "blocked"));
      await keeper.flush();
      expect(logger.error).toHaveBeenLastCalledWith(
        expect.stringContaining("not stored"),
        expect.objectContaining({ reason: "no lock" })
      );
      disk.files.lock = lock;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(disk.stored).toMatchObject({ access_token: "access-new" });
    });

    it("says at once when WHOOP gave no new refresh token", async () => {
      const disk = createTokenDisk(tokens("old"));
      const { keeper, logger } = processOn(disk);
      await keeper.renew(OLD, async () => ({ ...tokens("new"), refresh_token: "" }));
      expect(disk.stored).toMatchObject({ access_token: "access-new", refresh_token: "" });
      expect(logger.error).toHaveBeenCalledOnce();
      const said = JSON.stringify(logger.error.mock.calls);
      expect(said).toMatch(/new authorization/);
      expect(said).not.toMatch(/access-new/);
    });

    it("says what went wrong without the tokens themselves", async () => {
      const { keeper, logger } = processOn(createTokenDisk(tokens("old"), 1));
      await keeper.renew(OLD, async () => tokens("new"));
      expect(logger.error).toHaveBeenCalledOnce();
      const said = JSON.stringify(logger.error.mock.calls);
      expect(said).toContain("ENOSPC");
      expect(said).not.toMatch(/access-|refresh-/);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(logger.info).toHaveBeenCalledOnce();
    });
  });

  describe("a refresh token is sent once", () => {
    it("is noted as sent before WHOOP is asked", async () => {
      const disk = createTokenDisk(tokens("old"));
      await processOn(disk).keeper.renew(OLD, async (refreshToken) => {
        expect([refreshToken, disk.sent]).toEqual(["refresh-old", "refresh-old"]);
        return tokens("new");
      });
      expect.assertions(1);
    });

    it.each(["markSent", "stored"] as const)("is not sent when %s fails", async (name) => {
      const disk = createTokenDisk(tokens("old"));
      disk.broken[name] = "EACCES";
      const exchange = vi.fn();
      await expect(processOn(disk).keeper.renew(OLD, exchange)).rejects.toMatchObject({
        kind: "blocked",
        message: expect.stringContaining("(EACCES)"),
      });
      expect(exchange).not.toHaveBeenCalled();
    });

    it.each([
      ["nothing tells what became of it", new WhoopTokenError("no answer", "unknown")],
      ["something unforeseen happened", new TypeError("a bug")],
    ])("is not sent again after %s, by no process", async (_what, lost) => {
      const disk = createTokenDisk(tokens("old"));
      const first = processOn(disk).keeper;
      await expect(first.renew(OLD, () => Promise.reject(lost))).rejects.toBe(lost);
      const exchange = vi.fn();
      for (const { keeper } of [{ keeper: first }, processOn(disk)]) {
        await expect(keeper.renew(OLD, exchange)).rejects.toMatchObject({ kind: "unknown" });
      }
      expect(exchange).not.toHaveBeenCalled();
      expect(disk.stored).toEqual(tokens("old"));
    });

    it.each([
      new WhoopNetworkError(new TypeError("fetch failed")),
      new WhoopTokenError("429", "unavailable"),
      new WhoopTokenError("bad client", "misconfigured"),
    ])("may be sent again after %s", async (error) => {
      const disk = createTokenDisk(tokens("old"));
      const { keeper } = processOn(disk);
      await expect(keeper.renew(OLD, () => Promise.reject(error))).rejects.toBe(error);
      expect(disk.sent).toBeUndefined();
      expect(await keeper.renew(OLD, async () => tokens("new"))).toEqual(tokens("new"));
    });

    it("is not sent while the tokens before are not stored", async () => {
      const disk = createTokenDisk(tokens("old"), 9);
      const { keeper } = processOn(disk);
      await keeper.renew(OLD, async () => tokens("new"));
      const exchange = vi.fn();
      await expect(keeper.renew("access-new", exchange)).rejects.toMatchObject({ kind: "blocked" });
      expect(exchange).not.toHaveBeenCalled();
      expect(disk.sent).toBe("refresh-old");
    });
  });

  describe("two processes on one disk", () => {
    /** The first has renewed the tokens, and its disk failed at the wrong moment. */
    async function firstCannotStore(): Promise<{
      disk: TokenDisk;
      first: TokenKeeper;
      said: Said;
    }> {
      const disk = createTokenDisk(tokens("old"), 1);
      const { keeper: first, logger } = processOn(disk);
      await first.renew(OLD, async () => tokens("first"));
      return { disk, first, said: logger };
    }

    it("the second does not send the token that the first has spent", async () => {
      const { disk } = await firstCannotStore();
      const exchange = vi.fn();
      const second = processOn(disk).keeper;
      await expect(second.renew(OLD, exchange)).rejects.toMatchObject({ kind: "unknown" });
      expect(exchange).not.toHaveBeenCalled();
    });

    it.each([
      ["at its next attempt", () => vi.advanceTimersByTimeAsync(1_000)],
      ["at shutdown", (first: TokenKeeper) => first.flush()],
      ["before its next renewal", (first: TokenKeeper) => first.renew(OLD, vi.fn())],
    ])("the first does not write over a newer sign-in %s", async (_when, write) => {
      const { disk, first, said } = await firstCannotStore();
      await processOn(disk).keeper.signIn(async () => tokens("second"));
      await write(first);
      expect(disk.stored).toMatchObject({ access_token: "access-second" });
      expect(await first.load()).toMatchObject({ access_token: "access-second" });
      expect(disk.writes).toEqual(["access-first", "access-second"]);
      expect(said.warn).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(disk.writes).toHaveLength(2);
    });

    // Its lock was taken over meanwhile, as that of a paused computer may be.
    it("an answer that comes late does not replace a newer sign-in", async () => {
      const disk = createTokenDisk(tokens("old"));
      const { keeper } = processOn(disk);
      await keeper.renew(OLD, async () => {
        disk.stored = tokens("second");
        return tokens("late");
      });
      expect(disk.stored).toEqual(tokens("second"));
      expect(await keeper.load()).toEqual(tokens("second"));
    });

    it("a sign-in whose answer comes late does not replace a newer one", async () => {
      const disk = createTokenDisk(tokens("old"));
      const { keeper } = processOn(disk);
      await keeper.signIn(async () => {
        disk.stored = tokens("second");
        return tokens("late");
      });
      expect(disk.stored).toEqual(tokens("second"));
    });

    it("a sign-in that could not be stored does not replace a newer one", async () => {
      const disk = createTokenDisk(null, 1);
      const { keeper } = processOn(disk);
      await keeper.signIn(async () => tokens("first"));
      disk.stored = tokens("second");
      await keeper.flush();
      expect(disk.stored).toEqual(tokens("second"));
    });

    it("a sign-in replaces what stood there and ends the doubt about it", async () => {
      const disk = createTokenDisk(tokens("old"));
      disk.sent = "refresh-old";
      const { keeper } = processOn(disk);
      await keeper.signIn(async () => tokens("new"));
      expect(disk).toMatchObject({ stored: tokens("new"), sent: undefined });
    });

    it("the write is put off while nobody can tell what is stored", async () => {
      const { disk, first } = await firstCannotStore();
      disk.broken.stored = "EBUSY";
      await first.flush();
      expect(disk.writes).toHaveLength(1);
      disk.broken = {};
      await vi.advanceTimersByTimeAsync(5_000);
      expect(disk.stored).toMatchObject({ access_token: "access-first" });
    });
  });
});
