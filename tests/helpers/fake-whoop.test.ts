import { describe, expect, it } from "vitest";
import type { WhoopApiError } from "../../src/api/client.js";
import type { Cycle, PaginatedResponse } from "../../src/api/types.js";
import { createFakeWhoop, type WhoopWorld } from "./fake-whoop.js";

/** Thirty closed days, listed oldest first to prove that the fake sorts them. */
const cycles: Cycle[] = Array.from({ length: 30 }, (_, index) => {
  const day = (offset: number): string =>
    new Date(Date.UTC(2026, 0, 1 + index + offset)).toISOString();
  return {
    id: index + 1,
    user_id: 1,
    created_at: day(0),
    updated_at: day(0),
    start: day(0),
    end: day(1),
    timezone_offset: "+00:00",
    score_state: "SCORED",
  };
});
const world: WhoopWorld = { cycles, sleeps: [], recoveries: [], workouts: [] };

async function ids(query: string): Promise<{ ids: number[]; next: string | null | undefined }> {
  const page = await createFakeWhoop(world).get<PaginatedResponse<Cycle>>(`/v2/cycle${query}`);
  return { ids: page.records.map((cycle) => cycle.id), next: page.next_token };
}

describe("fake WHOOP", () => {
  it("answers newest first, ten records by default, null after the last page", async () => {
    const first = await ids("");
    expect(first.ids).toEqual([30, 29, 28, 27, 26, 25, 24, 23, 22, 21]);
    expect((await ids(`?limit=25&nextToken=${first.next}`)).ids).toHaveLength(20);
    expect((await ids(`?limit=25&nextToken=${first.next}`)).next).toBeNull();
  });

  it("keeps the records that overlap the range", async () => {
    const range = "?start=2026-01-10T12:00:00.000Z&end=2026-01-12T00:00:00.000Z";
    expect((await ids(range)).ids).toEqual([11, 10]);
  });

  it.each([
    ["a bound without an offset", "?start=2026-01-10", 404],
    ["a page over 25 records", "?limit=26", 400],
  ])("refuses %s", async (_, query, status) => {
    await expect(ids(query)).rejects.toMatchObject({
      statusCode: status,
    } satisfies Partial<WhoopApiError>);
  });

  it("answers 404 for an unknown record and 500 during an outage", async () => {
    await expect(createFakeWhoop(world).get("/v2/cycle/99")).rejects.toThrow("404");
    const down = createFakeWhoop({ ...world, outages: ["/v2/cycle"] });
    await expect(down.get("/v2/cycle?limit=5")).rejects.toThrow("500");
  });
});
