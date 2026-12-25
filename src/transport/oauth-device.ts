/**
 * RFC 8628 device authorization. The device never sees the connector password;
 * the owner enters it on the existing HTTPS server. Pending grants are bounded,
 * short-lived and redeemed exactly once.
 */
import { randomBytes, randomInt } from "node:crypto";
import express, { type Request, type Response, type NextFunction } from "express";
import { rateLimit } from "express-rate-limit";
import type { OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

export const DEVICE_CLIENT_ID = "whoop-device";
export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const TTL_SECONDS = 600;
const INTERVAL_SECONDS = 5;
const MAX_PENDING = 128;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

interface DeviceGrant {
  deviceCode: string;
  userCode: string;
  expiresAt: number;
  nextPollAt: number;
  interval: number;
  approved: boolean;
}

type PollResult =
  | { status: "approved"; grant: DeviceGrant }
  | { status: "authorization_pending" | "slow_down" | "expired_token" | "invalid_grant" };

function userCode(): string {
  const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]!).join("");
  return code.slice(0, 4) + "-" + code.slice(4);
}

class DeviceGrantStore {
  private readonly pending = new Map<string, DeviceGrant>();

  issue(): DeviceGrant | undefined {
    const now = Date.now();
    for (const [key, record] of this.pending) {
      if (record.expiresAt <= now) this.pending.delete(key);
    }
    if (this.pending.size >= MAX_PENDING) return undefined;
    let code = userCode();
    while ([...this.pending.values()].some((record) => record.userCode === code)) code = userCode();
    const deviceCode = randomBytes(32).toString("base64url");
    const grant: DeviceGrant = {
      deviceCode,
      userCode: code,
      expiresAt: now + TTL_SECONDS * 1000,
      nextPollAt: now,
      interval: INTERVAL_SECONDS,
      approved: false,
    };
    this.pending.set(deviceCode, grant);
    return grant;
  }

  approve(code: string): boolean {
    const record = [...this.pending.values()].find((item) => item.userCode === code);
    if (!record || record.expiresAt <= Date.now() || record.approved) return false;
    record.approved = true;
    return true;
  }

  poll(deviceCode: string): PollResult {
    const record = this.pending.get(deviceCode);
    if (!record) return { status: "invalid_grant" };
    const now = Date.now();
    if (record.expiresAt <= now) {
      this.pending.delete(deviceCode);
      return { status: "expired_token" };
    }
    if (now < record.nextPollAt) {
      record.interval += 5;
      record.nextPollAt = now + record.interval * 1000;
      return { status: "slow_down" };
    }
    if (!record.approved) {
      record.nextPollAt = now + record.interval * 1000;
      return { status: "authorization_pending" };
    }
    // Consume synchronously before signing tokens, so parallel polls cannot replay.
    this.pending.delete(deviceCode);
    return { status: "approved", grant: record };
  }

  /** Give back a grant whose connection could not be stored. */
  putBack(grant: DeviceGrant): void {
    this.pending.set(grant.deviceCode, grant);
  }
}

function normalizedCode(value: unknown): string {
  if (typeof value !== "string") return "";
  const code = value.toUpperCase().replace(/[- ]/g, "");
  return /^[A-Z0-9]{8}$/.test(code) ? code.slice(0, 4) + "-" + code.slice(4) : "";
}

function renderPage(
  res: Response,
  status: number,
  code: string,
  message: string,
  approved = false
): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
  );
  const form = approved
    ? ""
    : `<form method="post" action="/device" autocomplete="off">
    <label>Device code<input name="user_code" value="${code}" required maxlength="9"></label>
    <label>Connector password<input type="password" name="connector_password" required></label>
    <button type="submit">Authorize read-only access</button></form>`;
  res.status(status).type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>WHOOP MCP device authorization</title>
    <style>body{background:#f7f7f8;font:16px system-ui;color:#222}main{max-width:400px;margin:10vh auto;background:white;border-radius:12px;padding:24px}label,input,button{display:block;width:100%;box-sizing:border-box;margin:12px 0}input,button{padding:10px;border:1px solid #ccc;border-radius:6px}button{background:#111;color:white;cursor:pointer}</style>
    <main><h1>WHOOP MCP device authorization</h1><p>${message}</p>${form}</main></html>`);
}

interface DeviceOptions {
  publicUrl: URL;
  verifyPassword: (provided: string) => boolean;
  issueTokens: () => Promise<OAuthTokens>;
}

function statusError(res: Response, error: string, status = 400): void {
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json({ error });
}

/** Mount before SDK token and metadata routes; non-device grants pass through. */
export function mountDeviceAuthorization(app: express.Express, options: DeviceOptions): void {
  const store = new DeviceGrantStore();
  const form = express.urlencoded({ extended: false, inflate: false, limit: "8kb" });
  const issueLimiter = rateLimit({
    windowMs: 600_000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
  });
  const approvalLimiter = rateLimit({
    windowMs: 60_000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
  });
  const resource = new URL("/mcp", options.publicUrl).href;
  const verification = new URL("/device", options.publicUrl).href;

  app.post("/device_authorization", issueLimiter, form, (req: Request, res: Response) => {
    const { client_id, scope, resource: requested } = req.body ?? {};
    if (client_id !== DEVICE_CLIENT_ID) {
      statusError(res, "invalid_client");
      return;
    }
    if (scope !== undefined && scope !== "mcp") {
      statusError(res, "invalid_scope");
      return;
    }
    if (requested !== undefined && requested !== resource) {
      statusError(res, "invalid_target");
      return;
    }
    const grant = store.issue();
    if (!grant) {
      statusError(res, "temporarily_unavailable", 503);
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({
      device_code: grant.deviceCode,
      user_code: grant.userCode,
      verification_uri: verification,
      verification_uri_complete: verification + "?user_code=" + encodeURIComponent(grant.userCode),
      expires_in: TTL_SECONDS,
      interval: INTERVAL_SECONDS,
    });
  });

  app.get("/device", (req, res) =>
    renderPage(
      res,
      200,
      normalizedCode(req.query.user_code),
      "Check the device code matches the one shown by your own assistant. Only approve a connection you initiated."
    )
  );

  app.post("/device", approvalLimiter, form, (req, res) => {
    const code = normalizedCode(req.body?.user_code);
    const supplied =
      typeof req.body?.connector_password === "string" ? req.body.connector_password : "";
    if (!options.verifyPassword(supplied)) {
      renderPage(res, 401, code, "Incorrect connector password.");
      return;
    }
    if (!store.approve(code)) {
      renderPage(res, 400, code, "Invalid, expired or already used device code.");
      return;
    }
    renderPage(res, 200, "", "Read-only access approved. You may close this page.", true);
  });

  const pollLimiter = rateLimit({
    windowMs: 60_000,
    limit: 18,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.post(
    "/token",
    form,
    (req, res, next) => {
      if (req.body?.grant_type === DEVICE_GRANT_TYPE) pollLimiter(req, res, next);
      else next();
    },
    async (req: Request, res: Response, next: NextFunction) => {
      if (req.body?.grant_type !== DEVICE_GRANT_TYPE) {
        next();
        return;
      }
      const { client_id, device_code, resource: requested } = req.body;
      if (client_id !== DEVICE_CLIENT_ID) {
        statusError(res, "invalid_client");
        return;
      }
      if (requested !== undefined && requested !== resource) {
        statusError(res, "invalid_target");
        return;
      }
      const result = store.poll(typeof device_code === "string" ? device_code : "");
      if (result.status !== "approved") {
        statusError(res, result.status);
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      try {
        res.json(await options.issueTokens());
      } catch {
        store.putBack(result.grant);
        statusError(res, "server_error", 500);
      }
    }
  );
}
