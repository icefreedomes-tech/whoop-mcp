import type { WhoopClient } from "../api/client.js";
import type { Sleep } from "../api/types.js";
import { ENDPOINT_CYCLE } from "../api/endpoints.js";

/** Read the sleep WHOOP associates with a particular physiological cycle. */
export async function getSleepForCycle(client: WhoopClient, id: number): Promise<Sleep> {
  return client.get<Sleep>(`${ENDPOINT_CYCLE}/${id}/sleep`);
}
