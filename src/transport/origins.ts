import type { Logger } from "../logging/logger.js";

/** The web apps of the hosted clients this server is made for, each by its exact origin. */
const HOSTED_CLIENTS = ["https://claude.ai", "https://claude.com", "https://chatgpt.com"];

/** Enough to find a client that is turned away, and no way to fill the log. */
const MAX_REPORTED = 20;

/**
 * Whether a request may come from this Origin. MCP asks for 403 when it is
 * present and not accepted, so that no web page can use a server it only
 * reaches through its visitor (DNS rebinding). Programs send none.
 *
 * Anthropic does not say which one its servers send, if any. Each refused one
 * is therefore reported once, and MCP_ALLOWED_ORIGINS lets it in.
 */
export function createOriginCheck(
  listed: string[],
  logger: Pick<Logger, "warn"> | undefined
): (origin: string | undefined) => boolean {
  const accepted = new Set([...HOSTED_CLIENTS, ...listed]);
  const reported = new Set<string>();
  return (origin) => {
    if (origin === undefined || accepted.has(origin)) return true;
    if (!reported.has(origin) && reported.size < MAX_REPORTED) {
      reported.add(origin);
      logger?.warn("mcp request refused, its origin is not accepted", {
        origin: origin.slice(0, 128),
      });
    }
    return false;
  };
}
