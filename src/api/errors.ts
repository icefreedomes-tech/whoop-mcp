/**
 * What can go wrong between this server and WHOOP. Every message is read by an
 * assistant that decides what to do next, so it says what is known and no more.
 */

/** Error thrown when the WHOOP API returns a non-2xx response */
export class WhoopApiError extends Error {
  public override readonly name = "WhoopApiError";

  constructor(
    public readonly statusCode: number,
    public readonly statusText: string,
    public readonly body: unknown
  ) {
    super(`WHOOP API error: ${statusCode} ${statusText}`);
  }
}

/** Error thrown when no complete answer came from WHOOP */
export class WhoopNetworkError extends Error {
  public override readonly name = "WhoopNetworkError";

  constructor(cause: unknown) {
    super(
      "Network error: Unable to reach the WHOOP API. WHOOP may be down or slow; try again in a few minutes.",
      { cause }
    );
  }
}

/**
 * Why WHOOP gave no tokens:
 * - `refused`: it rejects this authorization, only a new consent helps;
 * - `misconfigured`: it rejects this application, its id or secret is wrong;
 * - `unavailable`: neither is known, the same request may work later.
 */
export type TokenFailure = "refused" | "misconfigured" | "unavailable";

/** Error thrown when WHOOP's token endpoint answered without usable tokens */
export class WhoopTokenError extends Error {
  public override readonly name = "WhoopTokenError";

  constructor(
    message: string,
    public readonly kind: TokenFailure
  ) {
    super(message);
  }
}

/** Whether tokens could not be had now, but the authorization may be fine. */
export function isWhoopOutage(error: unknown): boolean {
  return (
    error instanceof WhoopNetworkError ||
    (error instanceof WhoopTokenError && error.kind === "unavailable")
  );
}

/** Error thrown when token refresh fails during automatic 401 recovery */
export class WhoopAuthError extends Error {
  public override readonly name = "WhoopAuthError";

  constructor(cause: unknown) {
    super(
      isWhoopOutage(cause)
        ? "WHOOP is not renewing access tokens right now. Try again in a few minutes; the authorization is kept."
        : "Authentication error: Failed to refresh token. Re-authentication may be required.",
      { cause }
    );
  }
}
