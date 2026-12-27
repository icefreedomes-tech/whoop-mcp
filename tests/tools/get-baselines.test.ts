import { describe, it, expect } from "vitest";
import { getBaselines } from "../../src/tools/get-baselines.js";
import { WhoopApiError, type WhoopClient } from "../../src/api/client.js";
import {
  analyticsClient,
  ANALYTICS_NOW,
  cycleFixture,
  recoveryFixture,
  sleepFixture,
} from "../helpers/analytics-fixtures.js";

describe("getBaselines", () => {
  // Regression: WHOOP ends a collection with `next_token: null` rather than
  // omitting the field. The page schema rejected null, so every source was
  // marked invalid and every baseline came back empty.
  it("reads collections whose last page carries next_token: null", async () => {
    const collections: Record<string, unknown[]> = {
      "/v2/activity/sleep": Array.from({ length: 40 }, (_, index) => sleepFixture(index)),
      "/v2/cycle": Array.from({ length: 40 }, (_, index) => cycleFixture(index)),
      "/v2/activity/workout": [],
      "/v2/recovery": Array.from({ length: 40 }, (_, index) => recoveryFixture(index)),
    };
    const client = {
      get: async (path: string): Promise<unknown> => {
        const records = collections[path.split("?")[0]!]!;
        if (!records.length) return { records, next_token: null };
        return path.includes("nextToken=")
          ? { records: records.slice(25), next_token: null }
          : { records: records.slice(0, 25), next_token: "page-2" };
      },
    } as unknown as WhoopClient;

    const result = await getBaselines(client, { baseline_days: 60 }, ANALYTICS_NOW);

    for (const source of Object.values(result.data_quality.sources)) {
      expect(source?.status).not.toBe("invalid");
      expect(source?.records_fetched).toBe(40);
    }
    expect(result.metric_status.hrv.status).toBe("available");
    expect(result.metric_status.sleep_hours.status).toBe("available");
  }, 15_000);

  it("excludes latest and current day, uses midrank ties and flags constant baselines", async () => {
    const result = await getBaselines(analyticsClient(), {}, ANALYTICS_NOW);
    expect(result.metrics.hrv).toMatchObject({
      mean: 40,
      latest: 100,
      latest_percentile: 100,
      sample_size: 19,
      constant_baseline: true,
    });
    expect(result.metrics.rhr?.latest_percentile).toBe(50);
    expect(result.data_quality.sources.recovery?.cache_status).toBe("unknown");
    expect(result.disclaimer).toContain("not medical advice");
  });
  it.each([58.4021, 45.123456, 58.405, 42.1])(
    "knows a constant baseline by its values, not by the error of their sum: %d",
    async (value) => {
      const recoveries = Array.from({ length: 31 }, (_, index) => {
        const recovery = recoveryFixture(index);
        recovery.score!.hrv_rmssd_milli = value;
        return recovery;
      });
      const client = analyticsClient(31, { "/v2/recovery": { records: recoveries } });

      const { metrics } = await getBaselines(client, {}, ANALYTICS_NOW);

      expect(metrics.hrv).toMatchObject({
        mean: value,
        median: value,
        std_dev: 0,
        p10: value,
        p90: value,
        latest_percentile: 50,
        constant_baseline: true,
      });
    }
  );

  it("does not call a baseline constant for one value that differs in the last digit", async () => {
    const recoveries = Array.from({ length: 31 }, (_, index) => {
      const recovery = recoveryFixture(index);
      recovery.score!.hrv_rmssd_milli = index === 5 ? 58.4022 : 58.4021;
      return recovery;
    });
    const client = analyticsClient(31, { "/v2/recovery": { records: recoveries } });

    const { metrics } = await getBaselines(client, {}, ANALYTICS_NOW);

    expect(metrics.hrv?.constant_baseline).toBe(false);
    expect(metrics.hrv?.std_dev).toBeGreaterThan(0);
  });

  it("keeps a night with a null respiratory rate and skips only that metric", async () => {
    const sleeps = Array.from({ length: 20 }, (_, index) => sleepFixture(index));
    sleeps[5]!.score!.respiratory_rate = null;
    const client = analyticsClient(20, { "/v2/activity/sleep": { records: sleeps } });

    const result = await getBaselines(client, {}, ANALYTICS_NOW);

    expect(result.metrics.sleep_hours?.sample_size).toBe(19);
    expect(result.metrics.respiratory_rate).toMatchObject({ sample_size: 18, mean: 15 });
    expect(result.data_quality.sources.sleep?.exclusions.invalid ?? 0).toBe(0);
  });
  it("returns null bands below 14 historical points", async () => {
    const result = await getBaselines(analyticsClient(14), {}, ANALYTICS_NOW);
    expect(result.metrics.hrv).toBeNull();
    expect(result.metric_status.hrv).toMatchObject({
      sample_size: 13,
      status: "insufficient_data",
    });
  });
  it("excludes calibration, and ties recoveries to sleeps when cycles are missing", async () => {
    const records = Array.from({ length: 20 }, (_, index) => recoveryFixture(index));
    records[1]!.score!.user_calibrating = true;
    const result = await getBaselines(
      analyticsClient(20, { "/v2/recovery": { records }, "/v2/cycle": { records: [] } }),
      {},
      ANALYTICS_NOW
    );
    // Twenty nights without the latest and the calibrating one.
    expect(result.metrics.hrv).toMatchObject({ sample_size: 18, mean: 40, latest: 100 });
    expect(result.metrics.sleep_hours).toMatchObject({ sample_size: 19, mean: 7 });
    expect(result.data_quality.sources.recovery).toMatchObject({
      records_used: 19,
      exclusions: { calibrating: 1 },
    });
  });
  it("says that WHOOP is calibrating when no other recovery exists", async () => {
    const records = Array.from({ length: 20 }, (_, index) => recoveryFixture(index));
    for (const record of records) record.score!.user_calibrating = true;

    const result = await getBaselines(
      analyticsClient(20, { "/v2/recovery": { records } }),
      {},
      ANALYTICS_NOW
    );

    expect(result.metric_status.hrv.sample_size).toBe(0);
    expect(result.data_quality.sources.recovery).toMatchObject({
      status: "calibrating",
      records_used: 0,
    });
  });
  it("retains sleep baselines when recovery fetching fails", async () => {
    const result = await getBaselines(
      analyticsClient(20, { "/v2/recovery": new Error("secret") }),
      {},
      ANALYTICS_NOW
    );
    expect(result.metrics.hrv).toBeNull();
    expect(result.metrics.sleep_hours).not.toBeNull();
    expect(JSON.stringify(result)).not.toContain("secret");
  });
  it("reports WHOOP's own error when no source can be read", async () => {
    const outage = new WhoopApiError(500, "Internal Server Error", null);
    const client = { get: () => Promise.reject(outage) };
    await expect(getBaselines(client, {}, ANALYTICS_NOW)).rejects.toBe(outage);
  });
  it("rejects out-of-range inputs", async () => {
    await expect(
      getBaselines(analyticsClient(), { baseline_days: 181 }, ANALYTICS_NOW)
    ).rejects.toThrow();
  });

  it("reports truncation without silently presenting complete history", async () => {
    const result = await getBaselines(
      analyticsClient(0, {
        "/v2/recovery": {
          records: Array.from({ length: 501 }, (_, index) => recoveryFixture(index)),
          next_token: "more",
        },
      }),
      { baseline_days: 180 },
      ANALYTICS_NOW
    );
    expect(result.truncated).toBe(true);
    expect(result.data_quality.sources.recovery?.records_fetched).toBe(500);
    expect(result.data_quality.limitations.join(" ")).toContain("Partial history");
  });
});
