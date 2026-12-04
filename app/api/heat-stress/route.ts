import { getHeatStress } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "heat-stress",
    { maxRequests: 60, serviceLabel: "NEA Heat Stress (WBGT)", sharedCache: SHARED_FEED_CACHE.standard },
    (signal) => getHeatStress(signal),
  );
}
