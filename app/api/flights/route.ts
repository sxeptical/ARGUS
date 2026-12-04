import { getFlights } from "@/lib/api-clients";
import { FLIGHTS_ENABLED } from "@/lib/features";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "flights",
    { maxRequests: 60, serviceLabel: "Flight data", sharedCache: SHARED_FEED_CACHE.live },
    (signal) => (FLIGHTS_ENABLED ? getFlights(signal) : []),
  );
}
