import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  getRecoveryCollection,
  type OrderedRecoveries as RecoveryCollection,
} from "../../src/tools/get-recovery.js";
import type { WhoopClient } from "../../src/api/client.js";
import { WhoopApiError } from "../../src/api/errors.js";
import { ENDPOINT_RECOVERY } from "../../src/api/endpoints.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";
import { createMockClient } from "../helpers/mock-client.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const RECOVERY_FIXTURE: RecoveryCollection = {
  records: [
    {
      cycle_id: 100,
      sleep_id: "sleep-1",
      user_id: 12345,
      created_at: "2026-04-10T08:00:00.000Z",
      updated_at: "2026-04-10T08:30:00.000Z",
      score_state: "SCORED",
      score: {
        user_calibrating: false,
        recovery_score: 85,
        resting_heart_rate: 52,
        hrv_rmssd_milli: 65.3,
        spo2_percentage: 97.5,
        skin_temp_celsius: 33.2,
      },
    },
  ],
  next_token: "abc123",
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("getRecoveryCollection", () => {
  it("calls the recovery endpoint with no query params when none provided", async () => {
    const client = createMockClient(RECOVERY_FIXTURE);

    await getRecoveryCollection(client, {});

    expect(client.get).toHaveBeenCalledWith(ENDPOINT_RECOVERY);
  });

  it("includes start param in query string", async () => {
    const client = createMockClient(RECOVERY_FIXTURE);

    await getRecoveryCollection(client, {
      start: "2026-04-01T00:00:00.000Z",
    });

    expect(client.get).toHaveBeenCalledWith(
      `${ENDPOINT_RECOVERY}?start=2026-04-01T00%3A00%3A00.000Z`
    );
  });

  it("includes end param in query string", async () => {
    const client = createMockClient(RECOVERY_FIXTURE);

    await getRecoveryCollection(client, {
      end: "2026-04-10T00:00:00.000Z",
    });

    expect(client.get).toHaveBeenCalledWith(
      `${ENDPOINT_RECOVERY}?end=2026-04-10T00%3A00%3A00.000Z`
    );
  });

  it("includes limit param in query string", async () => {
    const client = createMockClient(RECOVERY_FIXTURE);

    await getRecoveryCollection(client, { limit: 5 });

    expect(client.get).toHaveBeenCalledWith(`${ENDPOINT_RECOVERY}?limit=5`);
  });

  it("includes nextToken param in query string", async () => {
    const client = createMockClient(RECOVERY_FIXTURE);

    await getRecoveryCollection(client, { nextToken: "token123" });

    expect(client.get).toHaveBeenCalledWith(`${ENDPOINT_RECOVERY}?nextToken=token123`);
  });

  it("includes all params in query string when all provided", async () => {
    const client = createMockClient(RECOVERY_FIXTURE);

    await getRecoveryCollection(client, {
      start: "2026-04-01T00:00:00.000Z",
      end: "2026-04-10T00:00:00.000Z",
      limit: 25,
      nextToken: "page2",
    });

    const calledPath = (client.get as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    const url = new URL(calledPath, "https://placeholder.test");

    expect(url.pathname).toBe(ENDPOINT_RECOVERY);
    expect(url.searchParams.get("start")).toBe("2026-04-01T00:00:00.000Z");
    expect(url.searchParams.get("end")).toBe("2026-04-10T00:00:00.000Z");
    expect(url.searchParams.get("limit")).toBe("25");
    expect(url.searchParams.get("nextToken")).toBe("page2");
  });

  it("omits undefined params from query string", async () => {
    const client = createMockClient(RECOVERY_FIXTURE);

    await getRecoveryCollection(client, {
      start: "2026-04-01T00:00:00.000Z",
      limit: undefined,
    });

    const calledPath = (client.get as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;

    expect(calledPath).not.toContain("limit");
    expect(calledPath).not.toContain("end");
    expect(calledPath).not.toContain("nextToken");
  });

  it("returns the recovery collection from the API", async () => {
    const client = createMockClient(RECOVERY_FIXTURE);

    const result = await getRecoveryCollection(client, {});

    expect(result).toEqual(RECOVERY_FIXTURE);
  });

  it("calls the endpoint exactly once", async () => {
    const client = createMockClient(RECOVERY_FIXTURE);

    await getRecoveryCollection(client, {});

    expect(client.get).toHaveBeenCalledTimes(1);
  });

  it("propagates API errors", async () => {
    const client = createMockClient(undefined);
    (client.get as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("WHOOP API error: 429 Too Many Requests")
    );

    await expect(getRecoveryCollection(client, {})).rejects.toThrow(
      "WHOOP API error: 429 Too Many Requests"
    );
  });
});

// Seen live on 2026-12-25: cycle ids had turned negative, WHOOP sorted a page of
// twelve by signed id, and the oldest night came first.
describe("order of a page of recoveries", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function spied(world: WhoopWorld): WhoopClient & { paths: () => string[] } {
    const client = createFakeWhoop(world);
    const { mock } = vi.spyOn(client, "get");
    return { get: client.get, paths: () => mock.calls.map(([path]) => path) };
  }

  /** Days on which the nights of these recoveries ended. */
  function wakeTimes(world: WhoopWorld, page: RecoveryCollection): string[] {
    const ends = new Map(world.sleeps.map((sleep) => [sleep.id, sleep.end]));
    return page.records.map((record) => ends.get(record.sleep_id)!);
  }

  const newestFirst = (times: string[]): string[] => [...times].sort().reverse();

  it("follows the nights where the cycle ids change their sign", async () => {
    const world = regularWorld();
    const page = await getRecoveryCollection(createFakeWhoop(world), { limit: 12 });

    const times = wakeTimes(world, page);
    expect(page.records.some((record) => record.cycle_id > 0)).toBe(true);
    expect(page.records.some((record) => record.cycle_id < 0)).toBe(true);
    expect(times).toEqual(newestFirst(times));
    expect(page.next_token).toBe("12");
    expect(page).not.toHaveProperty("warnings");
  });

  it("reads the sleeps of the page together, and none for a single record", async () => {
    const page = spied(regularWorld());
    await getRecoveryCollection({ get: page.get }, { limit: 12 });
    expect(page.paths().map((path) => path.split("?")[0])).toEqual([
      "/v2/recovery",
      "/v2/activity/sleep",
    ]);

    const single = spied(regularWorld());
    await getRecoveryCollection({ get: single.get }, { limit: 1 });
    expect(single.paths()).toHaveLength(1);
  });

  it("goes by the night, not by when WHOOP wrote or rescored the recovery", async () => {
    const world = regularWorld();
    const [latest, , older] = world.recoveries;
    latest!.created_at = "2026-04-10T08:00:00.000Z";
    older!.updated_at = "2026-04-15T12:59:00.000Z";

    const page = await getRecoveryCollection(createFakeWhoop(world), { limit: 4 });

    const times = wakeTimes(world, page);
    expect(times).toEqual(newestFirst(times));
  });

  it("goes by the latest version of a night, wherever the earlier one is listed", async () => {
    const world = regularWorld();
    const night = world.sleeps.find((sleep) => sleep.id === world.recoveries[2]!.sleep_id)!;
    const earlier = {
      ...structuredClone(night),
      end: "2026-04-15T12:00:00.000Z",
      updated_at: "2026-04-01T08:00:00.000Z",
    };
    const expected = await getRecoveryCollection(createFakeWhoop(world), { limit: 6 });

    for (const sleeps of [
      [earlier, ...world.sleeps],
      [...world.sleeps, earlier],
    ]) {
      const client = createFakeWhoop({ ...world, sleeps });
      expect(await getRecoveryCollection(client, { limit: 6 })).toEqual(expected);
    }
  });

  it("asks by id for a night that was synced long after it was slept", async () => {
    const world = regularWorld();
    const late = world.recoveries.slice(0, 3);
    for (const record of late) record.created_at = "2026-04-25T08:00:00.000Z";
    world.recoveries = late;
    const { get, paths } = spied(world);

    const page = await getRecoveryCollection({ get }, {});

    const times = wakeTimes(world, page);
    expect(times).toEqual(newestFirst(times));
    expect(paths().filter((path) => path.startsWith("/v2/activity/sleep/"))).toHaveLength(3);
  });

  /** A page whose nights all have to be asked for by id; `answer` gives each of them. */
  async function askedOneByOne(
    answer: (sleep: { id: string; end: string }) => Promise<unknown>,
    nights = 12
  ): Promise<{ page: RecoveryCollection; asked: string[]; most: number }> {
    const world = regularWorld();
    world.recoveries = world.recoveries.slice(0, nights);
    for (const record of world.recoveries) record.created_at = "2026-04-25T08:00:00.000Z";
    const { get } = createFakeWhoop(world);
    const asked: string[] = [];
    let [running, most] = [0, 0];
    const page = await getRecoveryCollection(
      {
        get: async <T>(path: string): Promise<T> => {
          if (!path.startsWith("/v2/activity/sleep/")) return get<T>(path);
          asked.push(path);
          most = Math.max(most, ++running);
          await new Promise((resolve) => setImmediate(resolve));
          const sleep = await get<{ id: string; end: string }>(path);
          return (await answer(sleep).finally(() => running--)) as T;
        },
      },
      { limit: nights }
    );
    return { page, asked, most };
  }

  it("asks for a few nights at a time, and for each of them", async () => {
    const { page, asked, most } = await askedOneByOne(async (sleep) => sleep);
    expect(new Set(asked).size).toBe(12);
    expect(asked).toHaveLength(12);
    expect(most).toBe(4);
    expect(page).not.toHaveProperty("warnings");
  });

  it("asks for no more than half a page one by one, and says what is left", async () => {
    const { page, asked } = await askedOneByOne(async (sleep) => sleep, 25);
    expect(asked).toHaveLength(12);
    expect(page.records).toHaveLength(25);
    expect(page.warnings).toEqual([expect.stringMatching(/^The nights of 13 of 25 records/)]);
  });

  it("does not go on asking once WHOOP fails", async () => {
    const { page, asked } = await askedOneByOne(() => Promise.reject(new Error("down")));
    expect(asked).toHaveLength(4);
    expect(page.warnings).toEqual([expect.stringMatching(/^The nights of 12 of 12 records/)]);
  });

  it("stops the other reads after one failure", async () => {
    let count = 0;
    const { page, asked } = await askedOneByOne(async (sleep) => {
      if (++count === 1) throw new Error("down");
      return sleep;
    });
    // The three that were under way may each have begun one more
    expect(asked.length).toBeLessThanOrEqual(7);
    expect(page.warnings).toHaveLength(1);
  });

  it("goes on after a night that is gone or cannot be read", async () => {
    let count = 0;
    const { page, asked } = await askedOneByOne(async (sleep) => {
      count++;
      if (count === 1) throw new WhoopApiError(404, "Not Found", null);
      return count === 2 ? { ...sleep, end: "never" } : sleep;
    });
    expect(asked).toHaveLength(12);
    expect(page.warnings).toEqual([expect.stringMatching(/^The nights of 2 of 12 records/)]);
  });

  it("puts a page of two in order", async () => {
    const world = regularWorld();
    world.recoveries = [world.recoveries[1]!, world.recoveries[0]!];
    const times = wakeTimes(world, await getRecoveryCollection(createFakeWhoop(world), {}));
    expect(times).toEqual(["2026-04-15T05:30:00.000Z", "2026-04-14T05:45:00.000Z"]);
  });

  it("puts several without a readable sleep last, as WHOOP lists them", async () => {
    const world = regularWorld();
    world.recoveries = world.recoveries.slice(0, 5);
    const [first, , third] = world.recoveries;
    const lost = [first!.sleep_id, third!.sleep_id];
    world.sleeps = world.sleeps.filter((sleep) => !lost.includes(sleep.id));
    const page = await getRecoveryCollection(createFakeWhoop(world), {});
    expect(page.records.map((record) => record.sleep_id).slice(-2)).toEqual(lost);
    const times = wakeTimes(world, page).slice(0, 3);
    expect(times).toEqual(newestFirst(times));
  });

  it("puts a recovery without a readable sleep after the dated ones", async () => {
    const world = regularWorld();
    const lost = world.recoveries[0]!;
    const { get } = spied(world);
    const page = await getRecoveryCollection(
      {
        get: async <T>(path: string): Promise<T> => {
          const answer = (await get(path)) as { records?: Array<{ id?: string }> };
          if (path.includes(lost.sleep_id)) throw new Error("gone");
          if (path.startsWith("/v2/activity/sleep?"))
            answer.records = answer.records?.filter((sleep) => sleep.id !== lost.sleep_id);
          return answer as T;
        },
      },
      { limit: 12 }
    );

    expect(page.records).toHaveLength(12);
    expect(page.records.at(-1)).toEqual(lost);
    expect(page.warnings).toEqual([expect.stringMatching(/^The nights of 1 of 12 records/)]);
    const times = wakeTimes(world, page).slice(0, -1);
    expect(times).toEqual(newestFirst(times));
  });

  it("still answers, in WHOOP's order, when the sleeps cannot be read", async () => {
    const world = { ...regularWorld(), outages: ["/v2/activity/sleep"] };
    const { get, paths } = spied(world);

    const page = await getRecoveryCollection({ get }, { limit: 12 });

    const ids = page.records.map((record) => record.cycle_id);
    expect(ids).toEqual([...ids].sort((left, right) => right - left));
    expect(page.warnings).toEqual([expect.stringMatching(/^The nights of 12 of 12 records/)]);
    expect(paths().filter((path) => path.startsWith("/v2/activity/sleep/"))).toEqual([]);
  });

  it("leaves a page it cannot read to the output contract", async () => {
    const broken = { records: [{ cycle_id: 1 }, null], next_token: null };

    expect(await getRecoveryCollection(createMockClient(broken), {})).toEqual(broken);
    expect(await getRecoveryCollection(createMockClient({}), {})).toEqual({});
  });
});
