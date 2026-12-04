import { getTrainCrowds } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "train-crowds",
    { maxRequests: 120, serviceLabel: "Train crowd data", sharedCache: SHARED_FEED_CACHE.slow },
    (signal) => getTrainCrowds(signal),
  );
}
