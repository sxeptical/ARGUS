import { getEvChargingLocations } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(request, "ev-chargers", { maxRequests: 60, serviceLabel: "EV charging point data", sharedCache: SHARED_FEED_CACHE.standard }, (signal) => getEvChargingLocations(signal));
}
