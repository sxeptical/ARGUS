import { getNews, isPartialNews } from "@/lib/api-clients";
import { handle, SHARED_FEED_CACHE } from "@/lib/route-utils";
import type { NewsItem } from "@/types";

export async function GET(request: Request) {
  return handle(
    request,
    "news",
    {
      maxRequests: 120,
      serviceLabel: "News data",
      sharedCache: {
        ...SHARED_FEED_CACHE.slow,
        cacheable: (items: NewsItem[]) => !isPartialNews(items),
      },
    },
    (signal) => getNews(signal),
  );
}
