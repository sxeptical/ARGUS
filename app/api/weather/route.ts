import { getWeather } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";
import type { WeatherData } from "@/types";

export async function GET(request: Request) {
  return handle(
    request,
    "weather",
    {
      maxRequests: 120,
      serviceLabel: "Weather data",
      sharedCache: {
        ...SHARED_FEED_CACHE.standard,
        // A partial snapshot must never be cached as if it were complete.
        cacheable: (data: WeatherData) => !data.missingFeeds?.length,
      },
    },
    (signal) => getWeather(signal),
  );
}
