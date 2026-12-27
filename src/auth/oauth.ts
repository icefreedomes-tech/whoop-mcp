/**
 * OAuth2 Authorization Code flow for the WHOOP API.
 *
 * Orchestrates: build auth URL → open browser → wait for callback code
 * → exchange code for tokens → save to token store. Also handles token refresh.
 */

import { z } from "zod";
import { createLogger, type Logger } from "../logging/logger.js";
import type { OAuthTokens } from "./token-store.js";
import { isTokenExpired, openTokenFiles } from "./token-store.js";
import { createTokenKeeper, type TokenKeeper } from "./token-keeper.js";
import { TOKEN_TIMEOUT_MS } from "./token-lock.js";
import { callbackHost, callbackPort, startCallbackServer } from "./callback-server.js";
import {
  WHOOP_AUTH_URL,
  WHOOP_TOKEN_URL,
  WHOOP_REDIRECT_URI,
  WHOOP_REQUIRED_SCOPES,
} from "../api/endpoints.js";
import {
  needsNewConsent,
  oauthErrorName,
  REQUEST_REJECTED,
  WhoopNetworkError,
  WhoopTokenError,
  type TokenFailure,
} from "../api/errors.js";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Configuration for the OAuth flow */
export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  /** Shared with the application's API client. */
  reserveRequest?: () => Promise<void>;
  /** Override the default redirect URI. Default: WHOOP_REDIRECT_URI */
  redirectUri?: string;
  /** Token storage directory. Default: ~/.whoop-mcp/ */
  tokenDir?: string;
  /** Told each time WHOOP gives tokens to this client ID and secret */
  onAccepted?: () => void;
}

/** What a sign-in uses beside its settings; `setup` leaves both out. */
export interface SignInServices {
  /** Told how the sign-in goes. Default: readable lines on stderr */
  logger?: Pick<Logger, "info" | "warn" | "error">;
  /** Holds the tokens. Default: one that lasts as long as the sign-in */
  keeper?: TokenKeeper;
}

/** What fits into an Authorization header (RFC 6750). */
const TOKEN_TEXT = /^[\x21-\x7e]+$/;

/** WHOOP's documented lifetime of an access token, in seconds. */
const ACCESS_TOKEN_SECONDS = 3600;

/**
 * Token response from the WHOOP token endpoint. The tokens must be usable. An
 * odd lifetime or type is no reason to turn them down: the refresh token they
 * replace is already spent, and an access token that ends early gets a 401.
 */
const tokenResponseSchema = z.looseObject({
  access_token: z.string().regex(TOKEN_TEXT),
  refresh_token: z.union([z.string().regex(TOKEN_TEXT), z.literal("")]).optional(),
  expires_in: z.number().positive().catch(ACCESS_TOKEN_SECONDS),
  token_type: z.string().min(1).catch("Bearer"),
  scope: z.string().optional().catch(undefined),
});

export type TokenResponse = z.infer<typeof tokenResponseSchema>;

interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

// ---------------------------------------------------------------------------
// buildAuthorizationUrl
// ---------------------------------------------------------------------------

/**
 * Build the WHOOP authorization URL with all required parameters.
 *
 * Constructs a properly-encoded URL that the user will be redirected to
 * in order to authorize the application.
 */
export function buildAuthorizationUrl(
  config: OAuthConfig,
  state: string,
  codeChallenge?: string
): string {
  const url = new URL(WHOOP_AUTH_URL);

  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri ?? WHOOP_REDIRECT_URI);
  url.searchParams.set("scope", WHOOP_REQUIRED_SCOPES);
  url.searchParams.set("state", state);
  if (codeChallenge) {
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
  }

  return url.toString();
}

// ---------------------------------------------------------------------------
// Token endpoint
// ---------------------------------------------------------------------------

/** Errors of requests that never left, since there was no connection to send them over. */
const connectErrors = new WeakSet<object>();
subscribe("undici:client:connectError", (message) => {
  connectErrors.add((message as { error: Error }).error);
});

/**
 * Only a refusal (4xx) says that WHOOP has not carried the request out. After a
 * 5xx nobody knows: WHOOP may have used the token up before it failed, and a
 * gateway may have lost its answer.
 *
 * Of the refusals only `invalid_grant` says that the authorization is no longer
 * good. Another OAuth error is about the request, and a new sign-in would send
 * the same one.
 */
function failureOf(status: number, code: unknown): TokenFailure {
  const isRefusal = status >= 400 && status < 500 && code !== "server_error";
  if (!isRefusal) return "unknown";
  if (status === 429 || code === "temporarily_unavailable" || typeof code !== "string") {
    return "unavailable";
  }
  return code === "invalid_grant" ? "refused" : "misconfigured";
}

const OUTCOME_UNKNOWN =
  "It is not known whether WHOOP has carried it out, so a new authorization is needed.";

/** What to do about a failure that was answered, as far as the answer tells. */
const ADVICE: Partial<Record<TokenFailure, string>> = {
  misconfigured: `. ${REQUEST_REJECTED}`,
  unknown: `. ${OUTCOME_UNKNOWN}`,
};

/** Ask the token endpoint, and answer with tokens that can be used and stored. */
async function requestTokens(
  what: string,
  grant: Record<string, string>,
  config: OAuthConfig
): Promise<TokenResponse> {
  const body = new URLSearchParams({
    ...grant,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });
  // A local refusal is certain. Keep it outside the one-shot exchange's network catch.
  if (config.reserveRequest) await config.reserveRequest();
  let response: Response;
  try {
    response = await fetch(WHOOP_TOKEN_URL, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    if (connectErrors.has(Object(Object(error).cause))) throw new WhoopNetworkError(error);
    throw new WhoopTokenError(`${what} got no answer. ${OUTCOME_UNKNOWN}`, "unknown");
  }

  // The parser's own message quotes the text, and this text may hold a token.
  const reply: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    const { error } = Object(reply) as Record<string, unknown>;
    const kind = failureOf(response.status, error);
    throw new WhoopTokenError(
      `${what} failed (${response.status}): ${oauthErrorName(error)}${ADVICE[kind] ?? ""}`,
      kind
    );
  }

  const tokens = tokenResponseSchema.safeParse(reply);
  if (!tokens.success) {
    const fields = [...new Set(tokens.error.issues.map((issue) => issue.path.join(".")))];
    // WHOOP has carried it out all the same, and what was sent works only once.
    throw new WhoopTokenError(
      `${what} failed: WHOOP's reply holds no usable tokens (${fields.join(", ") || "not an object"})`,
      "unknown"
    );
  }
  config.onAccepted?.();
  return tokens.data;
}

/**
 * Exchange an authorization code for tokens.
 *
 * POSTs to the WHOOP token endpoint with `application/x-www-form-urlencoded`
 * body per OAuth2 spec.
 */
export async function exchangeCodeForTokens(
  code: string,
  config: OAuthConfig,
  codeVerifier?: string
): Promise<TokenResponse> {
  return requestTokens(
    "Token exchange",
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri ?? WHOOP_REDIRECT_URI,
      ...(codeVerifier && { code_verifier: codeVerifier }),
    },
    config
  );
}

/**
 * Use the refresh token to obtain a new access token.
 *
 * WHOOP accepts a refresh token once, so this request is never repeated by
 * itself. `offline` asks for the next refresh token, as WHOOP documents.
 */
export async function refreshAccessToken(
  refreshToken: string,
  config: OAuthConfig
): Promise<TokenResponse> {
  if (!refreshToken) {
    throw new WhoopTokenError(
      "WHOOP gave no refresh token with the last access token. A new authorization is needed.",
      "refused"
    );
  }
  return requestTokens(
    "Token refresh",
    { grant_type: "refresh_token", refresh_token: refreshToken, scope: "offline" },
    config
  );
}

// ---------------------------------------------------------------------------
// toOAuthTokens
// ---------------------------------------------------------------------------

/**
 * Convert the raw TokenResponse into our OAuthTokens shape for storage.
 *
 * Computes `expires_at` (absolute epoch ms) from `expires_in` (relative seconds).
 *
 * WHOOP cancels a refresh token when it is used. A response without a new one
 * therefore leaves none: the access token works until it runs out, and then a
 * new authorization is needed.
 */
export function toOAuthTokens(response: TokenResponse): OAuthTokens {
  return {
    access_token: response.access_token,
    refresh_token: response.refresh_token ?? "",
    expires_at: Date.now() + response.expires_in * 1000,
    token_type: response.token_type,
  };
}

// ---------------------------------------------------------------------------
// openBrowser
// ---------------------------------------------------------------------------

/**
 * Open a URL in the user's default browser.
 *
 * Uses `spawn` with argument arrays to avoid shell injection.
 * Throws if the URL is malformed or not http(s) — callers must pass a
 * trusted scheme. Otherwise best-effort: spawn errors are logged, not thrown.
 */
export function openBrowser(url: string): void {
  // Reject non-http(s) schemes (e.g. javascript:, file:, vbscript:) before spawn.
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Refusing to open browser for non-HTTP(S) URL scheme: ${parsed.protocol}`);
  }
  try {
    const commands: Record<string, [string, string[]]> = {
      darwin: ["open", [url]],
      // Not `cmd /c start`: cmd ends the address at its first "&".
      win32: ["rundll32", ["url.dll,FileProtocolHandler", url]],
      linux: ["xdg-open", [url]],
    };

    const [cmd, args] = commands[process.platform] ?? ["xdg-open", [url]];
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    // spawn emits 'error' asynchronously when the command can't be found
    // (e.g. running in a headless container with no xdg-open). Without a
    // handler, Node treats this as an unhandled error and crashes the process.
    child.on("error", () => {
      console.error(
        `\nCould not open browser automatically. Please open this URL manually:\n${url}\n`
      );
    });
    child.unref();
  } catch {
    // Best-effort — log the URL for manual copy/paste
    console.error(
      `\nCould not open browser automatically. Please open this URL manually:\n${url}\n`
    );
  }
}

// ---------------------------------------------------------------------------
// authenticate
// ---------------------------------------------------------------------------

/**
 * Main entry point. Returns a valid access token.
 *
 * - If valid (non-expired) tokens exist on disk → returns `access_token`
 * - If tokens exist but are expired → refreshes and returns new `access_token`
 * - If there are none, or they are of no more use → starts full OAuth flow
 *
 * Any other failure is thrown: a new consent does not help when WHOOP cannot be
 * reached, and on a server nobody is there to give one.
 */
export async function authenticate(
  config: OAuthConfig,
  {
    logger = createLogger({ level: "info", format: "pretty" }),
    keeper = createTokenKeeper(openTokenFiles(config.tokenDir), logger),
  }: SignInServices = {}
): Promise<string> {
  // Validate required credentials
  if (!config.clientId) {
    throw new Error("Missing WHOOP_CLIENT_ID. Set it in your environment variables.");
  }
  if (!config.clientSecret) {
    throw new Error("Missing WHOOP_CLIENT_SECRET. Set it in your environment variables.");
  }

  const existing = await keeper.load();
  if (!existing) {
    logger.warn("No cached tokens found, starting OAuth flow...");
    return performOAuthFlow(config, keeper);
  }
  if (!isTokenExpired(existing)) {
    logger.info("Using cached WHOOP tokens (not expired).");
    if (!existing.refresh_token) {
      logger.warn("They have no refresh token: authorize again before they run out.");
    }
    return existing.access_token;
  }

  logger.info("Cached tokens expired, attempting refresh...");
  try {
    const { reserveRequest, ...credentials } = config;
    const tokens = await keeper.renew(
      existing.access_token,
      async (refreshToken) => toOAuthTokens(await refreshAccessToken(refreshToken, credentials)),
      reserveRequest
    );
    logger.info("Token refresh successful.");
    return tokens.access_token;
  } catch (error: unknown) {
    if (!needsNewConsent(error)) throw error;
    logger.warn(`Starting a new authorization: ${(error as Error).message}`);
    return performOAuthFlow(config, keeper);
  }
}

/**
 * Run the full OAuth Authorization Code flow:
 * start callback server → open browser → wait for code → exchange → save.
 */
async function performOAuthFlow(config: OAuthConfig, keeper: TokenKeeper): Promise<string> {
  const state = randomBytes(16).toString("hex");
  const pkce = generatePkcePair();

  // Start the callback server before opening the browser
  const redirectUri = config.redirectUri ?? WHOOP_REDIRECT_URI;
  const callbackHandle = startCallbackServer({
    port: callbackPort(redirectUri),
    host: callbackHost(redirectUri),
    expectedState: state,
  });

  // Build the authorization URL and open the browser
  const authUrl = buildAuthorizationUrl(config, state, pkce.codeChallenge);
  openBrowser(authUrl);

  // Not a log entry: a person has to act on it, whatever LOG_LEVEL says
  console.error(
    `\nWaiting for WHOOP authorization...\nIf the browser didn't open, visit:\n${authUrl}\n`
  );

  // Wait for the callback
  const { code } = await callbackHandle.result;

  // Exchange the code for tokens
  const tokens = await keeper.signIn(async () =>
    toOAuthTokens(await exchangeCodeForTokens(code, config, pkce.codeVerifier))
  );
  return tokens.access_token;
}

function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}
