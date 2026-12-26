/**
 * Temporary HTTP callback server for OAuth2 redirect.
 *
 * Starts a minimal HTTP server that waits for the OAuth callback,
 * captures the authorization code, and shuts down.
 * Uses only `node:http` — no external dependencies.
 */

import { createServer, type Server } from "node:http";
import { URL } from "node:url";
import { parsePort } from "../config.js";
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

/** Options for the callback server */
export interface CallbackServerOptions {
  /** Port to listen on, see {@link callbackPort}. */
  port: number;
  /**
   * Address to bind. Default: `CALLBACK_HOST` env var, else 127.0.0.1.
   * Cloud deployments must bind 0.0.0.0 to be reachable through a proxy.
   */
  host?: string;
  /** State parameter to validate against (CSRF protection) */
  expectedState: string;
  /**
   * How long to wait before timing out in ms. Default: `CALLBACK_TIMEOUT_MS`
   * env var, else 120_000 (2 min).
   */
  timeoutMs?: number;
}

/** Default bind address — overridable for deployments behind a proxy. */
export const DEFAULT_CALLBACK_HOST = "127.0.0.1";

/** Default OAuth callback wait — two minutes. */
export const DEFAULT_CALLBACK_TIMEOUT_MS = 120_000;

/**
 * Read the callback timeout from the environment, ignoring values that are
 * not a positive integer so a typo cannot silently disable the timeout.
 */
function timeoutFromEnv(): number {
  const raw = process.env.CALLBACK_TIMEOUT_MS;
  if (!raw) return DEFAULT_CALLBACK_TIMEOUT_MS;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CALLBACK_TIMEOUT_MS;
}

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

/** For the last answer: the next request of a proxy is for the server that follows on this port. */
const HTML_RESPONSE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  Connection: "close",
  ...SECURITY_HEADERS,
} as const;

// ---------------------------------------------------------------------------
// Callback server
// ---------------------------------------------------------------------------

/**
 * Start a temporary HTTP server that waits for the OAuth callback.
 *
 * Returns a {@link CallbackServerHandle} immediately — `handle.port` reflects
 * the OS-assigned port when `options.port` is `0`, and `handle.result` is the
 * promise that resolves with the authorization code and state once the callback
 * is received. The server shuts down automatically after a callback or timeout.
 *
 * Pass `port: 0` (recommended) to let the OS pick a free port and avoid
 * port-collision errors in environments with parallel processes.
 */
export function startCallbackServer(options: CallbackServerOptions): CallbackServerHandle {
  const requestedPort = options.port;
  const host = options.host ?? process.env.CALLBACK_HOST ?? DEFAULT_CALLBACK_HOST;
  const timeoutMs = options.timeoutMs ?? timeoutFromEnv();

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

      // Check for OAuth error response from provider
      const oauthError = url.searchParams.get("error");
      if (oauthError) {
        const description = url.searchParams.get("error_description") ?? oauthError;
        res.writeHead(400, HTML_RESPONSE_HEADERS);
        res.end(errorHtml(description));
        cleanup();
        if (!settled) {
          settled = true;
          reject(new Error(`OAuth error: ${description}`));
        }
        return;
      }

      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");

      // Validate required params
      if (!code) {
        res.writeHead(400, HTML_RESPONSE_HEADERS);
        res.end(errorHtml("Missing authorization code in callback."));
        cleanup();
        if (!settled) {
          settled = true;
          reject(new Error("Missing authorization code in callback"));
        }
        return;
      }

      // Validate state parameter (CSRF protection)
      if (state !== options.expectedState) {
        res.writeHead(400, HTML_RESPONSE_HEADERS);
        res.end(errorHtml("State parameter mismatch — possible CSRF attack."));
        cleanup();
        if (!settled) {
          settled = true;
          reject(new Error(`State mismatch: expected "${options.expectedState}", got "${state}"`));
        }
        return;
      }

      // Success — return the code
      res.writeHead(200, HTML_RESPONSE_HEADERS);
      res.end(SUCCESS_HTML);
      cleanup();
      if (!settled) {
        settled = true;
        resolve({ code, state });
      }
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
