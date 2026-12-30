/**
 * Tests for collection-utils.ts — buildCollectionQuery.
 *
 * Covers edge cases: empty params, all params, single param,
 * undefined values omitted, and enhanced date expression resolution.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildCollectionQuery } from "../../src/tools/collection-utils.js";
import { getCycleCollection } from "../../src/tools/get-cycle.js";
import { createFakeWhoop } from "../helpers/fake-whoop.js";
import { regularWorld } from "../helpers/golden-worlds.js";

describe("buildCollectionQuery", () => {
  it.each([
    ["2024-03-03", "2024-02-29"],
    ["2024-03-01", "2024-02-29"],
    ["2024-03-01T04:00+04:00", "2024-03-01T00:00Z"],
    ["2024-02-29T23:59-01:00", "2024-03-01T00:58Z"],
  ])("rejects empty or reversed bounds before requesting data (%s, %s)", async (start, end) => {
    const get = vi.fn();
    await expect(getCycleCollection({ get }, { start, end })).rejects.toThrow(/end/i);
    expect(get).not.toHaveBeenCalled();
  });

  it.each([
    ["2024-02-29", "2024-02-29"],
    ["2024-03-01T00:30+01:00", "2024-02-29T23:31Z"],
    ["2010-01-01", "2026-12-30"],
  ])("keeps a nonempty raw interval (%s, %s)", (start, end) => {
    expect(buildCollectionQuery({ start, end })).toContain("end=");
  });

  it("returns empty string when no params are set", () => {
    expect(buildCollectionQuery({})).toBe("");
  });

  it("returns empty string when all params are undefined", () => {
    expect(
      buildCollectionQuery({
        start: undefined,
        end: undefined,
        limit: undefined,
        nextToken: undefined,
      })
    ).toBe("");
  });

  it("returns query string with all params when all are provided", () => {
    const query = buildCollectionQuery({
      start: "2026-04-01T00:00:00.000Z",
      end: "2026-04-10T00:00:00.000Z",
      limit: 5,
      nextToken: "abc123",
    });

    expect(query).toContain("?");
    const params = new URLSearchParams(query.slice(1));
    expect(params.get("start")).toBe("2026-04-01T00:00:00.000Z");
    expect(params.get("end")).toBe("2026-04-10T00:00:00.000Z");
    expect(params.get("limit")).toBe("5");
    expect(params.get("nextToken")).toBe("abc123");
  });

  it("returns query string with only start when only start is provided", () => {
    const query = buildCollectionQuery({
      start: "2026-04-01T00:00:00.000Z",
    });

    expect(query).toMatch(/^\?start=/);
    const params = new URLSearchParams(query.slice(1));
    expect(params.get("start")).toBe("2026-04-01T00:00:00.000Z");
    expect(params.has("end")).toBe(false);
    expect(params.has("limit")).toBe(false);
    expect(params.has("nextToken")).toBe(false);
  });

  it("returns query string with only end when only end is provided", () => {
    const query = buildCollectionQuery({
      end: "2026-04-10T00:00:00.000Z",
    });

    const params = new URLSearchParams(query.slice(1));
    expect(params.get("end")).toBe("2026-04-10T00:00:00.000Z");
    expect(params.has("start")).toBe(false);
  });

  it("returns query string with only limit when only limit is provided", () => {
    const query = buildCollectionQuery({ limit: 10 });

    const params = new URLSearchParams(query.slice(1));
    expect(params.get("limit")).toBe("10");
    expect(params.has("start")).toBe(false);
    expect(params.has("end")).toBe(false);
    expect(params.has("nextToken")).toBe(false);
  });

  it("returns query string with only nextToken when only nextToken is provided", () => {
    const query = buildCollectionQuery({ nextToken: "page2" });

    const params = new URLSearchParams(query.slice(1));
    expect(params.get("nextToken")).toBe("page2");
    expect(params.has("start")).toBe(false);
  });

  it("omits undefined values from the query string", () => {
    const query = buildCollectionQuery({
      start: "2026-04-01T00:00:00.000Z",
      end: undefined,
      limit: 25,
      nextToken: undefined,
    });

    const params = new URLSearchParams(query.slice(1));
    expect(params.get("start")).toBe("2026-04-01T00:00:00.000Z");
    expect(params.get("limit")).toBe("25");
    expect(params.has("end")).toBe(false);
    expect(params.has("nextToken")).toBe(false);
  });

  it("converts limit number to string in query", () => {
    const query = buildCollectionQuery({ limit: 1 });

    const params = new URLSearchParams(query.slice(1));
    expect(params.get("limit")).toBe("1");
  });

  it("starts with ? when at least one param is set", () => {
    const query = buildCollectionQuery({ limit: 5 });

    expect(query.startsWith("?")).toBe(true);
  });

  describe("enhanced date resolution", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-05-28T12:00:00.000Z"));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("resolves 'today' in start to ISO 8601 start-of-day", () => {
      const query = buildCollectionQuery({ start: "today" });
      const params = new URLSearchParams(query.slice(1));
      expect(params.get("start")).toBe("2026-05-28T00:00:00.000Z");
    });

    // WHOOP leaves out the moment given as end, so a whole day ends with the next one
    it.each([
      ["today", "2026-05-29T00:00:00.000Z"],
      ["yesterday", "2026-05-28T00:00:00.000Z"],
      ["2026-04-30", "2026-05-01T00:00:00.000Z"],
      ["2026-12-31", "2027-01-01T00:00:00.000Z"],
      ["2024-02", "2024-03-01T00:00:00.000Z"],
      ["last week", "2026-05-25T00:00:00.000Z"],
      ["last year", "2026-01-01T00:00:00.000Z"],
    ])("ends '%s' with the first moment of the next day", (end, sent) => {
      const params = new URLSearchParams(buildCollectionQuery({ end }).slice(1));
      expect(params.get("end")).toBe(sent);
    });

    it.each([
      ["2026-05-27T23:59:59.999Z", "2026-05-27T23:59:59.999Z"],
      ["2026-05-27T23:59:59", "2026-05-27T23:59:59Z"],
      ["2026-05-27T00:00:00.000Z", "2026-05-27T00:00:00.000Z"],
      ["2026-05-27T00:00+02:00", "2026-05-27T00:00:00+02:00"],
    ])("ends at the very time %s when one is given", (end, sent) => {
      const params = new URLSearchParams(buildCollectionQuery({ end }).slice(1));
      expect(params.get("end")).toBe(sent);
    });

    it("resolves 'last 7 days' in start to the first of seven dates", () => {
      const query = buildCollectionQuery({ start: "last 7 days" });
      const params = new URLSearchParams(query.slice(1));
      expect(params.get("start")).toBe("2026-05-22T00:00:00.000Z");
    });

    it("passes through ISO 8601 strings unchanged", () => {
      const query = buildCollectionQuery({ start: "2026-04-01T00:00:00.000Z" });
      const params = new URLSearchParams(query.slice(1));
      expect(params.get("start")).toBe("2026-04-01T00:00:00.000Z");
    });

    it("throws InvalidDateExpression for unrecognized expressions", () => {
      expect(() => buildCollectionQuery({ start: "next tuesday" })).toThrow(
        "Unrecognized date expression"
      );
    });
  });
});

describe("a date as the end of a collection", () => {
  /** A cycle that begins in the last millisecond of the 13th and one that begins right after it. */
  const world = { ...regularWorld() };
  const [last, next] = ["2026-04-13T23:59:59.999Z", "2026-04-14T00:00:00.000Z"].map(
    (start, index) => ({ ...world.cycles[0]!, id: -1 - index, start, end: null })
  );
  const starts = async (end: string): Promise<string[]> => {
    const client = createFakeWhoop({ ...world, cycles: [next!, last!] });
    const { records } = await getCycleCollection(client, { end });
    return records.map((record) => record.start);
  };

  it("takes in the whole of that date and nothing of the next", async () => {
    expect(await starts("2026-04-13")).toEqual([last!.start]);
  });

  it("is not the same as its last millisecond, which WHOOP leaves out", async () => {
    expect(await starts("2026-04-13T23:59:59.999Z")).toEqual([]);
  });
});
