import { getTravelTimes } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "travel-times",
    { maxRequests: 120, serviceLabel: "Expressway travel time data", sharedCache: SHARED_FEED_CACHE.standard },
    (signal) => getTravelTimes(signal),
  );
}
