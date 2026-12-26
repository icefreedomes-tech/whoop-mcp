import { channel } from "node:diagnostics_channel";

/** What fetch throws when there was no connection to send the request over. */
export function neverSent(): TypeError {
  const cause = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  channel("undici:client:connectError").publish({ error: cause });
  return new TypeError("fetch failed", { cause });
}
