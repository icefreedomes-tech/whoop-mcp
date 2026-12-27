/**
 * What can go wrong between this server and WHOOP. Every message is read by an
 * assistant that decides what to do next, so it says what is known and no more.
 */

/** A local refusal before contacting WHOOP. */
export class RequestLimitError extends Error {
  public override readonly name = "RequestLimitError";
}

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
 * - `misconfigured`: it rejects the request, so the id, secret or a parameter is wrong;
 * - `unavailable`: it has not carried the request out, and the same one may work later;
 * - `unknown`: nothing tells whether it used the refresh token up, so that is not sent again;
 * - `blocked`: nothing was sent, since this server could not secure its token files.
 */
export type TokenFailure = "refused" | "misconfigured" | "unavailable" | "unknown" | "blocked";

/**
 * The words of OAuth for a refusal (RFC 6749). Only these are repeated:
 * whatever else an answer says may quote tokens, dates or ids into a log.
 */
const OAUTH_ERRORS = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
  "access_denied",
  "server_error",
  "temporarily_unavailable",
]);

export function oauthErrorName(code: unknown): string {
  return typeof code === "string" && OAUTH_ERRORS.has(code) ? code : "unknown error";
}

/** Error thrown when no usable tokens came from WHOOP's token endpoint */
export class WhoopTokenError extends Error {
  public override readonly name = "WhoopTokenError";

  constructor(
    message: string,
    public readonly kind: TokenFailure
  ) {
    super(message);
  }
}

/** Tokens that could not be renewed because of the files here. The reason names no path. */
export function blockedByFiles(reason: string): WhoopTokenError {
  return new WhoopTokenError(
    `${reason} Nothing was sent to WHOOP, so the authorization is kept.`,
    "blocked"
  );
}

/** Whether tokens could not be had now, but the authorization may be fine. */
export function mayWorkLater(error: unknown): boolean {
  return (
    error instanceof RequestLimitError ||
    error instanceof WhoopNetworkError ||
    (error instanceof WhoopTokenError && ["unavailable", "blocked"].includes(error.kind))
  );
}

/** Whether the stored refresh token is of no more use, so that only a new consent helps. */
export function needsNewConsent(error: unknown): boolean {
  return error instanceof WhoopTokenError && ["refused", "unknown"].includes(error.kind);
}

/**
 * What to do when WHOOP rejects the request. Developers report on WHOOP's forum
 * (August 2026) that a used refresh token can get `invalid_request` as well.
 */
export const REQUEST_REJECTED =
  "WHOOP rejected the token request itself. Check WHOOP_CLIENT_ID and WHOOP_CLIENT_SECRET. If they are right, the refresh token may have been used before; then only a new authorization helps.";

function adviceFor(cause: unknown): string {
  const kind = cause instanceof WhoopTokenError ? cause.kind : undefined;
  if (kind === "blocked") return (cause as WhoopTokenError).message;
  if (kind === "misconfigured") return REQUEST_REJECTED;
  return mayWorkLater(cause)
    ? "WHOOP is not renewing access tokens right now. Try again in a few minutes; the authorization is kept."
    : "Authentication error: Failed to refresh token. Re-authentication may be required.";
}

/** Error thrown when token refresh fails during automatic 401 recovery */
export class WhoopAuthError extends Error {
  public override readonly name = "WhoopAuthError";
  /** Whether the authorization is of no more use, as far as is known. */
  public readonly needsConsent: boolean;

  constructor(cause: unknown) {
    super(adviceFor(cause), { cause });
    const isRejected = cause instanceof WhoopTokenError && cause.kind === "misconfigured";
    this.needsConsent = !mayWorkLater(cause) && !isRejected;
  }
}
