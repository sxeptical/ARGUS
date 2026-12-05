import { beforeEach, describe, expect, test } from "bun:test";
import {
  __resetRouteLookupLimiterForTests,
  getFlightRoute,
  getRouteLookupStats,
} from "@/lib/api-clients/flight-route";
import { withFetch } from "../helpers/upstream";

// Limiter state is module-level, unlike the cache that withFetch clears.
beforeEach(() => {
  __resetRouteLookupLimiterForTests();
});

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

const routePayload = {
  response: {
    flightroute: {
      airline: { name: "Singapore Airlines" },
      origin: { iata_code: "SIN", icao_code: "WSSS" },
      destination: { iata_code: "NRT", icao_code: "RJAA" },
    },
  },
};

/**
 * Let every promise that can progress without a released fetch do so.
 * A macrotask turn drains the microtask queue, so after this the gated
 * fetch stub holds exactly the calls the limiter chose to start.
 */
const flushLimiter = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

interface GatedCall {
  readonly url: string;
  readonly callsign: string;
  readonly release: (response: Response) => void;
}

/**
 * Fetch stub whose responses are released by the test, so concurrency is
 * observed at controlled points instead of through wall-clock delays.
 * While `gated` is off it answers immediately (for seeding the cache).
 */
const createGatedFetch = (respond: (url: string) => Response) => {
  const pending: GatedCall[] = [];
  const started: string[] = [];
  let active = 0;
  let peak = 0;
  let gated = true;

  return {
    pending,
    started,
    get peak(): number {
      return peak;
    },
    setGated(value: boolean): void {
      gated = value;
    },
    resetTracking(): void {
      started.length = 0;
      peak = 0;
    },
    fetchImpl: (input: string | URL | Request): Promise<Response> => {
      const url = String(input);
      const callsign =
        url.match(/\/(?:callsign|route\/iata)\/([^/?]+)/)?.[1] ?? "";
      if (!gated) return Promise.resolve(respond(url));
      active += 1;
      peak = Math.max(peak, active);
      started.push(callsign);
      return new Promise<Response>((resolve) => {
        pending.push({
          url,
          callsign,
          release: (response: Response) => {
            active -= 1;
            resolve(response);
          },
        });
      });
    },
    releaseAll(): void {
      for (const call of pending.splice(0)) {
        call.release(respond(call.url));
      }
    },
    releaseOne(callsign: string): void {
      const index = pending.findIndex((call) => call.callsign === callsign);
      if (index < 0) return;
      const [call] = pending.splice(index, 1);
      call.release(respond(call.url));
    },
  };
};

/** Release gated fetches batch by batch until none are left to start. */
const drainGate = async (
  gate: ReturnType<typeof createGatedFetch>,
): Promise<void> => {
  for (let i = 0; i < 100 && gate.pending.length > 0; i += 1) {
    gate.releaseAll();
    await flushLimiter();
  }
};

const adsbRouteOr404 = (url: string): Response =>
  url.includes("adsbdb.com")
    ? Response.json(routePayload)
    : new Response("not found", { status: 404 });

const ZERO_STATS = {
  active: 0,
  user: 0,
  enrichment: 0,
  background: 0,
  queued: 0,
} as const;

describe("getFlightRoute concurrency", () => {
  test("caps foreground and background route work with one shared limiter", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    const gate = createGatedFetch(adsbRouteOr404);
    const callsigns = Array.from({ length: 40 }, (_, i) => `TST${100 + i}`);
    try {
      await withFetch(gate.fetchImpl, async () => {
        const all = Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
        await flushLimiter();

        // Nothing has been released, so the limiter must be holding the
        // remaining lookups in its queue at exactly total capacity.
        expect(gate.pending).toHaveLength(16);
        expect(gate.peak).toBe(16);
        expect(getRouteLookupStats()).toMatchObject({ active: 16, queued: 24 });

        await drainGate(gate);
        await all;
        expect(gate.peak).toBe(16);
        expect(getRouteLookupStats()).toEqual(ZERO_STATS);

        // Expire every cached route so a stale read starts 40 background
        // refreshes. Background work has its own cap of 8.
        gate.resetTracking();
        now += 6 * 60 * 60 * 1000 + 1;
        await Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
        await flushLimiter();

        expect(gate.pending).toHaveLength(8);
        expect(getRouteLookupStats()).toMatchObject({
          active: 8,
          background: 8,
          queued: 32,
        });

        await drainGate(gate);
        await flushLimiter();
        expect(gate.peak).toBe(8);
        expect(getRouteLookupStats()).toEqual(ZERO_STATS);
      });
    } finally {
      Date.now = realNow;
    }
  });
});

describe("getFlightRoute priority", () => {
  const callsigns = Array.from({ length: 40 }, (_, i) => `TST${100 + i}`);

  const seedAndExpire = async (
    gate: ReturnType<typeof createGatedFetch>,
    names: string[],
    expire: (advanceMs: number) => void,
  ): Promise<void> => {
    gate.setGated(false);
    await Promise.all(names.map((callsign) => getFlightRoute(callsign)));
    expire(6 * 60 * 60 * 1000 + 1);
    gate.setGated(true);
    gate.resetTracking();
  };

  test("a user click does not queue behind background refreshes", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    const gate = createGatedFetch(adsbRouteOr404);
    try {
      await withFetch(gate.fetchImpl, async () => {
        await seedAndExpire(gate, callsigns, (ms) => {
          now += ms;
        });

        // Stale reads return at once and start background refreshes:
        // 8 gated fetches, the other 32 queued behind the background cap.
        await Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
        await flushLimiter();
        expect(gate.pending).toHaveLength(8);
        expect(getRouteLookupStats()).toMatchObject({
          background: 8,
          queued: 32,
        });

        // Total capacity is still free, so the reserved user slot starts
        // this fetch before any background gate is released.
        const userPromise = getFlightRoute("TSTNEW");
        await flushLimiter();
        expect(gate.started).toContain("TSTNEW");
        expect(gate.pending).toHaveLength(9);

        await drainGate(gate);
        expect(await userPromise).not.toBeNull();
        await flushLimiter();
        expect(getRouteLookupStats()).toEqual(ZERO_STATS);
      });
    } finally {
      Date.now = realNow;
    }
  });

  test("a user click promotes an already queued background callsign", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    const gate = createGatedFetch(adsbRouteOr404);
    try {
      await withFetch(gate.fetchImpl, async () => {
        await seedAndExpire(gate, callsigns, (ms) => {
          now += ms;
        });

        await Promise.all(callsigns.map((callsign) => getFlightRoute(callsign)));
        await flushLimiter();
        expect(gate.pending).toHaveLength(8);
        expect(gate.started).not.toContain("TST120");

        // Promotion reprioritises the queued background entry in place;
        // with user-capacity free it is the next fetch to start, ahead of
        // the still-queued background callsigns around it.
        const userPromise = getFlightRoute("TST120");
        await flushLimiter();
        expect(gate.started.at(-1)).toBe("TST120");
        expect(gate.pending).toHaveLength(9);
        expect(gate.started).not.toContain("TST108");

        await drainGate(gate);
        expect(await userPromise).not.toBeNull();
        await flushLimiter();
        expect(getRouteLookupStats()).toEqual(ZERO_STATS);
      });
    } finally {
      Date.now = realNow;
    }
  });

  test("a user click still starts while 15 enrichment lookups are active", async () => {
    const flock = Array.from({ length: 15 }, (_, i) => `BUSY${100 + i}`);
    const gate = createGatedFetch(adsbRouteOr404);
    await withFetch(gate.fetchImpl, async () => {
      // A 16th enrichment lookup proves the non-user cap: it must queue
      // while the first 15 hold every non-user slot.
      const pending = [...flock, "BUSY115"].map((callsign) =>
        getFlightRoute(callsign, undefined, "enrichment"),
      );
      await flushLimiter();
      expect(gate.pending).toHaveLength(15);
      expect(getRouteLookupStats()).toMatchObject({
        active: 15,
        enrichment: 15,
        queued: 1,
      });

      // The permanently reserved 16th slot starts the user fetch ahead of
      // the queued enrichment lookup, before anything is released.
      const userPromise = getFlightRoute("USER1");
      await flushLimiter();
      expect(gate.started.at(-1)).toBe("USER1");
      expect(gate.pending).toHaveLength(16);
      expect(getRouteLookupStats()).toMatchObject({ active: 16, queued: 1 });

      await drainGate(gate);
      expect(await userPromise).not.toBeNull();
      await Promise.all(pending);
      expect(getRouteLookupStats()).toEqual(ZERO_STATS);
    });
  });

  test("15 enrichment lookups run in one batch", async () => {
    const flock = Array.from({ length: 15 }, (_, i) => `ONE${100 + i}`);
    const gate = createGatedFetch(adsbRouteOr404);
    await withFetch(gate.fetchImpl, async () => {
      // One extra lookup must queue, proving the batch is the cap itself:
      // all 15 are in flight together before the test releases anything.
      const pending = [...flock, "ONE115"].map((callsign) =>
        getFlightRoute(callsign, undefined, "enrichment"),
      );
      await flushLimiter();

      expect(gate.pending).toHaveLength(15);
      expect(gate.peak).toBe(15);
      expect(gate.started).toHaveLength(15);
      expect(getRouteLookupStats()).toMatchObject({ active: 15, queued: 1 });

      await drainGate(gate);
      const results = await Promise.all(pending);
      expect(results.every((route) => route !== null)).toBe(true);
      expect(gate.peak).toBe(15);
      expect(getRouteLookupStats()).toEqual(ZERO_STATS);
    });
  });

  test("promotion releases the activated priority and keeps background capped", async () => {
    const initial = Array.from({ length: 20 }, (_, i) => `BGP${i}`);
    const extra = Array.from({ length: 8 }, (_, i) => `BGE${i}`);
    const gate = createGatedFetch(adsbRouteOr404);
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      await withFetch(gate.fetchImpl, async () => {
        await seedAndExpire(gate, [...initial, ...extra], (ms) => {
          now += ms;
        });

        // Background refresh: first 8 gated, remaining 12 queued.
        await Promise.all(initial.map((callsign) => getFlightRoute(callsign)));
        await flushLimiter();
        expect(gate.pending).toHaveLength(8);
        expect(getRouteLookupStats()).toMatchObject({
          background: 8,
          queued: 12,
        });

        // BGP10 is queued behind the first eight background lookups.
        // Promoting it starts it in the reserved user capacity.
        const promotedPromise = getFlightRoute("BGP10");
        await flushLimiter();
        expect(gate.started.at(-1)).toBe("BGP10");
        expect(gate.pending).toHaveLength(9);
        expect(
          gate.pending.filter((call) => call.callsign !== "BGP10"),
        ).toHaveLength(8);

        gate.releaseOne("BGP10");
        await flushLimiter();
        expect(await promotedPromise).not.toBeNull();
        // The slot is released as the activated user priority, so the
        // background counter is untouched and still at its cap.
        expect(getRouteLookupStats()).toMatchObject({
          user: 0,
          background: 8,
          queued: 11,
        });

        // More stale background work queues behind it; releasing fetches
        // one batch at a time must never let a ninth background fetch run.
        await Promise.all(extra.map((callsign) => getFlightRoute(callsign)));
        await flushLimiter();
        expect(gate.pending).toHaveLength(8);
        expect(getRouteLookupStats().background).toBeLessThanOrEqual(8);

        for (let i = 0; i < 100 && gate.pending.length > 0; i += 1) {
          gate.releaseAll();
          await flushLimiter();
          expect(gate.pending.length).toBeLessThanOrEqual(8);
          expect(getRouteLookupStats().background).toBeLessThanOrEqual(8);
        }
        await flushLimiter();
        expect(gate.pending).toHaveLength(0);
        expect(getRouteLookupStats()).toEqual(ZERO_STATS);
      });
    } finally {
      Date.now = realNow;
    }
  });

  test("throws and timeouts release their limiter slots", async () => {
    const errorCalls: string[] = [];
    let settledErrors = 0;
    const okPending: Array<(response: Response) => void> = [];

    await withFetch(
      async (input) => {
        const url = String(input);
        if (url.includes("OK123")) {
          return new Promise<Response>((resolve) => {
            okPending.push(resolve);
          });
        }
        errorCalls.push(url);
        throw new Error("boom");
      },
      async () => {
        const pending = Array.from({ length: 20 }, (_, i) =>
          getFlightRoute(`ERR${i}`, undefined, "enrichment").then((route) => {
            settledErrors += 1;
            return route;
          }),
        );
        await flushLimiter();
        await flushLimiter();

        // Every thrown lookup (both providers) settled and freed its slot.
        expect(settledErrors).toBe(20);
        expect(errorCalls).toHaveLength(40);
        expect(getRouteLookupStats()).toEqual(ZERO_STATS);
        await Promise.all(pending);

        // So a fresh lookup starts at once instead of queueing behind
        // leaked slots.
        const okPromise = getFlightRoute("OK123");
        await flushLimiter();
        expect(okPending).toHaveLength(1);
        okPending.splice(0)[0](Response.json(routePayload));
        const route = await okPromise;
        expect(route?.origin?.iata).toBe("SIN");
        expect(getRouteLookupStats()).toEqual(ZERO_STATS);
      },
    );
  });
});
