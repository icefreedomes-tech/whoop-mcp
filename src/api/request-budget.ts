import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { DATA_DIRECTORY, reasonOf, writePrivateFile } from "../auth/private-file.js";
import { withLock } from "../auth/token-lock.js";
import type { Logger } from "../logging/logger.js";
import { RequestLimitError } from "./errors.js";
import defaults from "./request-limits.json" with { type: "json" };

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

const positive = z.number().int().positive();
const policy = z.object({ perMinute: positive, perDay: positive, warnPercent: positive.max(100) });

const instant = z.number().int().nonnegative();
const usage = z.object({
  attempts: z.array(instant),
  warned: z.object({ perMinute: instant.optional(), perDay: instant.optional() }),
});
type Usage = z.infer<typeof usage>;

async function history(file: string): Promise<Usage> {
  try {
    return usage.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (reasonOf(error) === "ENOENT") return { attempts: [], warned: {} };
    throw error;
  }
}

/** Share one private ledger across processes using this app and data directory. */
export function requestBudget(
  clientId: string,
  logger: Pick<Logger, "warn">,
  directory = DATA_DIRECTORY,
  settings = defaults
): () => Promise<void> {
  const limits = policy.parse(settings);
  const application = createHash("sha256").update(clientId).digest("hex");
  const file = join(directory, `whoop-usage-${application}.json`);
  const reserve = (): Promise<void> =>
    withLock(file + ".lock", async () => {
      const { attempts, warned } = await history(file);
      const now = Date.now();
      const daily = attempts.filter((t) => t > now - DAY);
      if (daily.length >= limits.perDay)
        throw new RequestLimitError("WHOOP request limit reached for the last 24 hours.");
      const current = daily.filter((t) => t > now - MINUTE);
      if (current.length >= limits.perMinute)
        throw new RequestLimitError("WHOOP request limit reached for this minute.");
      const warnings = [];
      for (const [key, period, count] of [
        ["perMinute", MINUTE, current.length + 1],
        ["perDay", DAY, daily.length + 1],
      ] as const) {
        if (
          count * 100 < limits[key] * limits.warnPercent ||
          (warned[key] ?? -Infinity) > now - period
        )
          continue;
        warned[key] = now;
        warnings.push({ windowMs: period, used: count, limit: limits[key] });
      }
      await writePrivateFile(file, JSON.stringify({ attempts: [...daily, now], warned }));
      for (const details of warnings) logger.warn("WHOOP request budget warning", details);
    }).catch((error: unknown) => {
      if (error instanceof RequestLimitError) throw error;
      throw new RequestLimitError(
        "WHOOP request budget unavailable. Check the local data directory before retrying."
      );
    });

  // Queue only the ledger writes. Network requests can still run in parallel.
  let pending = Promise.resolve();
  return () => {
    const attempt = pending.then(reserve);
    pending = attempt.catch(() => {});
    return attempt;
  };
}
