import type { WhoopClient } from "../api/client.js";
import type { Recovery } from "../api/types.js";
import { ENDPOINT_CYCLE } from "../api/endpoints.js";

/** Read the recovery WHOOP associates with a particular physiological cycle. */
export async function getRecoveryForCycle(client: WhoopClient, id: number): Promise<Recovery> {
  return client.get<Recovery>(`${ENDPOINT_CYCLE}/${id}/recovery`);
}
