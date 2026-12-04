import { getTrafficCameras } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "cameras",
    { maxRequests: 120, serviceLabel: "Traffic camera data", sharedCache: SHARED_FEED_CACHE.minute },
    (signal) => getTrafficCameras(signal),
  );
}
