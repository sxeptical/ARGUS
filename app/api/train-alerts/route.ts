import { getTrainServiceAlerts } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "train-alerts",
    { maxRequests: 120, serviceLabel: "Train service alert data", sharedCache: SHARED_FEED_CACHE.minute },
    (signal) => getTrainServiceAlerts(signal),
  );
}
