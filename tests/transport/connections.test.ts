import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createConnectionStore,
  openConnectionFile,
  type ConnectionStore,
} from "../../src/transport/connections.js";

const DAY = 86_400;
const now = (): number => Math.floor(Date.now() / 1000);
const token = (id: string, days = 30): { id: string; expiresAt: number } => ({
  id,
  expiresAt: now() + days * DAY,
});
const CLAUDE = { clientId: "claude", name: "Claude (claude.ai)" };
const CODEX = { clientId: "codex", name: "Codex (127.0.0.1)" };

/** A store and what it wrote, so that a restart can be played. */
function onDisk(before?: string): {
  store: ConnectionStore;
  disk: { text: string | undefined; full: boolean };
  restart: () => ConnectionStore;
} {
  const disk = { text: before, full: false };
  const write = async (text: string): Promise<void> => {
    if (disk.full) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    disk.text = text;
  };
  const open = (): ConnectionStore => createConnectionStore({ text: disk.text, write });
  return { store: open(), disk, restart: open };
}

describe("connections", () => {
  it("knows the connections that were opened, and no others", async () => {
    const { store } = onDisk();
    const id = await store.open(CLAUDE, token("r1"));
    expect(store.isOpen(id)).toBe(true);
    expect(store.isOpen("made-up")).toBe(false);
    expect(store.list()).toEqual([expect.objectContaining({ id, ...CLAUDE })]);
  });

  it("renews a connection with its current refresh token", async () => {
    const { store, restart } = onDisk();
    const id = await store.open(CLAUDE, token("r1"));
    expect(await store.renew(id, "r1", token("r2"))).toBe("renewed");
    expect(await store.renew(id, "r2", token("r3"))).toBe("renewed");
    expect(await restart().renew(id, "r3", token("r4"))).toBe("renewed");
  });

  // Thief or owner: whoever used it first, one of the two must not go on (RFC 9700, 4.14.2).
  it("ends the connection whose refresh token is used twice, and no other", async () => {
    const { store, restart } = onDisk();
    const claude = await store.open(CLAUDE, token("c1"));
    const codex = await store.open(CODEX, token("x1"));
    await store.renew(claude, "c1", token("c2"));

    const later = restart();
    const closed = vi.fn();
    later.onClosed(closed);
    expect(await later.renew(claude, "c1", token("c3"))).toBe("replayed");

    expect(closed.mock.calls).toEqual([[claude]]);
    for (const each of [later, restart()]) {
      expect(each.isOpen(claude)).toBe(false);
      expect(await each.renew(claude, "c2", token("c3"))).toBe("closed");
      expect(each.isOpen(codex)).toBe(true);
    }
  });

  it("does not let two simultaneous uses both through", async () => {
    const { store } = onDisk();
    const id = await store.open(CLAUDE, token("r1"));
    const outcomes = await Promise.all([
      store.renew(id, "r1", token("a")),
      store.renew(id, "r1", token("b")),
    ]);
    expect(outcomes).toEqual(["renewed", "replayed"]);
    expect(store.isOpen(id)).toBe(false);
  });

  describe("tokens from before connections were stored", () => {
    it("become a connection once, also after a restart", async () => {
      const { store, restart } = onDisk();
      const id = await store.adopt(token("old"), CLAUDE, token("r1"));
      expect(store.isOpen(id!)).toBe(true);
      expect(await store.adopt(token("old"), CLAUDE, token("r2"))).toBeUndefined();
      expect(await restart().adopt(token("old"), CLAUDE, token("r2"))).toBeUndefined();
      expect(await restart().renew(id!, "r1", token("r2"))).toBe("renewed");
    });
  });

  describe("closing", () => {
    it("ends one connection and leaves the others", async () => {
      const { store, restart } = onDisk();
      const claude = await store.open(CLAUDE, token("c1"));
      const codex = await store.open(CODEX, token("x1"));
      const closed = vi.fn();
      store.onClosed(closed);

      expect(await store.close(claude)).toBe(true);

      expect(closed.mock.calls).toEqual([[claude]]);
      for (const each of [store, restart()]) {
        expect(each.isOpen(claude)).toBe(false);
        expect(each.isOpen(codex)).toBe(true);
        expect(await each.renew(claude, "c1", token("c2"))).toBe("closed");
      }
    });

    it("says when there was nothing to close", async () => {
      const { store } = onDisk();
      const closed = vi.fn();
      store.onClosed(closed);
      expect(await store.close("made-up")).toBe(false);
      expect(closed).not.toHaveBeenCalled();
    });
  });

  it("changes nothing that it could not store", async () => {
    const { store, disk } = onDisk();
    const id = await store.open(CLAUDE, token("r1"));
    disk.full = true;
    await expect(store.renew(id, "r1", token("r2"))).rejects.toThrow("no space");
    await expect(store.open(CODEX, token("x1"))).rejects.toThrow("no space");
    await expect(store.close(id)).rejects.toThrow("no space");
    expect(store.list().map((connection) => connection.id)).toEqual([id]);

    // The client still holds r1 and may use it once the disk has room again.
    disk.full = false;
    expect(await store.renew(id, "r1", token("r2"))).toBe("renewed");
  });

  it("forgets what has expired", async () => {
    const { store, disk } = onDisk();
    const old = await store.open(CLAUDE, token("r1", -1));
    await store.adopt(token("long-gone", -1), CLAUDE, token("r2", -1));
    expect(store.list()).toEqual([]);
    await store.open(CODEX, token("x1"));
    expect(disk.text).not.toContain(old);
    expect(disk.text).not.toContain("long-gone");
  });

  it("does not list a connection that ran out since the last change", async () => {
    const { store } = onDisk();
    await store.open(CLAUDE, token("r1", 1));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * DAY * 1000);
    expect(store.list()).toEqual([]);
    vi.restoreAllMocks();
  });

  it("works without a disk", async () => {
    const store = createConnectionStore();
    const id = await store.open(CLAUDE, token("r1"));
    expect(await store.renew(id, "r1", token("r2"))).toBe("renewed");
  });
});

describe("the connections file", () => {
  let directory: string;
  let path: string;
  const logger = { error: vi.fn() };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "whoop-connections-"));
    path = join(directory, "connections.json");
    logger.error.mockReset();
  });
  afterEach(async () => {
    await rm(directory, { recursive: true });
  });

  it("starts empty, is private, and leaves the WHOOP tokens beside it alone", async () => {
    await writeFile(join(directory, "tokens.json"), "whoop");
    const store = await openConnectionFile(path, logger);
    expect(store.list()).toEqual([]);
    const id = await store.open(CLAUDE, token("r1"));

    expect((await openConnectionFile(path, logger)).isOpen(id)).toBe(true);
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readFile(join(directory, "tokens.json"), "utf-8")).toBe("whoop");
    expect((await readdir(directory)).sort()).toEqual(["connections.json", "tokens.json"]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  // Nobody gets in by it: without its record a connection is closed.
  it.each(["{", "[]", '{"version":2,"connections":[],"spentTokens":[]}'])(
    "sets a file aside that reads %s",
    async (content) => {
      await writeFile(path, content);
      const store = await openConnectionFile(path, logger);
      expect(store.list()).toEqual([]);
      await store.open(CLAUDE, token("r1"));
      expect(await readFile(`${path}.broken`, "utf-8")).toBe(content);
      expect(logger.error).toHaveBeenCalledOnce();
    }
  );

  it("does not start over when the file is there but cannot be read", async () => {
    await mkdir(path);
    await expect(openConnectionFile(path, logger)).rejects.toThrow();
  });
});
