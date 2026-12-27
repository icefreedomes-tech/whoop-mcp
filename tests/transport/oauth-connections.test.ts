/** Several agents on one server: each has its own connection, and can lose it alone. */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConnectionStore, type ConnectionStore } from "../../src/transport/connections.js";
import { createOAuthApp } from "../../src/transport/oauth-connector.js";
import { signToken } from "../../src/transport/oauth-jwt.js";

const PUBLIC_URL = "https://mcp.example.com";
const CLAUDE_REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CLAUDE = { id: "claude", redirect: CLAUDE_REDIRECT };
const PASSWORD = "test-connector-password";
const OWNER = "owner-token";
const SECRET = randomBytes(32);

interface Tokens {
  access_token: string;
  refresh_token: string;
}

interface Agent {
  id: string;
  redirect: string;
}

interface CodeGrant {
  code: string;
  code_verifier: string;
}

interface TestServer {
  code: (agent: Agent, resource?: string) => Promise<CodeGrant>;
  redeem: (agent: Agent, grant: CodeGrant, resource?: string) => Promise<Response>;
  register: (name: string) => Promise<Agent>;
  connect: (agent: Agent) => Promise<Tokens>;
  refresh: (agent: Agent, refreshToken: string) => Promise<Response>;
  revoke: (agent: Agent, token: string) => Promise<Response>;
  lets: (accessToken: string) => Promise<boolean>;
  connectionOf: (accessToken: string) => Promise<unknown>;
  owner: (path: string, method?: string, token?: string) => Promise<Response>;
}

/** A server whose disk survives `start(connections)` being called again. */
async function start(connections: ConnectionStore): Promise<TestServer> {
  const { app, close, provider } = createOAuthApp({
    connectorPassword: PASSWORD,
    publicUrl: PUBLIC_URL,
    allowedRedirectUris: [CLAUDE_REDIRECT],
    jwtSecret: SECRET,
    scopes: ["mcp"],
    client: { clientId: CLAUDE.id, clientName: "Claude", redirectUris: [CLAUDE_REDIRECT] },
    connections,
    ownerToken: OWNER,
    logger: { warn: vi.fn() },
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stops.push(async () => {
    close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return client(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, provider);
}

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
});

function client(base: string, provider: ReturnType<typeof createOAuthApp>["provider"]): TestServer {
  const post = (path: string, form: Record<string, string>): Promise<Response> =>
    fetch(base + path, { method: "POST", body: new URLSearchParams(form), redirect: "manual" });

  async function code(agent: Agent, resource?: string): Promise<CodeGrant> {
    const code_verifier = randomBytes(32).toString("base64url");
    const approved = await post("/authorize", {
      client_id: agent.id,
      redirect_uri: agent.redirect,
      response_type: "code",
      code_challenge: createHash("sha256").update(code_verifier).digest("base64url"),
      code_challenge_method: "S256",
      connector_password: PASSWORD,
      ...(resource && { resource }),
    });
    const { searchParams } = new URL(approved.headers.get("location")!);
    const granted = searchParams.get("code");
    if (!granted) throw new Error(searchParams.get("error") ?? "no code");
    return { code: granted, code_verifier };
  }

  const redeem = (agent: Agent, grant: CodeGrant, resource?: string): Promise<Response> =>
    post("/token", {
      grant_type: "authorization_code",
      client_id: agent.id,
      redirect_uri: agent.redirect,
      ...grant,
      ...(resource && { resource }),
    });

  return {
    code,
    redeem,
    async register(name: string): Promise<Agent> {
      const redirect = "http://127.0.0.1/callback";
      const answer = await fetch(`${base}/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          redirect_uris: [redirect],
          client_name: name,
          token_endpoint_auth_method: "none",
        }),
      });
      return { id: ((await answer.json()) as { client_id: string }).client_id, redirect };
    },
    async connect(agent: Agent): Promise<Tokens> {
      return (await (await redeem(agent, await code(agent))).json()) as Tokens;
    },
    refresh: (agent: Agent, refresh_token: string): Promise<Response> =>
      post("/token", { grant_type: "refresh_token", client_id: agent.id, refresh_token }),
    revoke: (agent: Agent, token: string): Promise<Response> =>
      post("/revoke", { client_id: agent.id, token }),
    async lets(access: string): Promise<boolean> {
      return provider.verifyAccessToken(access).then(
        () => true,
        () => false
      );
    },
    async connectionOf(access: string): Promise<unknown> {
      return (await provider.verifyAccessToken(access)).extra?.connection;
    },
    owner: (path: string, method = "GET", token = OWNER): Promise<Response> =>
      fetch(base + path, { method, headers: { authorization: `Bearer ${token}` } }),
  };
}

describe("the life of a token", () => {
  it("is a day for access and thirty days for its renewal", async () => {
    const server = await start(createConnectionStore());
    const { access_token, refresh_token } = await server.connect(CLAUDE);
    const lifeOf = (token: string): number => {
      const { iat, exp } = JSON.parse(
        Buffer.from(token.split(".")[1]!, "base64url").toString()
      ) as { iat: number; exp: number };
      return exp - iat;
    };
    expect(lifeOf(access_token)).toBe(86_400);
    expect(lifeOf(refresh_token)).toBe(2_592_000);
  });
});

describe("refresh tokens", () => {
  it("work once, also when the server restarts in between", async () => {
    const written: string[] = [];
    const write = async (text: string): Promise<void> => void written.push(text);
    const first = await start(createConnectionStore({ write }));
    const [old, other] = [await first.connect(CLAUDE), await first.connect(CLAUDE)];
    const next = (await (await first.refresh(CLAUDE, old.refresh_token)).json()) as Tokens;

    const second = await start(createConnectionStore({ text: written.at(-1), write }));
    const replayed = await second.refresh(CLAUDE, old.refresh_token);
    expect(replayed.status).toBe(400);
    expect(await replayed.json()).toMatchObject({ error: "invalid_grant" });
    // Nobody knows which of the two holders is the thief, so both have to stop.
    expect(await second.lets(next.access_token)).toBe(false);
    expect((await second.refresh(CLAUDE, next.refresh_token)).status).toBe(400);
    expect(await second.lets(other.access_token)).toBe(true);
    expect((await second.refresh(CLAUDE, other.refresh_token)).status).toBe(200);
  });

  it("keep their connection", async () => {
    const server = await start(createConnectionStore());
    const old = await server.connect(CLAUDE);
    const next = (await (await server.refresh(CLAUDE, old.refresh_token)).json()) as Tokens;
    const connection = await server.connectionOf(old.access_token);
    expect(connection).toBeTruthy();
    expect(await server.connectionOf(next.access_token)).toBe(connection);
  });

  it("stay valid when the exchange could not be stored", async () => {
    const disk = { full: false };
    const server = await start(
      createConnectionStore({
        write: async () => {
          if (disk.full) throw new Error("disk full");
        },
      })
    );
    const tokens = await server.connect(CLAUDE);
    disk.full = true;
    const failed = await server.refresh(CLAUDE, tokens.refresh_token);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ error: "server_error" });
    disk.full = false;
    expect((await server.refresh(CLAUDE, tokens.refresh_token)).status).toBe(200);
  });
});

// They could not be ended: an access token would outlive the connection that
// replaced it. So they are not taken over, and every agent signs in once.
describe("tokens issued before connections were stored", () => {
  const old = { clientId: CLAUDE.id, scopes: ["mcp"], ttlSeconds: 3600 };

  it("open nothing any more, and the same agent signs in again", async () => {
    const server = await start(createConnectionStore());
    const access = await signToken({ ...old, type: "access" }, SECRET);
    const refresh = await signToken({ ...old, type: "refresh", jti: "before" }, SECRET);
    expect(await server.lets(access)).toBe(false);
    const answer = await server.refresh(CLAUDE, refresh);
    expect(answer.status).toBe(400);
    expect(await answer.json()).toMatchObject({ error: "invalid_grant" });

    expect(await server.lets((await server.connect(CLAUDE)).access_token)).toBe(true);
  });
});

describe("ending one connection", () => {
  it.each(["access_token", "refresh_token"] as const)(
    "is possible for the agent itself, by its %s",
    async (kind) => {
      const server = await start(createConnectionStore());
      const codex = await server.register("Codex");
      const [mine, other] = [await server.connect(codex), await server.connect(CLAUDE)];

      expect((await server.revoke(codex, mine[kind])).status).toBe(200);

      expect(await server.lets(mine.access_token)).toBe(false);
      expect((await server.refresh(codex, mine.refresh_token)).status).toBe(400);
      expect(await server.lets(other.access_token)).toBe(true);
      expect((await server.refresh(CLAUDE, other.refresh_token)).status).toBe(200);
    }
  );

  it("is not possible with a token of another agent", async () => {
    const server = await start(createConnectionStore());
    const codex = await server.register("Codex");
    const { access_token } = await server.connect(CLAUDE);
    expect((await server.revoke(codex, access_token)).status).toBe(200);
    expect(await server.lets(access_token)).toBe(true);
  });

  it("is possible for the owner, who sees them all", async () => {
    const server = await start(createConnectionStore());
    const codex = await server.register("Codex");
    const [mine, other] = [await server.connect(codex), await server.connect(CLAUDE)];

    const listed = await server.owner("/connections");
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("no-store");
    const text = await listed.text();
    expect(text).not.toContain(mine.access_token);
    const { connections } = JSON.parse(text) as { connections: Array<Record<string, string>> };
    expect(connections.map(({ name }) => name).sort()).toEqual([
      "Claude (claude.ai)",
      "Codex (127.0.0.1)",
    ]);
    const { id } = connections.find(({ name }) => name!.startsWith("Codex"))!;
    expect(id).toBe(await server.connectionOf(mine.access_token));

    expect((await server.owner(`/connections/${id}`, "DELETE")).status).toBe(200);
    expect((await server.owner(`/connections/${id}`, "DELETE")).status).toBe(404);
    expect(await server.lets(mine.access_token)).toBe(false);
    expect(await server.lets(other.access_token)).toBe(true);
  });

  it("tells the owner when it could not be stored, and changes nothing", async () => {
    const disk = { full: false };
    const connections = createConnectionStore({
      write: () => (disk.full ? Promise.reject(new Error("disk full")) : Promise.resolve()),
    });
    const server = await start(connections);
    const { access_token } = await server.connect(CLAUDE);
    disk.full = true;
    const answer = await server.owner(`/connections/${connections.list()[0]!.id}`, "DELETE");
    expect(answer.status).toBe(500);
    expect(((await answer.json()) as { message: string }).message).toMatch(/still open/);
    expect(await server.lets(access_token)).toBe(true);
  });

  it("is not possible for an agent through the owner's address", async () => {
    const connections = createConnectionStore();
    const server = await start(connections);
    const { access_token } = await server.connect(CLAUDE);
    const { id } = connections.list()[0]!;
    for (const token of [access_token, "wrong", ""]) {
      expect((await server.owner("/connections", "GET", token)).status).toBe(401);
      expect((await server.owner(`/connections/${id}`, "DELETE", token)).status).toBe(401);
    }
    expect(connections.isOpen(id)).toBe(true);
  });
});

describe("an authorization code", () => {
  it("is not used up by a request that is refused", async () => {
    const server = await start(createConnectionStore());
    const codex = await server.register("Codex");
    const grant = await server.code(CLAUDE);
    expect((await server.redeem({ ...CLAUDE, id: codex.id }, grant)).status).toBe(400);
    expect(
      (await server.redeem({ ...CLAUDE, redirect: "https://other.example/cb" }, grant)).status
    ).toBe(400);

    const wrongResource = await server.redeem(CLAUDE, grant, "https://other.example/mcp");
    expect(wrongResource.status).toBe(400);
    expect(await wrongResource.json()).toMatchObject({ error: "invalid_target" });

    expect((await server.redeem(CLAUDE, grant, `${PUBLIC_URL}/mcp`)).status).toBe(200);
    expect((await server.redeem(CLAUDE, grant)).status).toBe(400);
  });

  it("is not given out for another resource", async () => {
    const server = await start(createConnectionStore());
    await expect(server.code(CLAUDE, "https://other.example/mcp")).rejects.toThrow(
      "invalid_target"
    );
    await expect(server.code(CLAUDE, `${PUBLIC_URL}/mcp`)).resolves.toBeTruthy();
  });

  it("counts again when its connection could not be stored", async () => {
    const disk = { full: true };
    const server = await start(
      createConnectionStore({
        write: () => (disk.full ? Promise.reject(new Error("disk full")) : Promise.resolve()),
      })
    );
    const grant = await server.code(CLAUDE);
    expect((await server.redeem(CLAUDE, grant)).status).toBe(500);
    disk.full = false;
    expect((await server.redeem(CLAUDE, grant)).status).toBe(200);
    expect((await server.redeem(CLAUDE, grant)).status).toBe(400);
  });

  it("ends the connection made with it when it is sent again, and no other", async () => {
    const connections = createConnectionStore();
    const server = await start(connections);
    const other = await server.connect(CLAUDE);
    const grant = await server.code(CLAUDE);
    const tokens = (await (await server.redeem(CLAUDE, grant)).json()) as Tokens;
    expect(await server.lets(tokens.access_token)).toBe(true);

    const replay = await server.redeem(CLAUDE, grant);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });

    expect(await server.lets(tokens.access_token)).toBe(false);
    expect((await server.refresh(CLAUDE, tokens.refresh_token)).status).toBe(400);
    expect(await server.lets(other.access_token)).toBe(true);
    expect(connections.list()).toHaveLength(1);
  });

  it("ends nothing when it is sent again without its verifier or by another agent", async () => {
    const server = await start(createConnectionStore());
    const codex = await server.register("Codex");
    const grant = await server.code(CLAUDE);
    const { access_token } = (await (await server.redeem(CLAUDE, grant)).json()) as Tokens;

    const guessed = { ...grant, code_verifier: randomBytes(32).toString("base64url") };
    expect((await server.redeem(CLAUDE, guessed)).status).toBe(400);
    expect((await server.redeem(codex, grant)).status).toBe(400);
    expect(await server.lets(access_token)).toBe(true);
  });

  it("is taken once while its connection is still being stored", async () => {
    const written: Array<() => void> = [];
    const connections = createConnectionStore({
      write: () => new Promise((resolve) => written.push(resolve)),
    });
    const server = await start(connections);
    const grant = await server.code(CLAUDE);
    const first = server.redeem(CLAUDE, grant);
    await vi.waitFor(() => expect(written).toHaveLength(1));
    expect((await server.redeem(CLAUDE, grant)).status).toBe(400);
    written[0]!();
    expect((await first).status).toBe(200);
    expect(connections.list()).toHaveLength(1);
  });
});
