import { getCarparkAvailability } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(request, "carparks", { maxRequests: 120, serviceLabel: "Carpark availability data", sharedCache: SHARED_FEED_CACHE.minute }, (signal) => getCarparkAvailability(signal));
}
