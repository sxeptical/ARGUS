import { getTravelTimes } from "@/lib/api-clients";
import { handle } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "travel-times",
    { maxRequests: 120, serviceLabel: "Expressway travel time data" },
    (signal) => getTravelTimes(signal),
  );
}
