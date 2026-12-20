import { getBusStops } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "bus-stops",
    { maxRequests: 60, serviceLabel: "Bus stop data", sharedCache: SHARED_FEED_CACHE.catalogue },
    (signal) => getBusStops(signal),
  );
}
