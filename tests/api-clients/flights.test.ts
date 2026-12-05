import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cache } from "@/lib/cache";
import type { FlightState } from "@/types";
import { SchemaParseError } from "@/lib/errors";
import {
  filterToSingaporeInboundOutbound,
  getFlights,
  isPartialFlightSnapshot,
} from "@/lib/api-clients/flights";
import {
  __resetRouteLookupLimiterForTests,
  getFlightRoute,
} from "@/lib/api-clients/flight-route";
import {
  rejection,
  withFetch,
  type FetchStub,
} from "../helpers/upstream";

const API_KEY = "test-key-123";
const originalKey = process.env.AVIATIONSTACK_API_KEY;

beforeEach(() => {
  process.env.AVIATIONSTACK_API_KEY = API_KEY;
  // Limiter state is module-level, unlike the cache withFetch clears.
  __resetRouteLookupLimiterForTests();
});

afterEach(() => {
  if (originalKey === undefined) {
    delete process.env.AVIATIONSTACK_API_KEY;
  } else {
    process.env.AVIATIONSTACK_API_KEY = originalKey;
  }
});

const runGetFlights = (fetchImpl: FetchStub) =>
  withFetch(fetchImpl, getFlights);

const isRouteLookup = (url: string) =>
  url.includes("api.adsbdb.com") || url.includes("hexdb.io");

const airplanesLiveAc = (
  hex: string,
  options: Partial<{
    flight: string | null;
    r: string | null;
    t: string | null;
    desc: string | null;
    ownOp: string | null;
    lat: number;
    lon: number;
    alt_baro: number | "ground" | null;
    alt_geom: number | null;
    gs: number | null;
    track: number | null;
    baro_rate: number | null;
    seen: number | null;
  }> = {},
): Record<string, unknown> => ({
  hex,
  flight: options.flight !== undefined ? options.flight : "SIA321  ",
  r: options.r !== undefined ? options.r : "9V-SMU",
  t: options.t !== undefined ? options.t : "A359",
  desc: options.desc !== undefined ? options.desc : "AIRBUS A350-900",
  ownOp: options.ownOp !== undefined ? options.ownOp : "Singapore Airlines",
  // South of Changi heading north (inbound) by default.
  lat: options.lat ?? 1.2,
  lon: options.lon ?? 103.9915,
  alt_baro: options.alt_baro !== undefined ? options.alt_baro : 10_000,
  alt_geom: options.alt_geom !== undefined ? options.alt_geom : 10_200,
  gs: options.gs !== undefined ? options.gs : 450,
  track: options.track !== undefined ? options.track : 0,
  baro_rate: options.baro_rate !== undefined ? options.baro_rate : -600,
  seen: options.seen !== undefined ? options.seen : 2.5,
});

const aviationStackFlight = (
  icao24: string,
  options: Partial<{
    updated: string;
    direction: number | null;
    speedKmh: number | null;
    latitude: number;
    longitude: number;
    departure: { icao: string | null; iata: string | null; airport: string | null };
    arrival: { icao: string | null; iata: string | null; airport: string | null };
  }> = {},
): Record<string, unknown> => ({
  flight: { icao: "SIA5SQ", iata: "SQ5", number: "5" },
  airline: { iata: "SQ", name: "Singapore Airlines" },
  aircraft: { icao24, registration: "9V-SMP" },
  departure:
    options.departure ?? {
      airport: "Suvarnabhumi",
      iata: "BKK",
      icao: "VTBS",
    },
  arrival:
    options.arrival ?? {
      airport: "Singapore Changi",
      iata: "SIN",
      icao: "WSSS",
    },
  live: {
    updated: options.updated ?? "2026-09-03T00:00:00.000Z",
    latitude: options.latitude ?? 1.2,
    longitude: options.longitude ?? 103.9915,
    altitude: 3000,
    direction: options.direction !== undefined ? options.direction : 0,
    speed_horizontal: options.speedKmh ?? 800,
    speed_vertical: 0,
    is_ground: false,
  },
});

const openSkyRow = (
  icao24: string,
  options: Partial<{
    lastContact: number;
    velocity: number | null;
    track: number | null;
    altitude: number | null;
  }> = {},
): unknown[] => [
  icao24, // 0  icao24
  "SIA321 ", // 1  callsign
  "Singapore", // 2  origin_country
  0, // 3  time_position
  options.lastContact ?? 60, // 4  last_contact
  103.9915, // 5  longitude
  1.2, // 6  latitude (south of Changi)
  options.altitude ?? 3000, // 7  baro_altitude
  false, // 8  on_ground
  options.velocity ?? 250, // 9  velocity
  options.track !== undefined ? options.track : 0, // 10 true_track (north -> inbound)
  0, // 11 vertical_rate
  null, // 12
  null, // 13
  null, // 14
  null, // 15
  null, // 16
  null, // 17
];

const success = async (value: unknown) => Response.json(value);
const fail = async (status: number) => new Response("unavailable", { status });

describe("getFlights ADS-B v2 primary & fallback chain", () => {
  test("serves adsb.lol results without calling airplanes.live, AviationStack, or OpenSky", async () => {
    let fallbackCalls = 0;
    const nowMs = 1_760_000_000_000;
    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol")) {
        expect(url).toContain("/v2/point/1.3644/103.9915/35");
        return success({
          now: nowMs,
          ac: [
            airplanesLiveAc("76ce81", {
              flight: "SIA321  ",
              alt_baro: 10_000,
              gs: 400,
              baro_rate: -1000,
              seen: 4,
            }),
            // Ground aircraft must be filtered out.
            airplanesLiveAc("76ce82", { alt_baro: "ground" }),
          ],
        });
      }
      fallbackCalls += 1;
      return fail(500);
    });

    expect(result).toHaveLength(1);
    expect(result[0].icao24).toBe("76CE81");
    expect(result[0].callsign).toBe("SIA321");
    expect(result[0].originCountry).toBe("Singapore Airlines");
    expect(result[0].altitude).toBeCloseTo(10_000 * 0.3048, 2);
    expect(result[0].velocity).toBeCloseTo(400 * 0.514444, 2);
    expect(result[0].verticalRate).toBeCloseTo(-1000 * 0.00508, 2);
    expect(result[0].lastContact).toBe(Math.floor(nowMs / 1000 - 4));
    expect(fallbackCalls).toBe(0);
  });

  test("falls back to airplanes.live when adsb.lol fails", async () => {
    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol")) {
        return fail(503);
      }
      if (url.includes("api.airplanes.live")) {
        return success({
          now: 1_760_000_000_000,
          ac: [airplanesLiveAc("76ce85")],
        });
      }
      throw new Error("AviationStack/OpenSky must not be called");
    });

    expect(result).toHaveLength(1);
    expect(result[0].icao24).toBe("76CE85");
  });

  test("falls back to type + registration when ADS-B omits ownOp", async () => {
    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol")) {
        return success({
          now: 1_760_000_000_000,
          ac: [
            airplanesLiveAc("~76ce89", {
              flight: null,
              ownOp: null,
              t: "B78X",
              r: "9V-SCA",
              alt_baro: null,
              alt_geom: 5000,
            }),
          ],
        });
      }
      throw new Error("Fallback must not be called");
    });

    expect(result).toHaveLength(1);
    expect(result[0].icao24).toBe("76CE89");
    expect(result[0].callsign).toBe("9V-SCA");
    expect(result[0].originCountry).toBe("B78X · 9V-SCA");
    expect(result[0].altitude).toBeCloseTo(5000 * 0.3048, 2);
  });

  test("falls back to AviationStack when adsb.lol and airplanes.live fail", async () => {
    let openSkyCalls = 0;
    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol") || url.includes("api.airplanes.live")) {
        return fail(403);
      }
      if (url.includes("api.aviationstack.com")) {
        return success({ data: [aviationStackFlight("76C0A1")] });
      }
      openSkyCalls += 1;
      return success({ time: 1, states: null });
    });

    expect(result).toHaveLength(1);
    expect(result[0].icao24).toBe("76C0A1");
    expect(result[0].velocity).toBeCloseTo(800 / 3.6, 1);
    expect(openSkyCalls).toBe(0);
  });

  test("falls back to OpenSky when ADS-B and AviationStack return no flights", async () => {
    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol") || url.includes("api.airplanes.live")) {
        return success({ now: 1_760_000_000_000, ac: [] });
      }
      if (url.includes("api.aviationstack.com")) {
        return success({ data: [] });
      }
      return success({ time: 1, states: [openSkyRow("76C0A1")] });
    });

    expect(result).toHaveLength(1);
    expect(result[0].icao24).toBe("76C0A1");
    expect(result[0].callsign).toBe("SIA321");
    expect(result[0].velocity).toBe(250);
    expect(result[0].onGround).toBe(false);
  });

  test("falls back to OpenSky when ADS-B and AviationStack all fail", async () => {
    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (
        url.includes("api.adsb.lol") ||
        url.includes("api.airplanes.live") ||
        url.includes("api.aviationstack.com")
      ) {
        return fail(503);
      }
      return success({ time: 1, states: [openSkyRow("76C0A1")] });
    });

    expect(result).toHaveLength(1);
    expect(result[0].icao24).toBe("76C0A1");
  });

  test("treats an empty result from all providers as a valid empty feed", async () => {
    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol") || url.includes("api.airplanes.live")) {
        return success({ now: 1_760_000_000_000, ac: [] });
      }
      if (url.includes("api.aviationstack.com")) {
        return success({ data: [] });
      }
      return new Response("not found", { status: 404 });
    });

    expect(result).toEqual([]);
  });

  test("serves the last-good snapshot when all providers are empty and never overwrites it", async () => {
    let serveEmpty = false;

    const fetchImpl: FetchStub = async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol")) {
        return success({
          now: 1_760_000_000_000,
          ac: serveEmpty ? [] : [airplanesLiveAc("76c0a1")],
        });
      }
      if (url.includes("api.airplanes.live")) {
        return success({ now: 1_760_000_000_000, ac: [] });
      }
      if (url.includes("api.aviationstack.com")) {
        return success({ data: [] });
      }
      return success({ time: 1, states: null });
    };

    const { first, second, third } = await withFetch(fetchImpl, async () => {
      const first = await getFlights();
      cache.clear("flights-sg");
      serveEmpty = true;
      const second = await getFlights();
      cache.clear("flights-sg");
      const third = await getFlights();
      return { first, second, third };
    });

    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  test("propagates a schema failure from adsb.lol", async () => {
    const error = await rejection(
      runGetFlights(async () => new Response("not json at all", { status: 200 })),
    );

    expect(error).toBeInstanceOf(SchemaParseError);
  });

  test("sorts by velocity and caps at 120 flights", async () => {
    const aircraft = Array.from({ length: 150 }, (_, i) =>
      airplanesLiveAc(`76c0${(i + 1).toString(16).padStart(2, "0")}`, {
        flight: `SIA${100 + i}`,
        gs: i + 1,
      }),
    );
    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol")) {
        return success({ now: 1_760_000_000_000, ac: aircraft });
      }
      throw new Error("Fallbacks must not be called");
    });

    expect(result).toHaveLength(120);
    expect(result[0].velocity).toBeCloseTo(150 * 0.514444, 1);
    expect(result[result.length - 1].velocity).toBeCloseTo(31 * 0.514444, 1);
  });

  test("dedupes ADS-B aircraft by icao24 keeping the freshest seen", async () => {
    const nowMs = 1_760_000_000_000;
    const stale = airplanesLiveAc("76c0a1", { seen: 30, gs: 200 });
    const fresh = airplanesLiveAc("76c0a1", { seen: 1, gs: 350 });
    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol")) {
        return success({ now: nowMs, ac: [stale, fresh] });
      }
      throw new Error("Fallbacks must not be called");
    });

    expect(result).toHaveLength(1);
    expect(result[0].lastContact).toBe(Math.floor(nowMs / 1000 - 1));
    expect(result[0].velocity).toBeCloseTo(350 * 0.514444, 1);
  });

  test("keeps only inbound and outbound flights and drops transit/high-altitude overflights", async () => {
    // South of Changi: heading north (~0°) is inbound, south (~180°) is outbound,
    // east (~90°) is transit, and high-altitude unlisted (>24,000 ft) is overflight.
    const headingNorth = airplanesLiveAc("76c0a1", { flight: "UNL1", lat: 1.2, lon: 103.9915, track: 10, alt_baro: 8000 });
    const headingAway = airplanesLiveAc("76c0a2", { flight: "UNL2", lat: 1.2, lon: 103.9915, track: 190, alt_baro: 12000 });
    const crossing = airplanesLiveAc("76c0a3", { flight: "UNL3", lat: 1.2, lon: 103.9915, track: 90, alt_baro: 8000 });
    const highOverflight = airplanesLiveAc("76c0a4", { flight: "UNL4", lat: 1.2, lon: 103.9915, track: 10, alt_baro: 36000 });

    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (isRouteLookup(url)) return fail(404);
      if (url.includes("api.adsb.lol")) {
        return success({
          now: 1_760_000_000_000,
          ac: [headingNorth, headingAway, crossing, highOverflight],
        });
      }
      throw new Error("Fallbacks must not be called");
    });

    const byIcao = new Map(result.map((f) => [f.icao24, f.direction]));
    expect(byIcao.get("76C0A1")).toBe("inbound");
    expect(byIcao.get("76C0A2")).toBe("outbound");
    expect(byIcao.has("76C0A3")).toBe(false);
    expect(byIcao.has("76C0A4")).toBe(false);
  });

  test("uses route lookups to confirm SIN arrivals/departures and reject non-SG overflights", async () => {
    const inboundConfirmed = airplanesLiveAc("76c101", { flight: "SIA321", track: 90, alt_baro: 28000 });
    const outboundConfirmed = airplanesLiveAc("76c102", { flight: "SIA638", track: 90, alt_baro: 26000 });
    const overflightConfirmed = airplanesLiveAc("76c103", { flight: "MAS870", track: 0, alt_baro: 10000 });

    const result = await runGetFlights(async (input) => {
      const url = String(input);
      if (url.includes("api.adsb.lol")) {
        return success({
          now: 1_760_000_000_000,
          ac: [inboundConfirmed, outboundConfirmed, overflightConfirmed],
        });
      }
      if (url.includes("api.adsbdb.com/v0/callsign/SIA321")) {
        return success({
          response: {
            flightroute: {
              airline: { name: "Singapore Airlines" },
              origin: { iata_code: "LHR", icao_code: "EGLL" },
              destination: { iata_code: "SIN", icao_code: "WSSS" },
            },
          },
        });
      }
      if (url.includes("api.adsbdb.com/v0/callsign/SIA638")) {
        return success({
          response: {
            flightroute: {
              airline: { name: "Singapore Airlines" },
              origin: { iata_code: "SIN", icao_code: "WSSS" },
              destination: { iata_code: "NRT", icao_code: "RJAA" },
            },
          },
        });
      }
      if (url.includes("api.adsbdb.com/v0/callsign/MAS870")) {
        return success({
          response: {
            flightroute: {
              airline: { name: "Malaysia Airlines" },
              origin: { iata_code: "SUB", icao_code: "WARR" },
              destination: { iata_code: "KUL", icao_code: "WMKK" },
            },
          },
        });
      }
      return fail(404);
    });

    expect(result).toHaveLength(2);
    const byIcao = new Map(result.map((f) => [f.icao24, f]));
    expect(byIcao.get("76C101")?.direction).toBe("inbound");
    expect(byIcao.get("76C101")?.departureAirport).toBe("LHR");
    expect(byIcao.get("76C101")?.arrivalAirport).toBe("SIN");
    expect(byIcao.get("76C102")?.direction).toBe("outbound");
    expect(byIcao.get("76C102")?.departureAirport).toBe("SIN");
    expect(byIcao.get("76C102")?.arrivalAirport).toBe("NRT");
    expect(byIcao.has("76C103")).toBe(false);
  });
});

describe("getFlights shared cache", () => {
  test("one caller aborting does not drop route enrichment for other callers", async () => {
    let releaseRoute: () => void = () => {};
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    let markRouteStarted: () => void = () => {};
    const routeStarted = new Promise<void>((resolve) => {
      markRouteStarted = resolve;
    });

    const result = await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("api.adsb.lol")) {
          return success({
            now: 1_760_000_000_000,
            ac: [
              airplanesLiveAc("76c201", {
                flight: "SIA999",
                // Cross-track: only a route lookup can confirm outbound.
                track: 90,
                alt_baro: 10_000,
              }),
            ],
          });
        }
        if (url.includes("api.adsbdb.com/v0/callsign/SIA999")) {
          markRouteStarted();
          await routeGate;
          return success({
            response: {
              flightroute: {
                airline: { name: "Singapore Airlines" },
                origin: { iata_code: "SIN", icao_code: "WSSS" },
                destination: { iata_code: "NRT", icao_code: "RJAA" },
              },
            },
          });
        }
        return fail(404);
      },
      async () => {
        const controller = new AbortController();
        const aborted = getFlights(controller.signal);
        await routeStarted;
        controller.abort();
        await expect(aborted).rejects.toMatchObject({ name: "AbortError" });

        releaseRoute();
        return getFlights();
      },
    );

    expect(result).toHaveLength(1);
    expect(result[0].icao24).toBe("76C201");
    expect(result[0].direction).toBe("outbound");
  });
});

describe("getFlights route enrichment", () => {
  test("bounds concurrent route lookups without dropping flights", async () => {
    const flock = Array.from({ length: 40 }, (_, i) =>
      airplanesLiveAc(`76d${i.toString(16).padStart(3, "0")}`, {
        flight: `SIA${100 + i}`,
        track: 0,
        alt_baro: 8_000,
      }),
    );
    // Route fetches are released by the test, so the in-flight count at
    // the assertion point is exactly what the limiter chose to start.
    const pendingRoutes: Array<() => void> = [];
    let peak = 0;

    const flush = (): Promise<void> =>
      new Promise<void>((resolve) => setImmediate(resolve));
    const releaseRoutes = (): void => {
      for (const release of pendingRoutes.splice(0)) release();
    };

    const resultPromise = runGetFlights(async (input) => {
      const url = String(input);
      if (url.includes("api.adsb.lol")) {
        return success({ now: 1_760_000_000_000, ac: flock });
      }
      if (isRouteLookup(url)) {
        peak = Math.max(peak, pendingRoutes.length + 1);
        return new Promise<Response>((resolve) => {
          pendingRoutes.push(() =>
            resolve(new Response("not found", { status: 404 })),
          );
        });
      }
      throw new Error("Fallbacks must not be called");
    });

    await flush();
    // Enrichment workers alone would start 16 lookups; the limiter's
    // non-user cap holds the 16th in its queue at exactly 15 in flight.
    expect(pendingRoutes).toHaveLength(15);
    expect(peak).toBe(15);

    for (let i = 0; i < 100 && pendingRoutes.length > 0; i += 1) {
      releaseRoutes();
      await flush();
    }

    const result = await resultPromise;
    expect(result).toHaveLength(40);
    expect(peak).toBe(15);
  });
});

describe("flight enrichment budget", () => {
  const slowFlightStates = (count: number): FlightState[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `76e${i.toString(16).padStart(3, "0")}`,
      icao24: `76E${i.toString(16).padStart(3, "0")}`,
      callsign: `SIA${100 + i}`,
      originCountry: "Test",
      latitude: 1.2,
      longitude: 103.9915,
      altitude: 2_400,
      velocity: 200,
      track: 0,
      verticalRate: 0,
      onGround: false,
      direction: "inbound",
      lastContact: 1_760_000_000,
    }));

  const slowFlock = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      airplanesLiveAc(`76e${i.toString(16).padStart(3, "0")}`, {
        flight: `SIA${100 + i}`,
        track: 0,
        alt_baro: 8_000,
      }),
    );

  test("returns a classified snapshot when a large slow flock exhausts the budget", async () => {
    const flock = slowFlightStates(150);
    let active = 0;
    let peak = 0;
    let routeCalls = 0;
    let firstCallsignCalls = 0;

    await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("/callsign/SIA100")) firstCallsignCalls += 1;
        routeCalls += 1;
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 200));
        active -= 1;
        return fail(404);
      },
      async () => {
        const started = Date.now();
        const result = await filterToSingaporeInboundOutbound(
          flock,
          Date.now() + 40,
        );
        const elapsed = Date.now() - started;

        expect(result).toHaveLength(150);
        expect(result.every((flight) => flight.direction === "inbound")).toBe(true);
        expect(elapsed).toBeLessThan(250);
        expect(peak).toBeLessThanOrEqual(15);

        // Lookups already in flight were not aborted: they fill the route
        // cache for the next poll.
        await new Promise((resolve) => setTimeout(resolve, 700));
        const before = firstCallsignCalls;
        expect(await getFlightRoute("SIA100")).toBeNull();
        expect(firstCallsignCalls).toBe(before);
        expect(routeCalls).toBeGreaterThan(0);
      },
    );
  });

  test("measures the budget from the start of the upstream flight fetch", async () => {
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
    let routeCalls = 0;
    let adsbCalls = 0;
    try {
      await withFetch(
        async (input) => {
          const url = String(input);
          if (url.includes("api.adsb.lol")) {
            adsbCalls += 1;
            markFetchStarted();
            await flightsGate;
            return success({ now: 1_760_000_000_000, ac: slowFlock(40) });
          }
          if (isRouteLookup(url)) {
            routeCalls += 1;
            return fail(404);
          }
          throw new Error("Fallbacks must not be called");
        },
        async () => {
          const pending = getFlights();
          await fetchStarted;
          now += 20_000;
          releaseFlights();
          const result = await pending;

          expect(result).toHaveLength(40);
          expect(routeCalls).toBe(0);
          expect(isPartialFlightSnapshot(result)).toBe(true);
          expect(cache.peek("flights-sg-fallback", 10 * 60 * 1000)).toBeNull();

          // Past the 15 s TTL + 5 s stale window, a later poll retries.
          now += 21_000;
          await getFlights();
          expect(adsbCalls).toBe(2);
        },
      );
    } finally {
      Date.now = realNow;
    }
  });

  test("marks an empty budget-truncated snapshot as partial", async () => {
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
      await withFetch(
        async (input) => {
          if (String(input).includes("api.adsb.lol")) {
            markFetchStarted();
            await flightsGate;
            return success({
              now: 1_760_000_000_000,
              ac: [
                airplanesLiveAc("76f100", {
                  flight: "TRN100",
                  track: 90,
                  alt_baro: 8_000,
                }),
              ],
            });
          }
          throw new Error("fallbacks must not be called");
        },
        async () => {
          const pending = getFlights();
          await fetchStarted;
          now += 20_000;
          releaseFlights();
          const result = await pending;

          expect(result).toEqual([]);
          expect(isPartialFlightSnapshot(result)).toBe(true);
          expect(cache.peek("flights-sg-fallback", 10 * 60 * 1000)).toBeNull();
        },
      );
    } finally {
      Date.now = realNow;
    }
  });

  test("a 15 s poll is served from a partial cache while refresh runs", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    let phase = 1;
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let markFirstStarted: () => void = () => {};
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let releaseSlow: () => void = () => {};
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let markSlowStarted: () => void = () => {};
    const slowStarted = new Promise<void>((resolve) => {
      markSlowStarted = resolve;
    });

    const transit = () =>
      success({
        now: 1_760_000_000_000,
        ac: [
          airplanesLiveAc("76f200", {
            flight: "TRN200",
            track: 90,
            alt_baro: 8_000,
          }),
        ],
      });

    try {
      await withFetch(
        async (input) => {
          const url = String(input);
          if (url.includes("api.adsb.lol")) {
            if (phase === 1) {
              markFirstStarted();
              await firstGate;
              return transit();
            }
            markSlowStarted();
            await slowGate;
            return transit();
          }
          if (isRouteLookup(url)) return fail(404);
          throw new Error("fallbacks must not be called");
        },
        async () => {
          const firstPending = getFlights();
          await firstStarted;
          now += 20_000;
          releaseFirst();
          const first = await firstPending;
          expect(isPartialFlightSnapshot(first)).toBe(true);

          // The client polls 15 s later. The partial entry must be served
          // immediately while its slow refresh runs in the background.
          now += 15_000;
          phase = 2;
          const started = Date.now();
          const second = await Promise.race([
            getFlights(),
            new Promise<never>((_, reject) => {
              setTimeout(() => reject(new Error("waited on slow refresh")), 200);
            }),
          ]);
          expect(Date.now() - started).toBeLessThan(100);
          expect(isPartialFlightSnapshot(second)).toBe(true);

          await slowStarted;
          releaseSlow();
          await new Promise((resolve) => setTimeout(resolve, 50));
        },
      );
    } finally {
      Date.now = realNow;
    }
  });

  test("an aborted caller does not stop shared enrichment for 40 flights", async () => {
    let markRouteStarted: () => void = () => {};
    const routeStarted = new Promise<void>((resolve) => {
      markRouteStarted = resolve;
    });

    await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("api.adsb.lol")) {
          return success({ now: 1_760_000_000_000, ac: slowFlock(40) });
        }
        if (isRouteLookup(url)) {
          markRouteStarted();
          await new Promise((resolve) => setTimeout(resolve, 100));
          return fail(404);
        }
        throw new Error("Fallbacks must not be called");
      },
      async () => {
        const controller = new AbortController();
        const aborted = getFlights(controller.signal);
        await routeStarted;
        controller.abort();
        await expect(aborted).rejects.toMatchObject({ name: "AbortError" });

        const result = await getFlights();
        expect(result).toHaveLength(40);
        expect(result.every((flight) => flight.direction === "inbound")).toBe(true);
      },
    );
  });
});

describe("getFlights producer budget", () => {
  const delay = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  test("bounds total provider-chain time and marks result partial when providers are slow", async () => {
    const providerCalls: string[] = [];
    let firstAborted = false;

    const { result, elapsed, second, callsAfterSecond } = await withFetch(
      async (input, init) => {
        const url = String(input);
        if (isRouteLookup(url)) return fail(404);
        if (url.includes("api.adsb.lol")) {
          providerCalls.push("adsb.lol");
          init?.signal?.addEventListener(
            "abort",
            () => {
              firstAborted = true;
            },
            { once: true },
          );
          await delay(120);
          return success({ now: 1_760_000_000_000, ac: [] });
        }
        if (url.includes("api.airplanes.live")) {
          providerCalls.push("airplanes.live");
          await delay(120);
          return success({ now: 1_760_000_000_000, ac: [] });
        }
        if (url.includes("api.aviationstack.com")) {
          providerCalls.push("aviationstack");
          await delay(120);
          return success({ data: [] });
        }
        providerCalls.push("opensky");
        await delay(120);
        return success({ time: 1, states: null });
      },
      async () => {
        const started = Date.now();
        const result = await getFlights(undefined, { budgetMs: 60 });
        const elapsed = Date.now() - started;
        // The partial result is cached as partial (not complete), so an
        // immediate retry replays it without hitting providers again.
        const second = await getFlights(undefined, { budgetMs: 60 });
        return { result, elapsed, second, callsAfterSecond: providerCalls.length };
      },
    );

    expect(result).toEqual([]);
    expect(isPartialFlightSnapshot(result)).toBe(true);
    expect(isPartialFlightSnapshot(second)).toBe(true);
    expect(providerCalls).toEqual(["adsb.lol"]);
    expect(callsAfterSecond).toBe(1);
    expect(firstAborted).toBe(true);
    expect(elapsed).toBeLessThan(250);
    expect(cache.peek("flights-sg-fallback", 10 * 60 * 1000)).toBeNull();
  });

  test("aborts the AviationStack fan-out at the budget and does not reach OpenSky", async () => {
    let aviationStackCalls = 0;
    let aviationStackAborted = 0;
    let openSkyCalls = 0;

    const { result, elapsed } = await withFetch(
      async (input, init) => {
        const url = String(input);
        if (isRouteLookup(url)) return fail(404);
        if (url.includes("api.adsb.lol") || url.includes("api.airplanes.live")) {
          return success({ now: 1_760_000_000_000, ac: [] });
        }
        if (url.includes("api.aviationstack.com")) {
          aviationStackCalls += 1;
          init?.signal?.addEventListener(
            "abort",
            () => {
              aviationStackAborted += 1;
            },
            { once: true },
          );
          await delay(120);
          return success({ data: [] });
        }
        openSkyCalls += 1;
        return success({ time: 1, states: [openSkyRow("76c0a1")] });
      },
      async () => {
        const started = Date.now();
        const result = await getFlights(undefined, { budgetMs: 80 });
        return { result, elapsed: Date.now() - started };
      },
    );

    expect(result).toEqual([]);
    expect(isPartialFlightSnapshot(result)).toBe(true);
    expect(aviationStackCalls).toBe(4);
    expect(aviationStackAborted).toBeGreaterThan(0);
    expect(openSkyCalls).toBe(0);
    expect(elapsed).toBeLessThan(250);
  });

  test("aborts a slow OpenSky request at the budget and marks the result partial", async () => {
    let openSkyAborted = false;

    const { result, elapsed } = await withFetch(
      async (input, init) => {
        const url = String(input);
        if (isRouteLookup(url)) return fail(404);
        if (url.includes("api.adsb.lol") || url.includes("api.airplanes.live")) {
          return success({ now: 1_760_000_000_000, ac: [] });
        }
        if (url.includes("api.aviationstack.com")) {
          return success({ data: [] });
        }
        init?.signal?.addEventListener(
          "abort",
          () => {
            openSkyAborted = true;
          },
          { once: true },
        );
        await delay(120);
        return success({ time: 1, states: [openSkyRow("76c0a1")] });
      },
      async () => {
        const started = Date.now();
        const result = await getFlights(undefined, { budgetMs: 80 });
        return { result, elapsed: Date.now() - started };
      },
    );

    expect(result).toEqual([]);
    expect(isPartialFlightSnapshot(result)).toBe(true);
    expect(openSkyAborted).toBe(true);
    expect(elapsed).toBeLessThan(250);
  });

  test("returns a later provider's data when earlier providers are slow but finish within budget", async () => {
    let aviationStackCalls = 0;
    let openSkyCalls = 0;

    const result = await withFetch(
      async (input) => {
        const url = String(input);
        if (isRouteLookup(url)) return fail(404);
        if (url.includes("api.adsb.lol")) {
          await delay(120);
          return success({ now: 1_760_000_000_000, ac: [] });
        }
        if (url.includes("api.airplanes.live")) {
          await delay(10);
          return success({
            now: 1_760_000_000_000,
            ac: [airplanesLiveAc("76a101")],
          });
        }
        if (url.includes("api.aviationstack.com")) aviationStackCalls += 1;
        else openSkyCalls += 1;
        return fail(500);
      },
      () => getFlights(undefined, { budgetMs: 300 }),
    );

    expect(result).toHaveLength(1);
    expect(result[0].icao24).toBe("76A101");
    expect(isPartialFlightSnapshot(result)).toBe(false);
    expect(aviationStackCalls).toBe(0);
    expect(openSkyCalls).toBe(0);
  });

  test("leaves fast provider results unchanged within budget", async () => {
    let fallbackCalls = 0;

    const { result, fallback } = await withFetch(
      async (input) => {
        const url = String(input);
        if (isRouteLookup(url)) return fail(404);
        if (url.includes("api.adsb.lol")) {
          return success({
            now: 1_760_000_000_000,
            ac: [airplanesLiveAc("76a201")],
          });
        }
        fallbackCalls += 1;
        return fail(500);
      },
      async () => {
        const result = await getFlights(undefined, { budgetMs: 300 });
        return {
          result,
          fallback: cache.peek<FlightState[]>(
            "flights-sg-fallback",
            10 * 60 * 1000,
          ),
        };
      },
    );

    expect(result).toHaveLength(1);
    expect(result[0].icao24).toBe("76A201");
    expect(isPartialFlightSnapshot(result)).toBe(false);
    expect(fallback).toEqual(result);
    expect(fallbackCalls).toBe(0);
  });
});
