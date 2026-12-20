import { describe, expect, test } from "bun:test";
import { GET as getFlights } from "@/app/api/flights/route";
import { GET as getFeedback } from "@/app/api/feedback/route";
import { GET as getVersion } from "@/app/api/version/route";
import { GET as getNews } from "@/app/api/news/route";
import { GET as getTrainCrowds } from "@/app/api/train-crowds/route";
import { GET as getWeatherAlerts } from "@/app/api/weather-alerts/route";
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

  test("a budget-truncated flights snapshot stays no-store", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    let releaseFlights: () => void = () => {};
    const flightsGate = new Promise<void>((resolve) => {
      releaseFlights = resolve;
    });
    let markFetchStarted: () => void = () => {};
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    try {
      const response = await withFetch(
        async (input) => {
          if (String(input).includes("api.adsb.lol")) {
            markFetchStarted();
            await flightsGate;
            return Response.json({
              now: 1_760_000_000_000,
              ac: [
                {
                  hex: "76f001",
                  flight: "SIA001",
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
        async () => {
          const pending = getFlights(
            new Request("https://example.test/api/flights"),
          );
          await fetchStarted;
          now += 20_000;
          releaseFlights();
          return pending;
        },
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    } finally {
      Date.now = realNow;
    }
  });

  test("an empty budget-truncated flights snapshot stays no-store", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    let releaseFlights: () => void = () => {};
    const flightsGate = new Promise<void>((resolve) => {
      releaseFlights = resolve;
    });
    let markFetchStarted: () => void = () => {};
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    try {
      const response = await withFetch(
        async (input) => {
          if (String(input).includes("api.adsb.lol")) {
            markFetchStarted();
            await flightsGate;
            return Response.json({
              now: 1_760_000_000_000,
              ac: [
                {
                  hex: "76f101",
                  flight: "TRN101",
                  lat: 1.2,
                  lon: 103.9915,
                  alt_baro: 8_000,
                  gs: 400,
                  track: 90,
                  seen: 1,
                },
              ],
            });
          }
          throw new Error("fallbacks must not be called");
        },
        async () => {
          const pending = getFlights(
            new Request("https://example.test/api/flights"),
          );
          await fetchStarted;
          now += 20_000;
          releaseFlights();
          return pending;
        },
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([]);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    } finally {
      Date.now = realNow;
    }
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

  test("a complete weather snapshot is shared", async () => {
    const response = await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("2-hour-weather-forecast")) {
          return Response.json({
            items: [
              {
                timestamp: "2026-01-01T00:00:00.000Z",
                forecasts: [{ area: "Singapore", forecast: "Cloudy" }],
              },
            ],
          });
        }
        if (url.includes("/psi")) {
          return Response.json({
            items: [
              {
                timestamp: "2026-01-01T00:00:00+08:00",
                readings: { psi_twenty_four_hourly: { north: 50 } },
              },
            ],
          });
        }
        if (url.includes("/air-temperature") || url.includes("/relative-humidity")) {
          return Response.json({
            items: [
              {
                timestamp: "2026-01-01T00:00:00+08:00",
                readings: [{ value: 30 }],
              },
            ],
          });
        }
        if (url.includes("/uv")) {
          return Response.json({
            data: {
              records: [
                {
                  updatedTimestamp: "2026-01-01T00:00:00+08:00",
                  timestamp: "2026-01-01T00:00:00+08:00",
                  index: [{ hour: "2026-01-01T00:00:00+08:00", value: 5 }],
                },
              ],
            },
          });
        }
        if (url.includes("/pm25")) {
          return Response.json({
            data: {
              items: [
                {
                  timestamp: "2026-01-01T00:00:00+08:00",
                  readings: { pm25_one_hourly: { north: 20 } },
                },
              ],
            },
          });
        }
        if (url.includes("/four-day-outlook")) {
          return Response.json({
            code: 0,
            data: { records: [{ timestamp: "2026-01-01T00:00:00+08:00", forecasts: [] }] },
          });
        }
        if (url.includes("/twenty-four-hr-forecast")) {
          return Response.json({ data: { records: [{ periods: [] }] } });
        }
        return new Response("unexpected", { status: 500 });
      },
      () => getWeather(new Request("https://example.test/api/weather")),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=0, s-maxage=10, stale-while-revalidate=10",
    );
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

describe("partial feed cache headers", () => {
  const rss = `<rss><channel><item><title>Singapore news</title><link>https://example.test/a</link><pubDate>Mon, 01 Jan 2026 00:00:00 GMT</pubDate></item></channel></rss>`;

  test("train crowds with missing lines stay no-store", async () => {
    const originalKey = process.env.LTA_API_KEY;
    process.env.LTA_API_KEY = "test-lta-key";
    try {
      const response = await withFetch(
        async (input) => {
          const line = new URL(String(input)).searchParams.get("TrainLine");
          if (line === "DTL") return new Response("down", { status: 503 });
          return Response.json({ value: [] });
        },
        () =>
          getTrainCrowds(new Request("https://example.test/api/train-crowds")),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    } finally {
      if (originalKey === undefined) delete process.env.LTA_API_KEY;
      else process.env.LTA_API_KEY = originalKey;
    }
  });

  test("complete train crowds remain shared", async () => {
    const originalKey = process.env.LTA_API_KEY;
    process.env.LTA_API_KEY = "test-lta-key";
    try {
      const response = await withFetch(
        async () => Response.json({ value: [] }),
        () =>
          getTrainCrowds(new Request("https://example.test/api/train-crowds")),
      );
      expect(response.headers.get("Cache-Control")).toBe(
        "public, max-age=0, s-maxage=15, stale-while-revalidate=15",
      );
    } finally {
      if (originalKey === undefined) delete process.env.LTA_API_KEY;
      else process.env.LTA_API_KEY = originalKey;
    }
  });

  test("news with a failed feed stays no-store", async () => {
    const response = await withFetch(
      async (input) => {
        if (String(input).includes("channelnewsasia")) {
          return new Response("down", { status: 503 });
        }
        return new Response(rss, {
          headers: { "content-type": "application/rss+xml" },
        });
      },
      () => getNews(new Request("https://example.test/api/news")),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toHaveLength(1);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  test("complete weather alerts remain shared", async () => {
    const response = await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("/two-hr-forecast")) {
          return new Response("down", { status: 503 });
        }
        const now = new Date().toISOString();
        if (url.includes("api=lightning")) {
          return Response.json({
            data: {
              records: [
                {
                  datetime: now,
                  item: {
                    readings: [
                      {
                        location: { latitude: 1.32, longitude: 103.92 },
                        type: "G",
                        datetime: now,
                      },
                    ],
                  },
                },
              ],
            },
          });
        }
        if (url.includes("/rainfall")) {
          return Response.json({
            data: {
              stations: [
                { id: "S1", location: { latitude: 1.32, longitude: 103.92 } },
              ],
              readings: [
                { timestamp: now, data: [{ stationId: "S1", value: 0 }] },
              ],
            },
          });
        }
        return new Response("unexpected", { status: 500 });
      },
      () =>
        getWeatherAlerts(
          new Request("https://example.test/api/weather-alerts"),
        ),
    );

    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=0, s-maxage=5, stale-while-revalidate=5",
    );
  });

  test("complete news remains shared", async () => {
    const response = await withFetch(
      async () =>
        new Response(rss, {
          headers: { "content-type": "application/rss+xml" },
        }),
      () => getNews(new Request("https://example.test/api/news")),
    );

    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=0, s-maxage=15, stale-while-revalidate=15",
    );
  });

  test("weather alerts with a missing feed stay no-store", async () => {
    const response = await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("/two-hr-forecast")) {
          return new Response("down", { status: 503 });
        }
        if (url.includes("api=lightning")) {
          return Response.json({ data: { records: [] } });
        }
        if (url.includes("/rainfall")) {
          return new Response("down", { status: 503 });
        }
        return new Response("unexpected", { status: 500 });
      },
      () =>
        getWeatherAlerts(
          new Request("https://example.test/api/weather-alerts"),
        ),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ rain: null });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
