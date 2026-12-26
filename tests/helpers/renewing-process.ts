/**
 * One of several processes that share a token directory. It waits until all of
 * them have started, renews the tokens as the server does and prints what it got.
 */
import { createTokenKeeper } from "../../src/auth/token-keeper.js";
import { createTokenRefresh } from "../../src/auth/token-refresh.js";
import { loadTokens, lockTokens, saveTokens } from "../../src/auth/token-store.js";

const [directory = "", whoop = "", rejected = ""] = process.argv.slice(2);
const { fetch } = globalThis;
await fetch(`${whoop}/start`);
globalThis.fetch = (_url, init) => fetch(`${whoop}/token`, init);

const keeper = createTokenKeeper({
  load: () => loadTokens(directory),
  save: (tokens) => saveTokens(tokens, directory),
  lock: (work) => lockTokens(work, directory),
});
const renew = createTokenRefresh({ clientId: "id", clientSecret: "secret" }, keeper);
const said = await renew(rejected).catch((error: Error) => `failed: ${error.message}`);
process.stdout.write(said);
