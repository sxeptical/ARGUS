import { getFlights, isPartialFlightSnapshot } from "@/lib/api-clients";
import { FLIGHTS_ENABLED } from "@/lib/features";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";
import type { FlightState } from "@/types";

export async function GET(request: Request) {
  return handle(
    request,
    "flights",
    {
      maxRequests: 60,
      serviceLabel: "Flight data",
      sharedCache: {
        ...SHARED_FEED_CACHE.live,
        // A budget-truncated snapshot is incomplete; do not share it.
        cacheable: (data: FlightState[]) => !isPartialFlightSnapshot(data),
      },
    },
    (signal) => (FLIGHTS_ENABLED ? getFlights(signal) : []),
  );
}
