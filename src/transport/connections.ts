/**
 * The agents that may use this server: one connection for each approval by the
 * owner. It keeps its id while its tokens are renewed, so it can be ended alone,
 * and it knows its current refresh token, so an older one is recognised as spent.
 *
 * Every change is written before it counts. If the write fails, nothing has
 * changed: the client still holds a valid token and may ask again.
 */

import { randomUUID } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { z } from "zod";
import { writePrivateFile } from "../auth/private-file.js";
import type { Logger } from "../logging/logger.js";

const connectionSchema = z.object({
  id: z.string().min(1),
  clientId: z.string(),
  /** For the owner's eyes. An agent may call itself anything. */
  name: z.string(),
  openedAt: z.string(),
  renewedAt: z.string(),
  /** When its refresh token runs out, in seconds. */
  expiresAt: z.number(),
  /** The id of the one refresh token that is still good. The token itself is not kept. */
  refreshId: z.string(),
});

const refreshTokenSchema = z.object({ id: z.string(), expiresAt: z.number() });

const fileSchema = z.object({
  version: z.literal(1),
  connections: z.array(connectionSchema),
  /** Used refresh tokens from the time before connections were stored. */
  spentTokens: z.array(refreshTokenSchema),
});

type State = z.infer<typeof fileSchema>;
export type Connection = z.infer<typeof connectionSchema>;
/** A refresh token as far as it is remembered: its `jti` and `exp`. */
export type RefreshTokenId = z.infer<typeof refreshTokenSchema>;
export type Agent = Pick<Connection, "clientId" | "name">;

type Renewal = "renewed" | "replayed" | "closed";

export interface ConnectionStore {
  /** A new approval by the owner. Resolves to the id of the connection. */
  open(agent: Agent, refresh: RefreshTokenId): Promise<string>;
  /**
   * Replace the refresh token of a connection. One that comes a second time
   * ends the connection: two hold it, and nobody can tell which is the thief.
   */
  renew(id: string, used: string, next: RefreshTokenId): Promise<Renewal>;
  /** Open a connection for a refresh token without one; undefined if it was used before. */
  adopt(used: RefreshTokenId, agent: Agent, next: RefreshTokenId): Promise<string | undefined>;
  /** End a connection; false if there is none. */
  close(id: string): Promise<boolean>;
  isOpen(id: string): boolean;
  list(): Connection[];
  /** Called with the id of every connection that ends. */
  onClosed(listener: (id: string) => void): void;
}

export interface ConnectionStoreOptions {
  /** What was written last. */
  text?: string | undefined;
  /** Without it the connections end with the process. */
  write?: (text: string) => Promise<void>;
}

function withoutExpired(state: State): State {
  const now = Date.now() / 1000;
  return {
    ...state,
    connections: state.connections.filter(({ expiresAt }) => expiresAt > now),
    spentTokens: state.spentTokens.filter(({ expiresAt }) => expiresAt > now),
  };
}

function without(state: State, id: string): State {
  return { ...state, connections: state.connections.filter((each) => each.id !== id) };
}

function newConnection(agent: Agent, refresh: RefreshTokenId): Connection {
  const at = new Date().toISOString();
  return {
    id: randomUUID(),
    clientId: agent.clientId,
    name: agent.name,
    openedAt: at,
    renewedAt: at,
    expiresAt: refresh.expiresAt,
    refreshId: refresh.id,
  };
}

/** @throws if `text` is not what a store wrote. */
export function createConnectionStore({
  text,
  write,
}: ConnectionStoreOptions = {}): ConnectionStore {
  let state: State =
    text === undefined
      ? { version: 1, connections: [], spentTokens: [] }
      : fileSchema.parse(JSON.parse(text));
  const listeners: Array<(id: string) => void> = [];
  let last: Promise<unknown> = Promise.resolve();

  /**
   * Decide on the state as it is now and store the outcome, one change after
   * the other. An `edit` that returns no new state changes nothing.
   */
  function change<T>(edit: (current: State) => { result: T; next?: State }): Promise<T> {
    const run = async (): Promise<T> => {
      const { result, next } = edit(state);
      if (next) {
        const kept = withoutExpired(next);
        await write?.(JSON.stringify(kept, null, 2));
        state = kept;
      }
      return result;
    };
    const done = last.then(run, run);
    last = done.catch(() => {});
    return done;
  }

  function announceEnd(id: string): void {
    for (const listener of listeners) listener(id);
  }

  return {
    open: (agent, refresh) =>
      change((current) => {
        const connection = newConnection(agent, refresh);
        return {
          result: connection.id,
          next: { ...current, connections: [...current.connections, connection] },
        };
      }),

    renew: async (id, used, next) => {
      const outcome = await change<Renewal>((current) => {
        const known = current.connections.find((connection) => connection.id === id);
        if (!known) return { result: "closed" };
        if (known.refreshId !== used) return { result: "replayed", next: without(current, id) };
        const renewed = {
          ...known,
          renewedAt: new Date().toISOString(),
          expiresAt: next.expiresAt,
          refreshId: next.id,
        };
        const connections = current.connections.map((each) => (each === known ? renewed : each));
        return { result: "renewed", next: { ...current, connections } };
      });
      if (outcome === "replayed") announceEnd(id);
      return outcome;
    },

    adopt: (used, agent, next) =>
      change<string | undefined>((current) => {
        if (current.spentTokens.some(({ id }) => id === used.id)) return { result: undefined };
        const connection = newConnection(agent, next);
        return {
          result: connection.id,
          next: {
            ...current,
            connections: [...current.connections, connection],
            spentTokens: [...current.spentTokens, used],
          },
        };
      }),

    close: async (id) => {
      const closed = await change((current) =>
        current.connections.some((connection) => connection.id === id)
          ? { result: true, next: without(current, id) }
          : { result: false }
      );
      if (closed) announceEnd(id);
      return closed;
    },

    isOpen: (id) => state.connections.some((connection) => connection.id === id),
    list: () => withoutExpired(state).connections,
    onClosed: (listener) => {
      listeners.push(listener);
    },
  };
}

/**
 * The connections kept in a private file. One that cannot be understood is set
 * aside, and every agent has to connect again. One that cannot be read stops
 * the start: going on without it would overwrite it.
 */
export async function openConnectionFile(
  path: string,
  logger?: Pick<Logger, "error">
): Promise<ConnectionStore> {
  const write = async (content: string): Promise<void> => {
    try {
      await writePrivateFile(path, content);
    } catch (error: unknown) {
      logger?.error("connections not stored, the change is refused", {
        reason: (error as NodeJS.ErrnoException).code ?? "unknown",
      });
      throw error;
    }
  };
  const text = await readFile(path, "utf-8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  try {
    return createConnectionStore({ text, write });
  } catch {
    await rename(path, `${path}.broken`);
    logger?.error("connections file is damaged and was set aside, agents have to connect again");
    return createConnectionStore({ write });
  }
}
