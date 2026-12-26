/**
 * Temporary HTTP callback server for OAuth2 redirect.
 *
 * Starts a minimal HTTP server that waits for the OAuth callback,
 * captures the authorization code, and shuts down.
 * Uses only `node:http` — no external dependencies.
 */

import { createServer, type Server } from "node:http";
import { URL } from "node:url";
import { WHOOP_REDIRECT_URI } from "../api/endpoints.js";
import { oauthErrorName } from "../api/errors.js";
import { parseCallbackTimeout, parsePort } from "../config.js";
import { isLoopback } from "../transport/oauth-helpers.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Result from the callback server after receiving the OAuth redirect */
export interface CallbackResult {
  code: string;
  state: string;
}

/** Handle returned immediately when the server starts listening */
export interface CallbackServerHandle {
  /** The actual port the server is listening on (useful when port: 0 is passed) */
  port: number;
  /** Promise that resolves with the OAuth result or rejects on error/timeout */
  result: Promise<CallbackResult>;
}

const CALLBACK_PATH = "/callback";

/** `CALLBACK_HOST` of a container, whose ports are mapped from outside. */
const EVERY_ADDRESS = new Set(["0.0.0.0", "::"]);

/**
 * The port at which the callback arrives. A browser calls a local redirect URI
 * itself. Through a proxy or into a container it comes to the port that is
 * routed there, which is the one of the HTTP server.
 */
export function callbackPort(redirectUri: string, env: NodeJS.ProcessEnv = process.env): number {
  const url = URL.parse(redirectUri);
  const local = url !== null && isLoopback(url);
  if (!/^https?:$/.test(url?.protocol ?? "") || (local && url.pathname !== CALLBACK_PATH)) {
    throw new Error(
      `Invalid WHOOP_REDIRECT_URI: "${redirectUri}". Use the address registered in your WHOOP app, ` +
        `such as http://localhost:3000${CALLBACK_PATH}.`
    );
  }
  if (!local || EVERY_ADDRESS.has(env.CALLBACK_HOST ?? "")) return parsePort(env);
  return Number(url.port || 80);
}

/**
 * The address to listen on: that of `CALLBACK_HOST`, else the one a browser
 * calls. It finds 127.0.0.1 for "localhost" as well, but not for "[::1]".
 */
export function callbackHost(redirectUri: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.CALLBACK_HOST) return env.CALLBACK_HOST;
  return URL.parse(redirectUri)?.hostname === "[::1]" ? "::1" : DEFAULT_CALLBACK_HOST;
}

/**
 * Refuses settings with which nobody could sign in to WHOOP. A server that has
 * its tokens would otherwise only say so when it needs a new sign-in.
 */
export function checkSignInSettings(env: NodeJS.ProcessEnv): void {
  callbackPort(env.WHOOP_REDIRECT_URI || WHOOP_REDIRECT_URI, env);
  parseCallbackTimeout(env);
}

/** Options for the callback server */
export interface CallbackServerOptions {
  /** Port to listen on, see {@link callbackPort}. */
  port: number;
  /**
   * Address to bind, see {@link callbackHost}. Default: 127.0.0.1.
   * Cloud deployments must bind 0.0.0.0 to be reachable through a proxy.
   */
  host?: string;
  /** State parameter to validate against (CSRF protection) */
  expectedState: string;
  /**
   * How long to wait before timing out in ms. Default: `CALLBACK_TIMEOUT_MS`
   * env var, else two minutes.
   */
  timeoutMs?: number;
}

/** Default bind address — overridable for deployments behind a proxy. */
export const DEFAULT_CALLBACK_HOST = "127.0.0.1";

// ---------------------------------------------------------------------------
// HTML responses
// ---------------------------------------------------------------------------

/**
 * Escape a string for safe embedding in HTML.
 * Prevents reflected XSS from attacker-controlled query parameters.
 */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

const SUCCESS_HTML = `<!DOCTYPE html>
<html><head><title>WHOOP MCP — Success</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:3rem">
<h1>✅ Authentication Successful</h1>
<p>You can close this window and return to your terminal.</p>
</body></html>`;

function errorHtml(message: string): string {
  return `<!DOCTYPE html>
<html><head><title>WHOOP MCP — Error</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:3rem">
<h1>❌ Authentication Failed</h1>
<p>${escapeHtml(message)}</p>
</body></html>`;
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
} as const;

/** So that the last answer frees the connection too: the next request of a proxy is for the server that follows on this port. */
const HTML_RESPONSE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  Connection: "close",
  ...SECURITY_HEADERS,
} as const;

// ---------------------------------------------------------------------------
// Callback server
// ---------------------------------------------------------------------------

/** `refusal` is WHOOP's own text and only for the browser that brought it; `error` names it. */
type CallbackAnswer =
  | { result: CallbackResult }
  | { refusal: string; error: string }
  | { problem: string };

/**
 * What a request at the callback path says. Only an answer with the state of
 * this sign-in ends the wait: anybody who reaches the port, or a tab of an
 * earlier attempt, could end it otherwise.
 */
function readCallback(params: URLSearchParams, expectedState: string): CallbackAnswer {
  const state = params.get("state");
  if (state !== expectedState) {
    return {
      problem:
        "This is not the answer to the sign-in that is still waiting. Open the newest sign-in link.",
    };
  }
  const error = params.get("error");
  if (error)
    return { refusal: params.get("error_description") ?? error, error: oauthErrorName(error) };
  const code = params.get("code");
  if (!code) {
    return { problem: "Missing authorization code. The sign-in is still waiting for one." };
  }
  return { result: { code, state } };
}

/**
 * Start a temporary HTTP server that waits for the OAuth callback.
 *
 * Returns a {@link CallbackServerHandle} immediately — `handle.port` reflects
 * the OS-assigned port when `options.port` is `0`, and `handle.result` is the
 * promise that resolves with the authorization code and state once the callback
 * is received. The server shuts down automatically after the code, a refusal of
 * WHOOP or the timeout; any other request is answered and the wait goes on.
 *
 * Pass `port: 0` (recommended) to let the OS pick a free port and avoid
 * port-collision errors in environments with parallel processes.
 */
export function startCallbackServer(options: CallbackServerOptions): CallbackServerHandle {
  const requestedPort = options.port;
  const host = options.host ?? DEFAULT_CALLBACK_HOST;
  const timeoutMs = options.timeoutMs ?? parseCallbackTimeout(process.env);

  let resolvedPort = requestedPort;

  const result = new Promise<CallbackResult>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const server: Server = createServer((req, res) => {
      // Only handle the callback path. Null for a target such as "//", which
      // `new URL` would throw on.
      const url = URL.parse(req.url ?? "/", `http://localhost:${resolvedPort}`);

      if (url?.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
        res.end("Not found");
        return;
      }

      const answer = readCallback(url.searchParams, options.expectedState);
      if ("problem" in answer) {
        res.writeHead(400, HTML_RESPONSE_HEADERS);
        res.end(errorHtml(answer.problem));
        return;
      }

      const refused = "refusal" in answer;
      res.writeHead(refused ? 400 : 200, HTML_RESPONSE_HEADERS);
      res.end(refused ? errorHtml(answer.refusal) : SUCCESS_HTML);
      cleanup();
      if (settled) return;
      settled = true;
      if (refused) reject(new Error(`OAuth error: ${answer.error}`));
      else resolve(answer.result);
    });

    function cleanup(): void {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      server.close();
    }

    // Timeout — reject if no callback arrives
    timer = setTimeout(() => {
      cleanup();
      if (!settled) {
        settled = true;
        reject(new Error(`OAuth callback timed out after ${timeoutMs}ms. No redirect received.`));
      }
    }, timeoutMs);

    // Handle server errors (e.g., port already in use)
    server.on("error", (err: NodeJS.ErrnoException) => {
      cleanup();
      if (!settled) {
        settled = true;
        const msg =
          err.code === "EADDRINUSE"
            ? `Port ${requestedPort} is already in use. Close the other application and try again.`
            : `Callback server error: ${err.message}`;
        reject(new Error(msg));
      }
    });

    server.listen(requestedPort, host, () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        resolvedPort = addr.port;
      }
    });
  });

  // Return the handle immediately — callers read `handle.port` after awaiting
  // a short tick, or pass port: 0 and let `handle.result` drive the flow.
  return {
    get port() {
      return resolvedPort;
    },
    result,
  };
}
