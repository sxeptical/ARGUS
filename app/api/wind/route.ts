import { getWindStations } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "wind",
    { maxRequests: 60, serviceLabel: "NEA Wind Vectors", sharedCache: SHARED_FEED_CACHE.short },
    (signal) => getWindStations(signal),
  );
}
