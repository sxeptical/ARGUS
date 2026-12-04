import { describe, expect, test } from "bun:test";
import { GET as getFlights } from "@/app/api/flights/route";
import { GET as getFeedback } from "@/app/api/feedback/route";
import { GET as getVersion } from "@/app/api/version/route";
import { GET as getWeather } from "@/app/api/weather/route";
import { withFetch } from "./helpers/upstream";

describe("shared feed cache headers", () => {
  test("flights are publicly cacheable at the CDN", async () => {
    const response = await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("api.adsb.lol")) {
          return Response.json({
            now: 1_760_000_000_000,
            ac: [
              {
                hex: "76c301",
                flight: "SIA301",
                lat: 1.2,
                lon: 103.9915,
                alt_baro: 10_000,
                gs: 400,
                track: 0,
                seen: 1,
              },
            ],
          });
        }
        return new Response("not found", { status: 404 });
      },
      () => getFlights(new Request("https://example.test/api/flights")),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=0, s-maxage=3, stale-while-revalidate=2",
    );
    expect(response.headers.get("X-RateLimit-Remaining")).toBeNull();
  });

  test("a partial weather snapshot stays no-store", async () => {
    const response = await withFetch(
      async (input) => {
        if (String(input).includes("2-hour-weather-forecast")) {
          return Response.json({
            items: [
              {
                timestamp: "2026-01-01T00:00:00.000Z",
                forecasts: [{ area: "Singapore", forecast: "Cloudy" }],
              },
            ],
          });
        }
        return new Response("unavailable", { status: 503 });
      },
      () => getWeather(new Request("https://example.test/api/weather")),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  test("feedback eligibility and version stay no-store", async () => {
    const feedback = await getFeedback(
      new Request("https://example.test/api/feedback"),
    );
    expect(feedback.headers.get("Cache-Control")).toBe("no-store");

    const version = await getVersion();
    expect(version.headers.get("Cache-Control")).toBe(
      "no-store, max-age=0, must-revalidate",
    );
  });
});
