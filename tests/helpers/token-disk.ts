import type { OAuthTokens, TokenFiles } from "../../src/auth/token-store.js";

/** The token files of several processes, without a disk. */
export interface TokenDisk {
  stored: OAuthTokens | null;
  /** The refresh token that was sent and whose outcome nobody has noted. */
  sent: string | undefined;
  /** How many of the next writes of tokens fail. */
  failures: number;
  /** What fails at every call, with the code of the error. */
  broken: Partial<Record<keyof TokenFiles, string>>;
  writes: string[];
  files: TokenFiles;
}

export function createTokenDisk(stored: OAuthTokens | null, failures = 0): TokenDisk {
  let last: Promise<unknown> = Promise.resolve();
  const guard = (name: keyof TokenFiles): void => {
    const code = disk.broken[name];
    if (code) throw Object.assign(new Error(`${name} failed`), { code });
  };
  const disk: TokenDisk = {
    stored,
    sent: undefined,
    failures,
    broken: {},
    writes: [],
    files: {
      load: async () => disk.stored,
      stored: async () => {
        guard("stored");
        return disk.stored;
      },
      save: async (tokens) => {
        disk.writes.push(tokens.access_token);
        if (disk.failures > 0) {
          disk.failures--;
          throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
        }
        disk.stored = tokens;
      },
      lock: (work) => {
        const mine = last.then(work);
        last = mine.catch(() => {});
        return mine;
      },
      markSent: async (refreshToken) => {
        guard("markSent");
        disk.sent = refreshToken;
      },
      wasSent: async (refreshToken) => disk.sent === refreshToken,
      clearSent: async () => {
        disk.sent = undefined;
      },
    },
  };
  return disk;
}
