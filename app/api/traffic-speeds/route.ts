import { getTrafficSpeedBands } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "traffic-speeds",
    { maxRequests: 60, serviceLabel: "Traffic speed band data", sharedCache: SHARED_FEED_CACHE.standard },
    (signal) => getTrafficSpeedBands(signal),
  );
}
