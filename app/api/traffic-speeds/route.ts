import { getTrafficSpeedBands } from "@/lib/api-clients";
import { handle } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "traffic-speeds",
    { maxRequests: 60, serviceLabel: "Traffic speed band data" },
    (signal) => getTrafficSpeedBands(signal),
  );
}
