import { getTaxiAvailability } from "@/lib/api-clients";
import { handle } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "taxis",
    { maxRequests: 60, serviceLabel: "Taxi availability" },
    (signal) => getTaxiAvailability(signal),
  );
}
