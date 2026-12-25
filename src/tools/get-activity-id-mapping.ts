import type { WhoopClient } from "../api/client.js";
import type { ActivityIdMapping } from "../api/types.js";
import { ENDPOINT_ACTIVITY_MAPPING } from "../api/endpoints.js";

/** Resolve a legacy numeric activity identifier into a v2 UUID. */
export async function getActivityIdMapping(
  client: WhoopClient,
  id: number
): Promise<ActivityIdMapping> {
  return client.get<ActivityIdMapping>(`${ENDPOINT_ACTIVITY_MAPPING}/${id}`);
}
