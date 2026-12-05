import { getTrafficIncidents } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(request, "incidents", { maxRequests: 120, serviceLabel: "Road incident data", sharedCache: SHARED_FEED_CACHE.minute }, (signal) => getTrafficIncidents(signal));
}
