import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCallQueue, CallRefusedError } from "../../src/transport/call-queue.js";

const LIMITS = { running: 2, waiting: 2, waitMs: 1000 };
const present = (): AbortSignal => new AbortController().signal;

/** Whether a call was let in, is still waiting, or why it was refused. */
async function stateOf(entry: Promise<unknown>): Promise<string> {
  return Promise.race([
    entry.then(
      () => "running",
      (error: unknown) => (error instanceof CallRefusedError ? error.reason : "other error")
    ),
    new Promise<string>((resolve) => setImmediate(() => resolve("waiting"))),
  ]);
}

describe("call queue", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets calls run at once up to the limit and keeps the next ones waiting", async () => {
    const queue = createCallQueue(LIMITS);
    const calls = [1, 2, 3, 4].map(() => queue.enter(present()));

    expect(await Promise.all(calls.map(stateOf))).toEqual([
      "running",
      "running",
      "waiting",
      "waiting",
    ]);
  });

  it("refuses at once what is beyond the places to wait", async () => {
    const queue = createCallQueue(LIMITS);
    const calls = [1, 2, 3, 4, 5].map(() => queue.enter(present()));

    expect(await stateOf(calls[4]!)).toBe("full");
  });

  it("lets the one in who has waited longest", async () => {
    const queue = createCallQueue(LIMITS);
    const leave = await queue.enter(present());
    await queue.enter(present());
    const third = queue.enter(present());
    const fourth = queue.enter(present());

    leave();

    expect(await stateOf(third)).toBe("running");
    expect(await stateOf(fourth)).toBe("waiting");
  });

  it("frees one place however often a call says it has left", async () => {
    const queue = createCallQueue(LIMITS);
    const leave = await queue.enter(present());
    await queue.enter(present());
    const third = queue.enter(present());
    const fourth = queue.enter(present());

    leave();
    leave();

    expect(await stateOf(third)).toBe("running");
    expect(await stateOf(fourth)).toBe("waiting");
  });

  it("refuses a call that has waited too long, and gives its place in the line away", async () => {
    const queue = createCallQueue(LIMITS);
    await queue.enter(present());
    await queue.enter(present());
    const third = queue.enter(present());
    const refused = stateOf(third);
    await vi.advanceTimersByTimeAsync(LIMITS.waitMs);

    expect(await refused.then(() => stateOf(third))).toBe("waited_too_long");
    const later = [1, 2].map(() => queue.enter(present()));
    expect(await Promise.all(later.map(stateOf))).toEqual(["waiting", "waiting"]);
  });

  it("forgets a caller who has gone while waiting", async () => {
    const queue = createCallQueue(LIMITS);
    const leave = await queue.enter(present());
    await queue.enter(present());
    const caller = new AbortController();
    const third = queue.enter(caller.signal);
    const fourth = queue.enter(present());

    caller.abort();
    leave();

    expect(await stateOf(third)).toBe("gone");
    expect(await stateOf(fourth)).toBe("running");
  });

  it("does not let in a caller who had gone before asking", async () => {
    const queue = createCallQueue(LIMITS);

    expect(await stateOf(queue.enter(AbortSignal.abort()))).toBe("gone");
    const next = [1, 2].map(() => queue.enter(present()));
    expect(await Promise.all(next.map(stateOf))).toEqual(["running", "running"]);
  });

  it("refuses everyone who waits, and everyone after, once it closes", async () => {
    const queue = createCallQueue(LIMITS);
    await queue.enter(present());
    await queue.enter(present());
    const waiting = queue.enter(present());

    queue.close();

    expect(await stateOf(waiting)).toBe("closed");
    expect(await stateOf(queue.enter(present()))).toBe("closed");
  });

  it("has nothing to wait for when no call may run", async () => {
    const queue = createCallQueue({ ...LIMITS, running: 0 });

    expect(await stateOf(queue.enter(present()))).toBe("full");
  });

  it("leaves no timer behind for a call that was let in", async () => {
    const queue = createCallQueue(LIMITS);
    const leave = await queue.enter(present());
    await queue.enter(present());
    const third = queue.enter(present());
    leave();
    await third;

    expect(vi.getTimerCount()).toBe(0);
  });
});
