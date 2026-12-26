/** Several clients on one computer start a server each, and all of them share one WHOOP sign-in. */

import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTokens, saveTokens } from "../../src/auth/token-store.js";

const STORED = { refresh_token: "refresh-1", token_type: "Bearer" };

/** A token endpoint like that of WHOOP: a refresh token works once. */
function whoop(processes: number): {
  server: Server;
  asked: string[];
  /**
   * `hold`: hear a request and never answer; `gateway`: the status that comes in
   * place of the answer; `elsewhere`: the address given to a process.
   */
  answer: { hold: boolean; gateway?: number; elsewhere?: string };
} {
  const asked: string[] = [];
  const answer: { hold: boolean; gateway?: number; elsewhere?: string } = { hold: false };
  const waiting: ServerResponse[] = [];
  const server = createServer((req, res) => {
    if (req.url === "/start") {
      waiting.push(res);
      const token = `${answer.elsewhere ?? `http://${req.headers.host}`}/token`;
      if (waiting.length === processes) for (const one of waiting.splice(0)) one.end(token);
      return;
    }
    let body = "";
    req.on("data", (part) => (body += String(part)));
    req.on("end", () => {
      const token = new URLSearchParams(body).get("refresh_token") ?? "";
      const used = asked.includes(token);
      asked.push(token);
      if (answer.hold) return;
      if (answer.gateway) return void res.writeHead(answer.gateway).end("<html></html>");
      const next = asked.length + 1;
      const reply = used
        ? { error: "invalid_grant", error_description: "used before" }
        : {
            access_token: `access-${next}`,
            refresh_token: `refresh-${next}`,
            expires_in: 3600,
            token_type: "bearer",
          };
      setTimeout(() => {
        res.writeHead(used ? 400 : 200, { "content-type": "application/json" });
        res.end(JSON.stringify(reply));
      }, 100);
    });
  });
  return { server, asked, answer };
}

describe("processes that share the WHOOP tokens", { timeout: 30_000 }, () => {
  let directory: string;
  let running: ChildProcess[];
  let close: () => void;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "whoop-processes-"));
    running = [];
    await saveTokens({ ...STORED, access_token: "access-1", expires_at: 0 }, directory);
  });
  afterEach(async () => {
    for (const child of running) child.kill("SIGKILL");
    close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });

  async function listen({ server }: { server: Server }): Promise<string> {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    close = () => {
      server.closeAllConnections();
      server.close();
    };
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  function start(address: string): { child: ChildProcess; said: Promise<string> } {
    const script = "tests/helpers/renewing-process.ts";
    const args = ["--import", "tsx", script, directory, address, "access-1"];
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    running.push(child);
    let text = "";
    child.stdout.on("data", (part) => (text += String(part)));
    child.stderr.on("data", (part) => (text += String(part)));
    return { child, said: once(child, "close").then(() => text.trim()) };
  }

  it("spend a refresh token once, and all go on with the new tokens", async () => {
    const endpoint = whoop(3);
    const address = await listen(endpoint);

    const said = await Promise.all([1, 2, 3].map(() => start(address).said));

    expect(said).toEqual(["access-2", "access-2", "access-2"]);
    expect(endpoint.asked).toEqual(["refresh-1"]);
    expect(await loadTokens(directory)).toMatchObject({ refresh_token: "refresh-2" });
    expect(await readdir(directory)).toEqual(["tokens.json"]);
  });

  /** A process that WHOOP has heard, and that dies before the answer comes. */
  async function dieWaiting(endpoint: ReturnType<typeof whoop>, address: string): Promise<void> {
    endpoint.answer.hold = true;
    const first = start(address);
    await vi.waitFor(() => expect(endpoint.asked).toHaveLength(1), 20_000);
    first.child.kill("SIGKILL");
    await first.said;
    endpoint.answer.hold = false;
  }

  // WHOOP may have taken the token and nobody has the new one.
  it("never send a refresh token again whose answer was lost", async () => {
    const endpoint = whoop(1);
    const address = await listen(endpoint);
    await dieWaiting(endpoint, address);

    for (const next of [1, 2]) {
      expect(await start(address).said, `${next}`).toMatch(/^failed: .*new authorization/);
    }
    expect(endpoint.asked).toEqual(["refresh-1"]);
    expect(await loadTokens(directory)).toMatchObject({ refresh_token: "refresh-1" });
  });

  // The endpoint has taken the token, and a gateway answers in its place.
  it.each([500, 502, 503])("send a refresh token once although a %i came back", async (status) => {
    const endpoint = whoop(2);
    const address = await listen(endpoint);
    endpoint.answer.gateway = status;

    const said = await Promise.all([1, 2].map(() => start(address).said));

    expect(endpoint.asked).toEqual(["refresh-1"]);
    for (const one of said) expect(one).toMatch(/^failed: .*new authorization is needed/);
    expect((await readdir(directory)).sort()).toEqual(["tokens.json", "tokens.sent"]);
    expect(await loadTokens(directory)).toMatchObject({ refresh_token: "refresh-1" });
  });

  it("go on with the tokens of a sign-in after that", async () => {
    const endpoint = whoop(1);
    const address = await listen(endpoint);
    await dieWaiting(endpoint, address);
    await saveTokens(
      { ...STORED, refresh_token: "refresh-new", access_token: "access-new", expires_at: 0 },
      directory
    );

    expect(await start(address).said).toBe("access-3");
    expect(endpoint.asked).toEqual(["refresh-1", "refresh-new"]);
    expect(await readdir(directory)).toEqual(["tokens.json"]);
  });

  it("go on at once after one died before it had sent anything", async () => {
    const endpoint = whoop(1);
    const address = await listen(endpoint);
    const dead = spawn(process.execPath, ["-e", ""]);
    await once(dead, "close");
    const lock = { id: "x", pid: dead.pid, host: hostname() };
    await writeFile(join(directory, "tokens.lock"), JSON.stringify(lock));

    expect(await start(address).said).toBe("access-2");
    expect(endpoint.asked).toEqual(["refresh-1"]);
    expect(await readdir(directory)).toEqual(["tokens.json"]);
  });

  it("keep the authorization while WHOOP cannot be reached at all", async () => {
    const endpoint = whoop(1);
    const address = await listen(endpoint);
    const gone = createServer();
    endpoint.answer.elsewhere = await listen({ server: gone });
    gone.close();
    expect(await start(address).said).toMatch(/^failed: Network error/);

    delete endpoint.answer.elsewhere;
    expect(await start(address).said).toBe("access-2");
    expect(endpoint.asked).toEqual(["refresh-1"]);
  });
});
