/**
 * Aggregate mode as a client meets it: no figure of a single day, however short
 * the period asked for, and no promise of anything the mode does not give.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWhoopServer } from "../../src/server.js";
import { AGGREGATE_RULE } from "../../src/tools/aggregate-minimum.js";
import { createFakeWhoop, type WhoopWorld } from "../helpers/fake-whoop.js";
import { GOLDEN_NOW, regularWorld } from "../helpers/golden-worlds.js";

type Answer = Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({ now: GOLDEN_NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function connect(world: WhoopWorld): Promise<Client> {
  const { server } = createWhoopServer(createFakeWhoop(world), { privacyMode: "aggregate" });
  const client = new Client({ name: "aggregate-test", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

/** The answer, the same in both of its forms. */
async function ask(world: WhoopWorld, name: string, args: Answer = {}): Promise<Answer> {
  const client = await connect(world);
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content as Array<{ text: string }>;
  expect(result.isError, content!.text).not.toBe(true);
  expect(JSON.parse(content!.text)).toEqual(result.structuredContent);
  return result.structuredContent as Answer;
}

/** The regular account, worn for its latest nights only. */
function firstNights(nights: number): WhoopWorld {
  const world = regularWorld();
  world.cycles.splice(nights);
  world.recoveries.splice(nights);
  const ids = new Set(world.cycles.map((cycle) => cycle.id));
  world.sleeps = world.sleeps.filter((sleep) => ids.has(sleep.cycle_id!));
  const since = world.cycles.at(-1)!.start;
  world.workouts = world.workouts.filter((workout) => workout.start >= since);
  return world;
}

/** Every number of an answer with its path, but for the counts and the block on quality. */
function figures(value: unknown, path = ""): string[] {
  const counts =
    /[._](days|count|analyzed|size)$|measured_days\.|^\.data_quality|^\.workouts\.count$/;
  if (counts.test(path)) return [];
  if (typeof value === "number") return [`${path} = ${value}`];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => figures(child, `${path}.${key}`));
}

/** Two periods to compare, each from its first to its last day. */
function periods([aStart, aEnd]: string[], [bStart, bEnd]: string[]): Answer {
  return {
    period_a_start: aStart,
    period_a_end: aEnd,
    period_b_start: bStart,
    period_b_end: bEnd,
  };
}

const CALLS: Array<[string, Answer]> = [
  ["get_weekly_summary", {}],
  ["compare_periods", periods(["2026-04-13", "2026-04-13"], ["2026-04-14", "2026-04-15"])],
  ["get_trend", { metric: "recovery", days: 7 }],
  ["get_trend", { metric: "sleep_duration", days: 7 }],
  ["get_baselines", {}],
  ["get_sleep_debt", {}],
];

describe("aggregate mode with fewer than four measured days", () => {
  it.each(CALLS)("gives counts and no figure: %s %j", async (tool, args) => {
    const answer = await ask(firstNights(3), tool, args);

    expect(figures(answer)).toEqual([]);
    expect(JSON.stringify(answer)).not.toContain('"status":"available","total');
  });

  it("cannot be asked for one day after another", async () => {
    for (const [first, second] of [
      ["2026-04-08", "2026-04-09"],
      ["2026-04-10", "2026-04-11"],
    ]) {
      const { recovery, sleep, strain } = await ask(
        regularWorld(),
        "compare_periods",
        periods([first!, first!], [second!, second!])
      );
      expect(recovery).toEqual({
        period_a_avg: null,
        period_a_measured_days: 1,
        period_b_avg: null,
        period_b_measured_days: 1,
        change_pct: null,
        direction: null,
      });
      expect(figures({ sleep, strain })).toEqual([]);
    }
  });

  it("hides the short period of a comparison, and the change with it", async () => {
    const { recovery } = await ask(
      regularWorld(),
      "compare_periods",
      periods(["2026-04-06", "2026-04-12"], ["2026-04-13", "2026-04-15"])
    );

    expect(recovery).toMatchObject({
      period_a_avg: expect.closeTo(63.714, 3),
      period_b_avg: null,
      change_pct: null,
      direction: null,
    });
  });

  it("says insufficient_data for three nights of sleep debt", async () => {
    expect(await ask(firstNights(3), "get_sleep_debt")).toMatchObject({
      nights_analyzed: 3,
      status: "insufficient_data",
    });
  });

  it("keeps the figures of fewer than four workouts back, but not that there were none", async () => {
    const few = await ask(firstNights(5), "get_weekly_summary", { week_start: "2026-04-11" });
    expect(few.workouts).toMatchObject({
      scored_count: 3,
      average_strain: null,
      max_strain: null,
      total_calories_kj: null,
    });

    const world = firstNights(5);
    world.workouts = [];
    const none = await ask(world, "get_weekly_summary", { week_start: "2026-04-11" });
    expect(none.workouts).toMatchObject({ count: 0, total_calories_kj: 0, totals_complete: true });
  });
});

describe("get_baselines in aggregate mode", () => {
  /** Every date of an answer, so a day nobody asked about cannot hide in it. */
  const datesIn = (answer: Answer): string[] => [
    ...new Set(JSON.stringify(answer).match(/\d{4}-\d\d-\d\d/g)),
  ];

  /** The account with the nights of these numbers only, today's being number 0. */
  function onlyNights(numbers: number[]): WhoopWorld {
    const world = regularWorld();
    const kept = <T>(records: T[]): T[] => numbers.map((night) => records[night]!);
    return {
      cycles: kept(world.cycles),
      sleeps: kept(world.sleeps),
      recoveries: kept(world.recoveries),
      workouts: [],
    };
  }

  it.each([[[6]], [[0, 6]], [[6, 9]], [[3, 6, 9]], [[]]])(
    "tells the days asked about, not the measured ones: %j",
    async (nights) => {
      const answer = await ask(onlyNights(nights), "get_baselines", { baseline_days: 30 });

      expect(answer.period).toEqual({ start: "2026-03-16", end: "2026-04-14" });
      // The period, the same with today, and the time of the answer.
      expect(datesIn(answer).sort()).toEqual(["2026-03-16", "2026-04-14", "2026-04-15"]);
    }
  );
});

describe("aggregate mode with four measured days", () => {
  it("answers as the standard mode does", async () => {
    const world = firstNights(4);

    const { recovery } = await ask(
      firstNights(8),
      "compare_periods",
      periods(["2026-04-08", "2026-04-11"], ["2026-04-12", "2026-04-15"])
    );
    expect(recovery).toMatchObject({
      period_a_avg: 60.25,
      period_b_avg: 63.75,
      direction: "improved",
    });
    expect(await ask(world, "get_trend", { metric: "recovery", days: 7 })).toMatchObject({
      status: "available",
      statistics: { mean: 63.75 },
    });
    expect(await ask(world, "get_sleep_debt")).toMatchObject({
      status: "available",
      avg_nightly_debt_hours: expect.any(Number),
    });
  });
});

describe("aggregate mode explains itself", () => {
  it.each(CALLS)("in the notes of %s %j", async (tool, args) => {
    const { data_quality } = await ask(regularWorld(), tool, args);

    expect((data_quality as { limitations: string[] }).limitations).toContain(AGGREGATE_RULE);
    expect(AGGREGATE_RULE).toContain("not anonymity");
  });

  it("describes what the tools give in this mode, not in the standard one", async () => {
    const { tools } = await (await connect(regularWorld())).listTools();

    for (const { name, description } of tools) {
      expect(description, name).toContain(AGGREGATE_RULE);
      // Left out of the answers of this mode, so not to be promised.
      expect(description, name).not.toMatch(
        /latest|\bstanding debt|anomal|[Vv]alues and their dates|the values and|nightly sleep deficits/
      );
    }
  });
});
