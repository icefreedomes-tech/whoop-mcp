/**
 * One of several processes that share a token directory. It waits until all of
 * them have started, renews the tokens as the server does and prints what it got.
 */
import { createTokenKeeper } from "../../src/auth/token-keeper.js";
import { createTokenRefresh } from "../../src/auth/token-refresh.js";
import { openTokenFiles } from "../../src/auth/token-store.js";

const [directory = "", whoop = "", rejected = ""] = process.argv.slice(2);
const { fetch } = globalThis;
const token = await fetch(`${whoop}/start`).then((answer) => answer.text());
globalThis.fetch = (_url, init) => fetch(token, init);

const keeper = createTokenKeeper(openTokenFiles(directory));
const renew = createTokenRefresh({ clientId: "id", clientSecret: "secret" }, keeper);
const said = await renew(rejected).catch((error: Error) => `failed: ${error.message}`);
process.stdout.write(said);
