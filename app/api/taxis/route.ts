import { getTaxiAvailability } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "taxis",
    { maxRequests: 60, serviceLabel: "Taxi availability", sharedCache: SHARED_FEED_CACHE.minute },
    (signal) => getTaxiAvailability(signal),
  );
}
