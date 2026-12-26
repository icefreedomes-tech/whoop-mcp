/** What the image adds to the settings. It is not built here: Docker is not on every computer. */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WHOOP_REDIRECT_URI } from "../src/api/endpoints.js";
import { callbackHost, callbackPort } from "../src/auth/callback-server.js";
import { parsePort } from "../src/config.js";

const dockerfile = readFileSync("Dockerfile", "utf-8").replace(/\r?\n/g, "\n");

/** The settings that every container gets, as ENV names them. */
function presets(): Record<string, string> {
  const lines = dockerfile.replace(/\\\n/g, " ").match(/^ENV .*$/gm) ?? [];
  return Object.fromEntries(
    lines.flatMap((line) => line.slice(4).trim().split(/\s+/)).map((pair) => pair.split("="))
  ) as Record<string, string>;
}

describe("Dockerfile", () => {
  // A preset MCP_PORT wins over the PORT that a hosting platform routes to.
  it("leaves the port to the platform", () => {
    expect(presets()).toMatchObject({ MCP_TRANSPORT: "http", MCP_HOST: "0.0.0.0" });
    expect(parsePort({ ...presets(), PORT: "8080" })).toBe(8080);
    expect(parsePort(presets())).toBe(3000);
  });

  // Inside a container 127.0.0.1 is the container itself, so nothing mapped to it would arrive.
  it("shows a command with which the first sign-in to WHOOP comes back into the container", () => {
    const command = /^# Run: ((?:.*\\\n)+.*)$/m.exec(dockerfile)?.[1] ?? "";
    const given = [...command.matchAll(/-e (\w+)=(\S+)/g)].map(([, name, value]) => [name, value]);
    const env = { ...presets(), ...(Object.fromEntries(given) as Record<string, string>) };
    const [, outside, inside] = /-p (?:[\d.]+:)?(\d+):(\d+)/.exec(command) ?? [];

    expect(callbackHost(WHOOP_REDIRECT_URI, env)).toBe("0.0.0.0");
    expect(callbackPort(WHOOP_REDIRECT_URI, env)).toBe(Number(inside));
    expect(new URL(WHOOP_REDIRECT_URI).port).toBe(outside);
    expect(command).toContain(":/home/node/.whoop-mcp");
  });

  describe("health check", () => {
    const script = /^HEALTHCHECK .*\\\n\s*CMD node -e "(.*)"$/m.exec(dockerfile)?.[1] ?? "";
    let health: Server;
    let port: string;
    beforeEach(async () => {
      health = createServer((_req, res) => res.end('{"status":"ok"}'));
      health.listen(0, "127.0.0.1");
      await once(health, "listening");
      port = String((health.address() as AddressInfo).port);
    });
    afterEach(() => void health.close());

    async function check(env: Record<string, string>): Promise<unknown> {
      const own = { ...process.env, MCP_PORT: undefined, PORT: undefined };
      const child = spawn(process.execPath, ["-e", script], { env: { ...own, ...env } });
      return (await once(child, "close"))[0];
    }

    it("asks at the port at which the server listens", async () => {
      // Nothing answers at port 1
      const codes = await Promise.all([
        check({ MCP_PORT: port, PORT: "1" }),
        check({ PORT: port }),
        check({ MCP_PORT: "1", PORT: port }),
      ]);
      expect(codes).toEqual([0, 0, 1]);
    });
  });
});
