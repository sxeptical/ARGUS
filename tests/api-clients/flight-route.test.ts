import { describe, expect, test } from "bun:test";
import { getFlightRoute } from "@/lib/api-clients/flight-route";
import { withFetch } from "../helpers/upstream";

describe("getFlightRoute", () => {
  test("resolves origin and destination from adsbdb.com", async () => {
    const result = await withFetch(
      async (input) => {
        expect(String(input)).toContain("api.adsbdb.com/v0/callsign/SIA321");
        return Response.json({
          response: {
            flightroute: {
              callsign: "SIA321",
              callsign_iata: "SQ321",
              airline: { name: "Singapore Airlines", iata: "SQ", icao: "SIA" },
              origin: {
                iata_code: "LHR",
                icao_code: "EGLL",
                name: "London Heathrow Airport",
                municipality: "London",
                country_name: "United Kingdom",
              },
              destination: {
                iata_code: "SIN",
                icao_code: "WSSS",
                name: "Singapore Changi Airport",
                municipality: "Singapore",
                country_name: "Singapore",
              },
            },
          },
        });
      },
      () => getFlightRoute("sia321"),
    );

    expect(result).toEqual({
      callsign: "SIA321",
      iataFlight: "SQ321",
      airline: "Singapore Airlines",
      origin: {
        iata: "LHR",
        icao: "EGLL",
        name: "London Heathrow Airport",
        city: "London",
        country: "United Kingdom",
      },
      destination: {
        iata: "SIN",
        icao: "WSSS",
        name: "Singapore Changi Airport",
        city: "Singapore",
        country: "Singapore",
      },
    });
  });

  test("falls back to hexdb.io when adsbdb returns 404", async () => {
    const result = await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("api.adsbdb.com")) {
          return new Response(JSON.stringify({ response: "unknown callsign" }), {
            status: 404,
          });
        }
        expect(url).toContain("hexdb.io/api/v1/route/iata/TGW123");
        return Response.json({ flight: "TGW123", route: "SIN-BKK" });
      },
      () => getFlightRoute("TGW123"),
    );

    expect(result?.origin?.iata).toBe("SIN");
    expect(result?.destination?.iata).toBe("BKK");
  });

  test("returns null when neither provider knows the callsign", async () => {
    const result = await withFetch(
      async () => new Response("not found", { status: 404 }),
      () => getFlightRoute("PRIVATE1"),
    );

    expect(result).toBeNull();
  });
});

describe("getFlightRoute fallback", () => {
  test("falls back to hexdb when adsbdb returns malformed JSON", async () => {
    const result = await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("api.adsbdb.com")) {
          return new Response("not json", {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        expect(url).toContain("hexdb.io/api/v1/route/iata/TGW456");
        return Response.json({ flight: "TGW456", route: "SIN-BKK" });
      },
      () => getFlightRoute("TGW456"),
    );

    expect(result?.origin?.iata).toBe("SIN");
    expect(result?.destination?.iata).toBe("BKK");
  });

  test("falls back to hexdb when adsbdb times out", async () => {
    const originalSetTimeout = globalThis.setTimeout;
    let timeoutCalls = 0;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      timeoutCalls += 1;
      if (timeoutCalls === 1) {
        // Fire only adsbdb's request timeout; hexdb keeps the real one.
        queueMicrotask(fn);
        return 0;
      }
      return originalSetTimeout(fn, ms);
    }) as unknown as typeof setTimeout;

    try {
      const result = await withFetch(
        async (input, init) => {
          const url = String(input);
          if (url.includes("api.adsbdb.com")) {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener(
                "abort",
                () => reject(new DOMException("aborted", "AbortError")),
                { once: true },
              );
            });
          }
          expect(url).toContain("hexdb.io/api/v1/route/iata/TGW789");
          return Response.json({ flight: "TGW789", route: "SIN-HKG" });
        },
        () => getFlightRoute("TGW789"),
      );

      expect(result?.origin?.iata).toBe("SIN");
      expect(result?.destination?.iata).toBe("HKG");
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });
});

describe("getFlightRoute transient failures", () => {
  const routePayload = {
    response: {
      flightroute: {
        airline: { name: "Singapore Airlines" },
        origin: { iata_code: "SIN", icao_code: "WSSS" },
        destination: { iata_code: "NRT", icao_code: "RJAA" },
      },
    },
  };

  test("retries a transient adsbdb failure instead of caching no-route for six hours", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    let adsbCalls = 0;
    let hexCalls = 0;
    try {
      await withFetch(
        async (input) => {
          const url = String(input);
          if (url.includes("api.adsbdb.com")) {
            adsbCalls += 1;
            if (adsbCalls === 1) return new Response("down", { status: 503 });
            return Response.json(routePayload);
          }
          hexCalls += 1;
          return new Response("not found", { status: 404 });
        },
        async () => {
          expect(
            await getFlightRoute("SIA777", undefined, "enrichment"),
          ).toBeNull();
          expect(adsbCalls).toBe(1);
          expect(hexCalls).toBe(1);

          now += 11_000;
          const route = await getFlightRoute(
            "SIA777",
            undefined,
            "enrichment",
          );
          expect(route?.origin?.iata).toBe("SIN");
          expect(adsbCalls).toBe(2);
        },
      );
    } finally {
      Date.now = realNow;
    }
  });

  test("retries after an adsbdb timeout instead of caching no-route for six hours", async () => {
    const realNow = Date.now;
    const realSetTimeout = globalThis.setTimeout;
    let now = realNow();
    Date.now = () => now;
    let timeoutCalls = 0;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      timeoutCalls += 1;
      if (timeoutCalls === 1) {
        queueMicrotask(fn);
        return 0;
      }
      return realSetTimeout(fn, ms);
    }) as unknown as typeof setTimeout;
    let adsbCalls = 0;
    try {
      await withFetch(
        async (input, init) => {
          const url = String(input);
          if (url.includes("api.adsbdb.com")) {
            adsbCalls += 1;
            if (adsbCalls === 1) {
              return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener(
                  "abort",
                  () => reject(new DOMException("aborted", "AbortError")),
                  { once: true },
                );
              });
            }
            return Response.json(routePayload);
          }
          return new Response("not found", { status: 404 });
        },
        async () => {
          expect(
            await getFlightRoute("SIA999", undefined, "enrichment"),
          ).toBeNull();
          expect(adsbCalls).toBe(1);

          now += 11_000;
          const route = await getFlightRoute(
            "SIA999",
            undefined,
            "enrichment",
          );
          expect(route?.origin?.iata).toBe("SIN");
          expect(adsbCalls).toBe(2);
        },
      );
    } finally {
      Date.now = realNow;
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test("long-caches a null only when both providers definitively miss", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    let adsbCalls = 0;
    let hexCalls = 0;
    try {
      await withFetch(
        async (input) => {
          if (String(input).includes("api.adsbdb.com")) adsbCalls += 1;
          else hexCalls += 1;
          return new Response("not found", { status: 404 });
        },
        async () => {
          expect(await getFlightRoute("SIA888")).toBeNull();
          now += 60 * 60 * 1000;
          expect(await getFlightRoute("SIA888")).toBeNull();
          expect(adsbCalls).toBe(1);
          expect(hexCalls).toBe(1);
        },
      );
    } finally {
      Date.now = realNow;
    }
  });
});

describe("getFlightRoute concurrency", () => {
  test("caps foreground and background route work with one shared limiter", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    let active = 0;
    let peak = 0;
    const callsigns = Array.from({ length: 40 }, (_, i) => `TST${100 + i}`);
    try {
      await withFetch(
        async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setTimeout(resolve, 10));
          active -= 1;
          return new Response("not found", { status: 404 });
        },
        async () => {
          await Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
          expect(peak).toBeLessThanOrEqual(16);

          // Expire every successful null so a stale read starts 40 background
          // refreshes. Background work has its own cap of 8.
          peak = 0;
          now += 6 * 60 * 60 * 1000 + 1;
          await Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
          await new Promise((resolve) => setTimeout(resolve, 500));
          expect(peak).toBeLessThanOrEqual(8);
        },
      );
    } finally {
      Date.now = realNow;
    }
  });
});

describe("getFlightRoute priority", () => {
  const routePayload = {
    response: {
      flightroute: {
        airline: { name: "Singapore Airlines" },
        origin: { iata_code: "SIN", icao_code: "WSSS" },
        destination: { iata_code: "NRT", icao_code: "RJAA" },
      },
    },
  };
  const callsigns = Array.from({ length: 40 }, (_, i) => `TST${100 + i}`);

  const lookupDelay = (ms: number) => async (input: string | URL | Request) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    if (String(input).includes("api.adsbdb.com")) {
      return Response.json(routePayload);
    }
    return new Response("not found", { status: 404 });
  };

  test("a user click does not queue behind background refreshes", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      await withFetch(
        lookupDelay(200),
        async () => {
          await Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
          now += 6 * 60 * 60 * 1000 + 1;
          await Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
          await new Promise((resolve) => setTimeout(resolve, 50));

          const started = Date.now();
          expect(await getFlightRoute("TSTNEW")).not.toBeNull();
          const elapsed = Date.now() - started;

          expect(elapsed).toBeLessThan(600);
          await new Promise((resolve) => setTimeout(resolve, 2500));
        },
      );
    } finally {
      Date.now = realNow;
    }
  });

  test("a user click promotes an already queued background callsign", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    const adsbTimes = new Map<string, number[]>();
    try {
      await withFetch(
        async (input) => {
          const url = String(input);
          if (url.includes("api.adsbdb.com")) {
            const callsign = url.split("/callsign/")[1] ?? "";
            const times = adsbTimes.get(callsign) ?? [];
            times.push(Date.now());
            adsbTimes.set(callsign, times);
            await new Promise((resolve) => setTimeout(resolve, 100));
            return Response.json(routePayload);
          }
          return new Response("not found", { status: 404 });
        },
        async () => {
          await Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
          now += 6 * 60 * 60 * 1000 + 1;
          await Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
          await new Promise((resolve) => setTimeout(resolve, 50));

          const before = adsbTimes.get("TST120")?.length ?? 0;
          const promotedAt = Date.now();
          expect(await getFlightRoute("TST120")).not.toBeNull();
          await new Promise((resolve) => setTimeout(resolve, 150));

          const times = adsbTimes.get("TST120") ?? [];
          expect(times.length).toBe(before + 1);
          expect(times.at(-1)! - promotedAt).toBeLessThan(150);
          await new Promise((resolve) => setTimeout(resolve, 2500));
        },
      );
    } finally {
      Date.now = realNow;
    }
  });

  test("a user click still starts while 15 enrichment lookups are active", async () => {
    const flock = Array.from({ length: 15 }, (_, i) => `BUSY${100 + i}`);
    await withFetch(
      lookupDelay(300),
      async () => {
        const pending = flock.map((callsign) =>
          getFlightRoute(callsign, undefined, "enrichment"),
        );
        await new Promise((resolve) => setTimeout(resolve, 30));

        const started = Date.now();
        expect(await getFlightRoute("USER1")).not.toBeNull();
        const elapsed = Date.now() - started;

        expect(elapsed).toBeLessThan(500);
        await Promise.all(pending);
      },
    );
  });

  test("15 enrichment lookups run in one batch", async () => {
    const flock = Array.from({ length: 15 }, (_, i) => `ONE${100 + i}`);
    let active = 0;
    let peak = 0;
    const started = Date.now();
    await withFetch(
      async (input) => {
        if (!String(input).includes("api.adsbdb.com")) {
          return new Response("not found", { status: 404 });
        }
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 200));
        active -= 1;
        return Response.json(routePayload);
      },
      async () => {
        await Promise.all(
          flock.map((callsign) =>
            getFlightRoute(callsign, undefined, "enrichment"),
          ),
        );
      },
    );

    expect(peak).toBe(15);
    expect(Date.now() - started).toBeLessThan(350);
  });

  test("throws and timeouts release their limiter slots", async () => {
    await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("OK123")) {
          return url.includes("api.adsbdb.com")
            ? Response.json(routePayload)
            : new Response("not found", { status: 404 });
        }
        throw new Error("boom");
      },
      async () => {
        await Promise.all(
          Array.from({ length: 20 }, (_, i) =>
            getFlightRoute(`ERR${i}`, undefined, "enrichment"),
          ),
        );
        const route = await Promise.race([
          getFlightRoute("OK123"),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
        ]);
        expect(route?.origin?.iata).toBe("SIN");
      },
    );
  });
});
