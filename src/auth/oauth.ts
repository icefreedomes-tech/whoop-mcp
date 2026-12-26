/**
 * OAuth2 Authorization Code flow for the WHOOP API.
 *
 * Orchestrates: build auth URL → open browser → wait for callback code
 * → exchange code for tokens → save to token store. Also handles token refresh.
 */

import { z } from "zod";
import { createLogger, type Logger } from "../logging/logger.js";
import type { OAuthTokens } from "./token-store.js";
import { loadTokens, saveTokens, isTokenExpired } from "./token-store.js";
import { createTokenKeeper, type TokenKeeper } from "./token-keeper.js";
import { startCallbackServer } from "./callback-server.js";
import {
  WHOOP_AUTH_URL,
  WHOOP_TOKEN_URL,
  WHOOP_REDIRECT_URI,
  WHOOP_REQUIRED_SCOPES,
} from "../api/endpoints.js";
import {
  REQUEST_REJECTED,
  WhoopNetworkError,
  WhoopTokenError,
  type TokenFailure,
} from "../api/errors.js";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Configuration for the OAuth flow */
export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  /** Override the default redirect URI. Default: WHOOP_REDIRECT_URI */
  redirectUri?: string;
  /** Token storage directory. Default: ~/.whoop-mcp/ */
  tokenDir?: string;
  /** Callback server port. Default: 3000 */
  port?: number;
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

/**
 * How long to wait for the token endpoint. Longer than for data: when WHOOP has
 * done the refresh and its answer is given up on, the authorization is lost.
 */
const TOKEN_TIMEOUT_MS = 60_000;

/**
 * Only `invalid_grant` says that the authorization is no longer good. Another
 * OAuth error is about the request, and a new sign-in would send the same one.
 */
function failureOf(status: number, code: unknown): TokenFailure {
  if (status >= 500 || status === 429 || typeof code !== "string") return "unavailable";
  if (code === "invalid_grant") return "refused";
  return code === "temporarily_unavailable" || code === "server_error"
    ? "unavailable"
    : "misconfigured";
}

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
  let response: Response;
  try {
    response = await fetch(WHOOP_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch (error) {
    // fetch throws on transport-level failures (DNS, TCP, TLS), distinct from auth failure.
    throw new WhoopNetworkError(error);
  }

  // The parser's own message quotes the text, and this text may hold a token.
  const reply: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    const { error, error_description } = Object(reply) as Record<string, unknown>;
    const description = typeof error_description === "string" ? error_description : "unknown error";
    const kind = failureOf(response.status, error);
    const advice = kind === "misconfigured" ? `. ${REQUEST_REJECTED}` : "";
    throw new WhoopTokenError(`${what} failed (${response.status}): ${description}${advice}`, kind);
  }

  const tokens = tokenResponseSchema.safeParse(reply);
  if (!tokens.success) {
    const fields = [...new Set(tokens.error.issues.map((issue) => issue.path.join(".")))];
    throw new WhoopTokenError(
      `${what} failed: WHOOP's reply holds no usable tokens (${fields.join(", ") || "not an object"})`,
      "unavailable"
    );
  }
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
      // Pass empty title argument ("") to avoid Windows `start` parsing pitfalls.
      win32: ["cmd", ["/c", "start", '""', url]],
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
 * - If there are none, or WHOOP refuses them → starts full OAuth flow
 *
 * Any other failure is thrown: a new consent does not end an outage, and on a
 * server nobody is there to give one.
 */
export async function authenticate(
  config: OAuthConfig,
  {
    logger = createLogger({ level: "info", format: "pretty" }),
    keeper = createTokenKeeper({
      load: () => loadTokens(config.tokenDir),
      save: (tokens) => saveTokens(tokens, config.tokenDir),
      logger,
    }),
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
    const refreshed = await refreshAccessToken(existing.refresh_token, config);
    const tokens = toOAuthTokens(refreshed);
    await keeper.keep(tokens);
    logger.info("Token refresh successful.");
    return tokens.access_token;
  } catch (error: unknown) {
    if (!(error instanceof WhoopTokenError) || error.kind !== "refused") throw error;
    logger.warn(`Starting a new authorization: ${error.message}`);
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
  const port = config.port ?? 3000;

  // Start the callback server before opening the browser
  const callbackHandle = startCallbackServer({
    port,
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
  const tokenResponse = await exchangeCodeForTokens(code, config, pkce.codeVerifier);
  const tokens = toOAuthTokens(tokenResponse);
  await keeper.keep(tokens);

  return tokens.access_token;
}

function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}
