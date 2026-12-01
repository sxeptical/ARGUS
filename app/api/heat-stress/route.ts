import { getHeatStress } from "@/lib/api-clients";
import { handle } from "@/lib/route-utils";

export async function GET(request: Request) {
  return handle(
    request,
    "heat-stress",
    { maxRequests: 60, serviceLabel: "NEA Heat Stress (WBGT)" },
    (signal) => getHeatStress(signal),
  );
}
