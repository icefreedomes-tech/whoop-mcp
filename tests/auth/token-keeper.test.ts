import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTokenKeeper, type TokenKeeper } from "../../src/auth/token-keeper.js";
import type { OAuthTokens } from "../../src/auth/token-store.js";

function tokens(name: string): OAuthTokens {
  return {
    access_token: `access-${name}`,
    refresh_token: `refresh-${name}`,
    expires_at: 1_800_000_000_000,
    token_type: "Bearer",
  };
}

/** A disk that fails a given number of writes. */
function disk(
  stored: OAuthTokens | null,
  failures = 0
): {
  state: { stored: OAuthTokens | null; failures: number; writes: string[] };
  keeper: TokenKeeper;
  logger: Record<"info" | "error", ReturnType<typeof vi.fn>>;
} {
  const state = { stored, failures, writes: [] as string[] };
  const logger = { info: vi.fn(), error: vi.fn() };
  const keeper = createTokenKeeper({
    load: async () => state.stored,
    save: async (next) => {
      state.writes.push(next.access_token);
      if (state.failures > 0) {
        state.failures--;
        throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      }
      state.stored = next;
    },
    logger,
  });
  return { state, keeper, logger };
}

describe("token keeper", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads what is stored", async () => {
    const { keeper } = disk(tokens("old"));
    expect(await keeper.load()).toEqual(tokens("old"));
  });

  it("stores new tokens before it answers", async () => {
    const { keeper, state } = disk(tokens("old"));
    await keeper.keep(tokens("new"));
    expect(state.stored).toEqual(tokens("new"));
  });

  // WHOOP has already cancelled the old refresh token by then: going back to
  // the file would lose the authorization for good.
  it("goes on with new tokens that could not be stored", async () => {
    const { keeper, state } = disk(tokens("old"), 1);
    await keeper.keep(tokens("new"));
    expect(state.stored).toEqual(tokens("old"));
    expect(await keeper.load()).toEqual(tokens("new"));
  });

  it("repeats the write until it succeeds", async () => {
    const { keeper, state } = disk(tokens("old"), 5);
    await keeper.keep(tokens("new"));

    const seen: number[] = [];
    for (const wait of [1_000, 5_000, 30_000, 60_000, 60_000]) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      seen.push(state.writes.length);
      await vi.advanceTimersByTimeAsync(1);
    }

    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(state.stored).toEqual(tokens("new"));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(state.writes).toHaveLength(6);
  });

  it("reads the file again once the write went through", async () => {
    const { keeper, state } = disk(tokens("old"), 1);
    await keeper.keep(tokens("new"));
    await vi.advanceTimersByTimeAsync(1_000);
    state.stored = tokens("from setup");
    expect(await keeper.load()).toEqual(tokens("from setup"));
  });

  it("never writes older tokens after newer ones", async () => {
    const { keeper, state } = disk(tokens("old"), 1);
    await keeper.keep(tokens("first"));
    await keeper.keep(tokens("second"));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(state.writes).toEqual(["access-first", "access-second"]);
    expect(state.stored).toEqual(tokens("second"));
  });

  it("writes one after the other", async () => {
    const finish: Array<() => void> = [];
    const started: string[] = [];
    const keeper = createTokenKeeper({
      load: async () => null,
      save: (next) => {
        started.push(next.access_token);
        return new Promise((resolve) => finish.push(resolve));
      },
    });
    const first = keeper.keep(tokens("first"));
    await vi.advanceTimersByTimeAsync(0);
    const second = keeper.keep(tokens("second"));
    await vi.advanceTimersByTimeAsync(0);

    expect(started).toEqual(["access-first"]);
    finish[0]!();
    await first;
    expect(await keeper.load()).toEqual(tokens("second"));
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(["access-first", "access-second"]);
    finish[1]!();
    await second;
  });

  it("tries once more at shutdown, without waiting for its turn", async () => {
    const { keeper, state } = disk(tokens("old"), 1);
    await keeper.keep(tokens("new"));
    await keeper.flush();
    expect(state.stored).toEqual(tokens("new"));
    await keeper.flush();
    expect(state.writes).toHaveLength(2);
  });

  it("says at once when WHOOP gave no new refresh token", async () => {
    const { keeper, logger, state } = disk(tokens("old"));
    await keeper.keep({ ...tokens("new"), refresh_token: "" });
    expect(state.stored).toMatchObject({ access_token: "access-new", refresh_token: "" });
    expect(logger.error).toHaveBeenCalledOnce();
    const said = JSON.stringify(logger.error.mock.calls);
    expect(said).toMatch(/new authorization/);
    expect(said).not.toMatch(/access-new/);
  });

  it("says what went wrong without the tokens themselves", async () => {
    const { keeper, logger } = disk(tokens("old"), 1);
    await keeper.keep(tokens("new"));
    expect(logger.error).toHaveBeenCalledOnce();
    const said = JSON.stringify(logger.error.mock.calls);
    expect(said).toContain("ENOSPC");
    expect(said).not.toMatch(/access-|refresh-/);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(logger.info).toHaveBeenCalledOnce();
  });
});
