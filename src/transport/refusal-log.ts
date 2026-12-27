/**
 * Tells in the log that tokens are being refused, without letting whoever sends them
 * fill it: one line a minute at most, with the number refused since the last one.
 * Neither the token nor the sender is named.
 */

import type { Logger } from "../logging/logger.js";

const QUIET_MS = 60_000;

export function createRefusalLog(logger?: Pick<Logger, "warn">): () => void {
  let refused = 0;
  let quietUntil = 0;
  return () => {
    refused++;
    const now = Date.now();
    if (now < quietUntil) return;
    logger?.warn("mcp token refused", { refused });
    refused = 0;
    quietUntil = now + QUIET_MS;
  };
}
