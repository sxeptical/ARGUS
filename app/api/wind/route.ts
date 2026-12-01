import { getWindStations } from "@/lib/api-clients";
import { handle } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "wind",
    { maxRequests: 60, serviceLabel: "NEA Wind Vectors" },
    (signal) => getWindStations(signal),
  );
}
