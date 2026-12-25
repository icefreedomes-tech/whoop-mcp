import type { Express, NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { safeTokenCompare } from "./bearer-auth.js";
import type { ConnectionStore } from "./connections.js";

const isoTime = (seconds: number): string => new Date(seconds * 1000).toISOString();

/**
 * The owner's view of the connections:
 *   GET    /connections      who is connected
 *   DELETE /connections/:id  end one of them
 *
 * Only the server's own token (MCP_AUTH_TOKEN) opens it. An agent's token does
 * not, or one agent could cut off another.
 */
export function mountConnectionsForOwner(
  app: Express,
  connections: ConnectionStore,
  ownerToken: string
): void {
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
  });
  const ownerOnly = (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("Cache-Control", "no-store");
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "";
    if (safeTokenCompare(token, ownerToken)) next();
    else res.status(401).json({ error: "Unauthorized" });
  };

  app.get("/connections", limiter, ownerOnly, (_req, res) => {
    res.json({
      connections: connections.list().map(({ id, name, openedAt, renewedAt, expiresAt }) => ({
        id,
        name,
        opened_at: openedAt,
        renewed_at: renewedAt,
        expires_at: isoTime(expiresAt),
      })),
    });
  });

  app.delete("/connections/:id", limiter, ownerOnly, async (req, res) => {
    try {
      const closed = await connections.close(String(req.params.id));
      if (closed) res.json({ closed: true });
      else res.status(404).json({ error: "Not Found", message: "No such connection" });
    } catch {
      res.status(500).json({
        error: "Internal Server Error",
        message: "This could not be stored, so the connection is still open. Try again.",
      });
    }
  });
}
