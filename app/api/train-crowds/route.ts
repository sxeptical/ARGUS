import { getTrainCrowds } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";
import type { TrainCrowds } from "@/types";

export async function GET(request: Request) {
  return handle(
    request,
    "train-crowds",
    {
      maxRequests: 120,
      serviceLabel: "Train crowd data",
      sharedCache: {
        ...SHARED_FEED_CACHE.slow,
        cacheable: (data: TrainCrowds) => data.missingLines.length === 0,
      },
    },
    (signal) => getTrainCrowds(signal),
  );
}
