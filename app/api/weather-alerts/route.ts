import { getWeatherAlerts } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";
import type { WeatherAlerts } from "@/types";

export async function GET(request: Request) {
  return handle(
    request,
    "weather-alerts",
    {
      maxRequests: 120,
      serviceLabel: "Lightning and rain data",
      sharedCache: {
        ...SHARED_FEED_CACHE.short,
        cacheable: (alerts: WeatherAlerts) =>
          alerts.lightning !== null && alerts.rain !== null,
      },
    },
    (signal) => getWeatherAlerts(signal),
  );
}
