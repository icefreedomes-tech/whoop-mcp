import type { Logger } from "../logging/logger.js";

/** Enough to learn from, and no way to fill the log. */
const MAX_ORIGINS = 20;

/**
 * Reports each web origin that calls with a valid token and is not on the
 * list, once. Hosted clients do not say which Origin they send, and Anthropic
 * warns that strict checks turn its own requests away, so nothing is refused
 * before the log has shown what is legitimate.
 */
export function createOriginWatch(
  allowed: string[],
  logger: Pick<Logger, "warn"> | undefined
): (origin: string | undefined) => void {
  const seen = new Set<string>();
  return (origin) => {
    if (!origin || allowed.includes(origin) || seen.has(origin) || seen.size >= MAX_ORIGINS) return;
    seen.add(origin);
    logger?.warn("mcp request from an origin that is not on the list", {
      origin: origin.slice(0, 128),
    });
  };
}
