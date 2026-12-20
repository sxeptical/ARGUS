import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cache } from "@/lib/cache";
import { ExternalApiError } from "@/lib/errors";
import {
  LtaTrafficIncidentsResponseSchema,
  LtaTrainServiceAlertsResponseSchema,
} from "@/types/schemas";
import {
  collectLtaPages,
  getBusStops,
  getCarparkAvailability,
  getEvChargingLocations,
  getTrafficCameras,
  getTrafficIncidents,
  getTrafficSpeedBands,
  getTrainCrowds,
  getTravelTimes,
  normalizeCarparkAvailability,
  normalizeEvChargingLocations,
  normalizeTrafficIncidents,
  normalizeTrafficSpeedBands,
  normalizeTrainServiceAlerts,
  normalizeTravelTimes,
} from "@/lib/api-clients/lta";
import { rejection, withFetch, type FetchStub } from "../helpers/upstream";

const rows = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: i }));

const originalKey = process.env.LTA_API_KEY;

beforeEach(() => {
  process.env.LTA_API_KEY = "test-lta-key";
});

afterEach(() => {
  if (originalKey === undefined) {
    delete process.env.LTA_API_KEY;
  } else {
    process.env.LTA_API_KEY = originalKey;
  }
});

describe("collectLtaPages", () => {
  test("walks pages until a short page ends the collection", async () => {
    const skips: number[] = [];
    const pages = await collectLtaPages(
      async (skip) => {
        skips.push(skip);
        return { value: skip === 0 ? rows(500) : rows(3) };
      },
      { pageSize: 500, maxPages: 10, service: "lta" },
    );

    expect(pages).toHaveLength(503);
    expect(skips).toEqual([0, 500]);
  });

  test("an empty or null page stops the walk", async () => {
    const empty = await collectLtaPages(async () => ({ value: [] }), { pageSize: 500, maxPages: 10, service: "lta" });
    expect(empty).toEqual([]);

    const nullPage = await collectLtaPages(async () => null, { pageSize: 500, maxPages: 10, service: "lta" });
    expect(nullPage).toEqual([]);
  });

  test("fails when the safety cap is reached without an end marker", async () => {
    const error = await rejection(
      collectLtaPages(async () => ({ value: rows(500) }), {
        pageSize: 500,
        maxPages: 3,
        service: "lta",
      }),
    );

    expect(error).toBeInstanceOf(ExternalApiError);
    expect((error as ExternalApiError).status).toBe(502);
    expect((error as ExternalApiError).message).toContain("safety cap");
  });

  test("fetches pages in concurrent batches at the requested skip offsets", async () => {
    const skips: number[] = [];
    const pages = await collectLtaPages(
      async (skip) => {
        skips.push(skip);
        return { value: skip < 2000 ? rows(500) : rows(1) };
      },
      { pageSize: 500, maxPages: 5, service: "lta", concurrency: 3 },
    );

    expect(skips).toEqual([0, 500, 1000, 1500, 2000]);
    expect(pages).toHaveLength(4 * 500 + 1);
  });

  test("stops requesting further batches once the signal aborts", async () => {
    const controller = new AbortController();
    const skips: number[] = [];
    const error = await rejection(
      collectLtaPages(
        async (skip, signal) => {
          skips.push(skip);
          // The deadline fires while the first batch is in flight.
          controller.abort(new Error("deadline"));
          expect(signal).toBe(controller.signal);
          return { value: rows(500) };
        },
        {
          pageSize: 500,
          maxPages: 20,
          service: "lta",
          concurrency: 2,
          signal: controller.signal,
        },
      ),
    );

    expect(skips).toEqual([0, 500]);
    expect(error).toBeInstanceOf(Error);
  });
});

const runCameras = (fetchImpl: FetchStub) =>
  withFetch(fetchImpl, getTrafficCameras);

const busStopRow = (code: string) => ({
  BusStopCode: code,
  RoadName: "TEST ROAD",
  Description: `Stop ${code}`,
  Latitude: 1.3,
  Longitude: 103.8,
});

describe("getBusStops pagination", () => {
  test("propagates a 404 on the first page instead of caching an empty dataset", async () => {
    const realNow = Date.now;
    let now = realNow();
    let calls = 0;
    let recovered = false;
    Date.now = () => now;
    try {
      const error = await withFetch(
        async () => {
          calls += 1;
          return recovered
            ? Response.json({ value: [busStopRow("83121")] })
            : new Response("not found", { status: 404 });
        },
        async () => {
          const firstError = await rejection(getBusStops());
          // No successful (empty) dataset is cached under the stops key.
          // peek also hides the cache's short negative failure entry, so
          // the same-run refetch below is the behavioural half of this.
          expect(cache.peek("bus-stops", 24 * 60 * 60 * 1000)).toBeNull();
          const callsAfterFirst = calls;
          expect(callsAfterFirst).toBeGreaterThan(0);

          recovered = true;
          // Past the cache's 10s negative-failure window, far inside the
          // 24h dataset TTL: a cached empty dataset would still be served
          // here instead of refetching.
          now += 11_000;
          const stops = await getBusStops();
          expect(stops).toHaveLength(1);
          expect(calls).toBeGreaterThan(callsAfterFirst);
          return firstError;
        },
      );
      expect(error).toBeInstanceOf(ExternalApiError);
      expect((error as ExternalApiError).status).toBe(404);

      const stops = await withFetch(async () =>
        Response.json({ value: [busStopRow("83121")] }), getBusStops);
      expect(stops).toHaveLength(1);
    } finally {
      Date.now = realNow;
    }
  });

  test("treats a 404 after the first page as the end of pagination", async () => {
    const urls: string[] = [];
    const stops = await withFetch(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      urls.push(url);
      const skip = Number(new URL(url).searchParams.get("$skip"));
      if (skip === 0) {
        return Response.json({
          value: Array.from({ length: 500 }, (_, i) => busStopRow(`${skip + i}`)),
        });
      }
      return new Response("not found", { status: 404 });
    }, getBusStops);

    expect(stops).toHaveLength(500);
    expect(urls.some((url) => url.includes("$skip=500"))).toBe(true);
  });
});

describe("getTrafficCameras", () => {
  test("keeps only cameras whose image URL is on the allowlisted host", async () => {
    const result = await runCameras(async () =>
      Response.json({
        value: [
          {
            CameraID: "A001",
            Latitude: 1.3,
            Longitude: 103.8,
            ImageLink:
              "https://dm-traffic-camera-itsc.s3.ap-southeast-1.amazonaws.com/cam1.jpg",
          },
          {
            CameraID: "B002",
            Latitude: 1.31,
            Longitude: 103.81,
            ImageLink: "https://evil.example/cam2.jpg",
          },
        ],
      }),
    );

    expect(result).toHaveLength(1);
    expect(result[0].location).toBe("Camera A001");
    expect(result[0].CameraID).toBe("A001");
  });

  test("flattens the wrapped { Cameras: [...] } response shape", async () => {
    const result = await runCameras(async () =>
      Response.json({
        value: [
          {
            Cameras: [
              {
                CameraID: "C001",
                Latitude: 1.3,
                Longitude: 103.8,
                ImageLink: "https://images.data.gov.sg/c1.jpg",
              },
            ],
          },
          {
            Cameras: [
              {
                CameraID: "C002",
                Latitude: 1.31,
                Longitude: 103.81,
                ImageLink: "https://datamall2.mytransport.sg/c2.jpg",
              },
            ],
          },
        ],
      }),
    );

    expect(result).toHaveLength(2);
  });

  test("treats a 404 as an empty feed rather than a failure", async () => {
    const result = await runCameras(async () =>
      new Response("not found", { status: 404 }),
    );

    expect(result).toEqual([]);
  });
});

describe("getTrafficIncidents", () => {
  test("decodes, normalizes, hashes, and filters incident rows", async () => {
    const payload = {
        value: [
        { Type: "Accident", Latitude: 1.3, Longitude: 103.8, Message: "Crash on CTE" },
      ],
    };
    expect(LtaTrafficIncidentsResponseSchema.parse(payload).value).toHaveLength(1);
    expect(normalizeTrafficIncidents([...payload.value, { Type: "Obstacle", Latitude: Number.NaN, Longitude: 103.81, Message: "Bad row" }])).toHaveLength(1);
    const result = await withFetch(async () => Response.json(payload), getTrafficIncidents);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ type: "Accident", lat: 1.3, lng: 103.8, message: "Crash on CTE" });
    expect(result[0].id).toMatch(/^[a-f0-9]{16}$/);
  });
});

const carparkRow = (overrides: Record<string, unknown> = {}) => ({
  CarParkID: "TPMN",
  Area: "",
  Development: "BLK 78B TOA PAYOH CENTRAL",
  Location: "1.33489 103.84857",
  AvailableLots: 421,
  LotType: "C",
  Agency: "HDB",
  ...overrides,
});

describe("normalizeCarparkAvailability", () => {
  test("merges lot types per carpark and drops unparseable locations", () => {
    const carparks = normalizeCarparkAvailability([
      carparkRow(),
      carparkRow({ LotType: "Y", AvailableLots: 12 }),
      carparkRow({ CarParkID: "1", Agency: "LTA", Development: "Suntec City", LotType: "H", AvailableLots: 3 }),
      carparkRow({ CarParkID: "X", Location: "" }),
    ]);
    expect(carparks).toEqual([
      { id: "HDB:TPMN", name: "BLK 78B TOA PAYOH CENTRAL", area: "", agency: "HDB", lat: 1.33489, lng: 103.84857, carLots: 421, motorcycleLots: 12, heavyLots: null },
      { id: "LTA:1", name: "Suntec City", area: "", agency: "LTA", lat: 1.33489, lng: 103.84857, carLots: null, motorcycleLots: null, heavyLots: 3 },
    ]);
  });
});

describe("getCarparkAvailability", () => {
  test("walks every DataMall page before normalizing", async () => {
    const urls: string[] = [];
    const result = await withFetch(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      urls.push(url);
      const skip = Number(new URL(url).searchParams.get("$skip"));
      const count = skip === 0 ? 500 : 2;
      return Response.json({
        value: Array.from({ length: count }, (_, i) => carparkRow({ CarParkID: `${skip + i}` })),
      });
    }, getCarparkAvailability);
    expect(result).toHaveLength(502);
    expect(urls.every((url) => url.includes("/CarParkAvailabilityv2"))).toBe(true);
  });
});

const evLocation = {
  name: "CLARKE QUAY",
  address: "3E RIVER VALLEY ROAD SINGAPORE 179024",
  latitude: 1.290314,
  longtitude: 103.846728,
  postalCode: "179024",
  chargingPoints: [
    {
      operator: "SP MOBILITY PTE. LTD.",
      plugTypes: [
        { plugType: "Combo 2", current: "DC", powerRating: "50", evIds: [{ status: "1" }, { status: "0" }] },
        { plugType: "Type 2", current: "AC", powerRating: "22", evIds: [{ status: "" }] },
      ],
    },
  ],
};

describe("normalizeEvChargingLocations", () => {
  test("sums connector statuses and keeps the peak power", () => {
    const [location] = normalizeEvChargingLocations([evLocation]);
    expect(location).toMatchObject({
      name: "CLARKE QUAY",
      lat: 1.290314,
      lng: 103.846728,
      available: 1,
      occupied: 1,
      total: 3,
      maxPowerKw: 50,
      hasDc: true,
      operators: ["SP MOBILITY PTE. LTD."],
      plugTypes: ["Combo 2", "Type 2"],
    });
    expect(location.id).toMatch(/^[a-f0-9]{16}$/);
  });

  test("accepts `longitude` and drops rows without coordinates", () => {
    const { longtitude, ...rest } = evLocation;
    expect(normalizeEvChargingLocations([{ ...rest, longitude: longtitude }])).toHaveLength(1);
    expect(normalizeEvChargingLocations([{ ...evLocation, latitude: null }])).toHaveLength(0);
  });
});

describe("getEvChargingLocations", () => {
  const batchLink = "https://dmprod-datasets.s3.ap-southeast-1.amazonaws.com/ev-batch/EVBatch.json?X-Amz-Signature=abc";

  test("follows the trusted batch link without forwarding the AccountKey", async () => {
    const requests: Array<{ url: string; accountKey: string | null }> = [];
    const result = await withFetch(async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      requests.push({ url: request.url, accountKey: request.headers.get("AccountKey") });
      return request.url.includes("/EVCBatch")
        ? Response.json({ value: [{ Link: batchLink }] })
        : new Response(JSON.stringify({ LastUpdatedTime: "2026-10-21 16:30:00", evLocationsData: [evLocation] }), { headers: { "content-type": "text/plain" } });
    }, getEvChargingLocations);
    expect(result).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(requests[0].accountKey).toBe("test-lta-key");
    expect(requests[1]).toEqual({ url: batchLink, accountKey: null });
  });

  test("refuses a batch link outside the LTA dataset bucket", async () => {
    let calls = 0;
    const error = await rejection(withFetch(async () => {
      calls += 1;
      return Response.json({ value: [{ Link: "https://evil.example/EVBatch.json" }] });
    }, getEvChargingLocations));
    expect(error).toBeInstanceOf(ExternalApiError);
    expect(calls).toBe(1);
  });
});

describe("normalizeTrainServiceAlerts", () => {
  test("maps line codes to display names, dedupes lines, and marks disruptions", () => {
    const alerts = normalizeTrainServiceAlerts({
      value: [
        {
          Status: 2,
          Message: [{ Content: "No train service between Buona Vista" }],
          AffectedSegments: [
            { Line: "EWL", Stations: ["EW21", "EW22"] },
            { Line: "NEL", Stations: ["NE1"] },
            { Line: "NEL", Stations: ["NE7"] },
            { Line: "PEL", Stations: ["PE1"] },
            { Line: "XYZ", Stations: ["XY1"] },
          ],
          Start_time: "2026-09-09T08:15:00",
          End_time: null,
        },
      ],
    });

    expect(alerts).toHaveLength(1);
    expect(alerts[0].status).toBe("disrupted");
    expect(alerts[0].affectedLines).toEqual([
      "East West Line",
      "North East Line",
      "Punggol LRT East Loop",
      "XYZ",
    ]);
    expect(alerts[0].affectedStations).toEqual([
      "EW21",
      "EW22",
      "NE1",
      "NE7",
      "PE1",
      "XY1",
    ]);
    expect(alerts[0].startTime).toBe("2026-09-09T08:15:00");
    expect(alerts[0].endTime).toBe(null);
  });

  test("tolerates the all-clear wrapper, string statuses, and a missing Status", () => {
    const allClear = normalizeTrainServiceAlerts({
      value: { Status: 1, Message: [{ Content: "Normal service" }] },
    });
    expect(allClear[0].status).toBe("normal");
    expect(allClear[0].affectedLines).toEqual([]);
    expect(allClear[0].message).toBe("Normal service");

    const stringStatus = normalizeTrainServiceAlerts({
      value: [{ Status: "2", AffectedSegments: [{ Line: "CCL" }] }],
    });
    expect(stringStatus[0].status).toBe("disrupted");
    expect(stringStatus[0].affectedLines).toEqual(["Circle Line"]);

    const noStatus = normalizeTrainServiceAlerts({
      value: [{ Message: [{ Content: "Train service is running normally." }] }],
    });
    expect(noStatus[0].status).toBe("normal");
  });

  test("decodes the comma-separated Stations string from LTA's documented sample", () => {
    // API User Guide v6.11, Annex C, Sample Scenario #1.
    const payload = LtaTrainServiceAlertsResponseSchema.parse({
      value: {
        Status: 2,
        AffectedSegments: [
          {
            Line: "NEL",
            Direction: "HarbourFront",
            Stations: "NE9,NE8,NE7,NE6",
            FreePublicBus: "",
            FreeMRTShuttle: "",
            MRTShuttleDirection: "",
          },
        ],
        Message: [],
      },
    });

    const alerts = normalizeTrainServiceAlerts(payload);
    expect(alerts[0].status).toBe("disrupted");
    expect(alerts[0].affectedLines).toEqual(["North East Line"]);
    expect(alerts[0].affectedStations).toEqual(["NE9", "NE8", "NE7", "NE6"]);
  });

  test("cleans station codes and dedupes them across string and array segments", () => {
    const alerts = normalizeTrainServiceAlerts({
      value: [
        {
          Status: 2,
          AffectedSegments: [
            { Line: "EWL", Stations: " EW21, EW22 ,,EW23 " },
            { Line: "CCL", Stations: ["EW21", " CC22 ", ""] },
            { Line: "NSL", Stations: "" },
            { Line: "DTL", Stations: null },
          ],
        },
      ],
    });

    expect(alerts[0].affectedStations).toEqual(["EW21", "EW22", "EW23", "CC22"]);
  });
});

describe("getTrainCrowds", () => {
  test("merges every line and lists the lines that failed", async () => {
    const lines: string[] = [];
    const crowds = await withFetch(
      async (input) => {
        const line = new URL(String(input)).searchParams.get("TrainLine") ?? "";
        lines.push(line);
        if (line === "DTL") return new Response("down", { status: 500 });
        const value =
          line === "EWL"
            ? [
                { Station: "EW13", StartTime: "2026-11-20T08:30:00+08:00", EndTime: "2026-11-20T08:40:00+08:00", CrowdLevel: "h" },
                { Station: "EW12", StartTime: "2026-11-20T08:30:00+08:00", EndTime: "2026-11-20T08:40:00+08:00", CrowdLevel: "NA" },
              ]
            : line === "NSL"
              ? [{ Station: "NS25", StartTime: "2026-11-20T08:20:00+08:00", EndTime: "2026-11-20T08:30:00+08:00", CrowdLevel: "l" }]
              : [];
        return Response.json({ value });
      },
      () => getTrainCrowds(),
    );

    expect(lines).toHaveLength(11);
    expect(crowds.updatedAt).toBe("2026-11-20T08:30:00+08:00");
    expect(crowds.missingLines).toEqual(["Downtown Line"]);
    expect(crowds.stations).toEqual([
      {
        station: "City Hall",
        level: "high",
        lines: [
          { code: "NS25", line: "North South Line", level: "low" },
          { code: "EW13", line: "East West Line", level: "high" },
        ],
      },
    ]);
  });

  test("fails when every line fails", async () => {
    const error = await withFetch(
      async () => new Response("down", { status: 503 }),
      () => rejection(getTrainCrowds()),
    );
    expect(error).toBeInstanceOf(ExternalApiError);
  });

  test("stops remaining batches immediately on a 429 quota violation", async () => {
    let calls = 0;
    const error = await withFetch(
      async () => {
        calls += 1;
        return new Response(
          JSON.stringify({
            fault: {
              faultstring: "Rate limit quota violation.",
              detail: { errorcode: "policies.ratelimit.QuotaViolation" },
            },
          }),
          { status: 500 },
        );
      },
      () => rejection(getTrainCrowds()),
    );
    expect(error).toBeInstanceOf(ExternalApiError);
    expect((error as ExternalApiError).status).toBe(429);
    // Stops after the first batch (3 lines) instead of burning all 11.
    expect(calls).toBe(3);
  });
});

const speedBandRow = (overrides: Record<string, unknown> = {}) => ({
  LinkID: "103000001",
  RoadName: "PIE",
  RoadCategory: "A",
  SpeedBand: 7,
  MinimumSpeed: 60,
  MaximumSpeed: 69,
  StartLon: 103.8412,
  StartLat: 1.3345,
  EndLon: 103.8498,
  EndLat: 1.3351,
  ...overrides,
});

describe("normalizeTrafficSpeedBands", () => {
  test("keeps expressway rows from both v3 (category 1) and v4 (category A) and drops arterials and invalid coords", () => {
    const bands = normalizeTrafficSpeedBands([
      speedBandRow(),
      speedBandRow({ LinkID: "103000002", RoadName: "AYE", RoadCategory: "1", SpeedBand: 2, MinimumSpeed: 10, MaximumSpeed: 19 }),
      speedBandRow({ LinkID: "103000003", RoadName: "SERANGOON ROAD", RoadCategory: "C" }),
      speedBandRow({ LinkID: "103000004", RoadName: "CTE", RoadCategory: "A", StartLat: 1.35, EndLat: 1.35, StartLon: 103.85, EndLon: 103.85 }),
    ]);

    expect(bands).toHaveLength(2);
    expect(bands[0]).toMatchObject({
      id: "103000001",
      roadName: "PIE",
      speedBand: 7,
      minSpeedKmh: 60,
      maxSpeedKmh: 69,
    });
    expect(bands[1]).toMatchObject({
      id: "103000002",
      roadName: "AYE",
      speedBand: 2,
    });
  });
});

describe("getTrafficSpeedBands", () => {
  test("paginates v4/TrafficSpeedBands and accepts stringified v3 numbers", async () => {
    const urls: string[] = [];
    const bands = await withFetch(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      urls.push(url);
      const skip = Number(new URL(url).searchParams.get("$skip"));
      const count = skip === 0 ? 500 : 1;
      return Response.json({
        value: Array.from({ length: count }, (_, i) =>
          speedBandRow({
            LinkID: `${skip + i}`,
            RoadCategory: i % 2 === 0 ? "A" : "B",
            StartLat: "1.3345",
            StartLon: "103.8412",
            EndLat: "1.3351",
            EndLon: "103.8498",
          }),
        ),
      });
    }, getTrafficSpeedBands);

    expect(urls.some((u) => u.includes("/v4/TrafficSpeedBands"))).toBe(true);
    // 250 expressways on page 0 + 1 expressway on page 1.
    expect(bands).toHaveLength(251);
  });

  test("falls back to v3/TrafficSpeedBands when v4 returns 404", async () => {
    const urls: string[] = [];
    const bands = await withFetch(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      urls.push(url);
      if (url.includes("/v4/TrafficSpeedBands")) {
        return new Response("not found", { status: 404 });
      }
      return Response.json({ value: [speedBandRow({ RoadCategory: "1" })] });
    }, getTrafficSpeedBands);

    expect(urls.some((u) => u.includes("/v4/TrafficSpeedBands"))).toBe(true);
    expect(urls.some((u) => u.includes("/v3/TrafficSpeedBands"))).toBe(true);
    expect(bands).toHaveLength(1);
  });
});

describe("normalizeTravelTimes & getTravelTimes", () => {
  test("normalizes expressway segments and drops negative times", () => {
    const rows = normalizeTravelTimes([
      {
        Name: "aye",
        Direction: 1,
        FarEndPoint: "TUAS CHECKPOINT",
        StartPoint: "AYE/MCE INTERCHANGE",
        EndPoint: "TELOK BLANGAH RD",
        EstTime: 2,
      },
      {
        Name: "BKE",
        Direction: 2,
        Gantry: "WOODLANDS CHECKPOINT",
        StartPoint: "BKE/PIE INTERCHANGE",
        EndPoint: "WOODLANDS CHECKPOINT",
        EstTime: 9,
      },
      {
        Name: "CTE",
        Direction: 1,
        FarEndPoint: "SLE",
        StartPoint: "AYE",
        EndPoint: "PIE",
        EstTime: -1,
      },
    ]);

    expect(rows).toEqual([
      {
        expressway: "AYE",
        direction: 1,
        farEndPoint: "TUAS CHECKPOINT",
        startPoint: "AYE/MCE INTERCHANGE",
        endPoint: "TELOK BLANGAH RD",
        estTimeMin: 2,
      },
      {
        expressway: "BKE",
        direction: 2,
        farEndPoint: "WOODLANDS CHECKPOINT",
        startPoint: "BKE/PIE INTERCHANGE",
        endPoint: "WOODLANDS CHECKPOINT",
        estTimeMin: 9,
      },
    ]);
  });

  test("fetches /EstTravelTimes and normalizes the response", async () => {
    const result = await withFetch(
      async () =>
        Response.json({
          value: [
            {
              Name: "BKE",
              Direction: 1,
              FarEndPoint: "WOODLANDS CHECKPOINT",
              StartPoint: "BKE/PIE INTERCHANGE",
              EndPoint: "WOODLANDS CHECKPOINT",
              EstTime: 11,
            },
          ],
        }),
      getTravelTimes,
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      expressway: "BKE",
      farEndPoint: "WOODLANDS CHECKPOINT",
      estTimeMin: 11,
    });
  });
});

describe("getTravelTimes shared cache", () => {
  test("one caller aborting does not poison the shared travel time cache", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    const result = await withFetch(
      async (_input, init) => {
        markStarted();
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true },
          );
          void gate.then(() =>
            resolve(
              Response.json({
                value: [
                  {
                    Name: "BKE",
                    Direction: 1,
                    FarEndPoint: "WOODLANDS CHECKPOINT",
                    StartPoint: "BKE/PIE INTERCHANGE",
                    EndPoint: "WOODLANDS CHECKPOINT",
                    EstTime: 11,
                  },
                ],
              }),
            ),
          );
        });
      },
      async () => {
        const controller = new AbortController();
        const aborted = getTravelTimes(controller.signal);
        await started;
        controller.abort();
        await expect(aborted).rejects.toMatchObject({ name: "AbortError" });

        release();
        return getTravelTimes();
      },
    );

    expect(result).toHaveLength(1);
    expect(result[0].expressway).toBe("BKE");
  });
});

describe("normalizeTrafficIncidents identity", () => {
  const incident = (overrides: Record<string, unknown> = {}) => ({
    Type: "Accident",
    Latitude: 1.3521,
    Longitude: 103.8198,
    Message: "Crash on CTE",
    ...overrides,
  });

  test("keeps the id stable when the message is reworded", () => {
    const [before] = normalizeTrafficIncidents([incident()]);
    const [after] = normalizeTrafficIncidents([
      incident({ Message: "Accident along CTE, lane 1" }),
    ]);
    expect(after.id).toBe(before.id);
  });

  test("keeps the id stable across small coordinate jitter", () => {
    const [before] = normalizeTrafficIncidents([incident()]);
    const [after] = normalizeTrafficIncidents([
      incident({ Latitude: 1.35215, Longitude: 103.81985 }),
    ]);
    expect(after.id).toBe(before.id);
  });

  const idsByMessage = (rows: ReturnType<typeof normalizeTrafficIncidents>) =>
    new Map(rows.map((row) => [row.message, row.id]));

  test("keeps identities when a nearby incident clears", () => {
    const cellA = incident({
      Latitude: 1.30011,
      Longitude: 103.80011,
      Message: "A",
    });
    const cellB = incident({
      Latitude: 1.30021,
      Longitude: 103.80021,
      Message: "B",
    });
    const cellC = incident({
      Latitude: 1.30031,
      Longitude: 103.80031,
      Message: "C",
    });

    const before = idsByMessage(
      normalizeTrafficIncidents([cellA, cellB, cellC]),
    );
    const after = idsByMessage(normalizeTrafficIncidents([cellB, cellC]));

    expect(after.get("B")).toBe(before.get("B"));
    expect(after.get("C")).toBe(before.get("C"));
  });

  test("keeps existing identities when a nearby incident appears", () => {
    const cellA = incident({
      Latitude: 1.30011,
      Longitude: 103.80011,
      Message: "A",
    });
    const cellB = incident({
      Latitude: 1.30021,
      Longitude: 103.80021,
      Message: "B",
    });
    const cellC = incident({
      Latitude: 1.30031,
      Longitude: 103.80031,
      Message: "C",
    });

    const before = idsByMessage(normalizeTrafficIncidents([cellA, cellB]));
    const after = idsByMessage(
      normalizeTrafficIncidents([cellA, cellB, cellC]),
    );

    expect(after.get("A")).toBe(before.get("A"));
    expect(after.get("B")).toBe(before.get("B"));
    expect(new Set(after.values()).size).toBe(3);
  });

  test("keeps identities when the feed is reordered", () => {
    const cellA = incident({
      Latitude: 1.30011,
      Longitude: 103.80011,
      Message: "A",
    });
    const cellB = incident({
      Latitude: 1.30021,
      Longitude: 103.80021,
      Message: "B",
    });
    const cellC = incident({
      Latitude: 1.30031,
      Longitude: 103.80031,
      Message: "C",
    });

    const forward = idsByMessage(
      normalizeTrafficIncidents([cellA, cellB, cellC]),
    );
    const reverse = idsByMessage(
      normalizeTrafficIncidents([cellC, cellB, cellA]),
    );

    expect(reverse.get("A")).toBe(forward.get("A"));
    expect(reverse.get("B")).toBe(forward.get("B"));
    expect(reverse.get("C")).toBe(forward.get("C"));
  });

  test("same-cell duplicates stay unique but renumber when one clears", () => {
    const first = incident({
      Latitude: 1.30011,
      Longitude: 103.80011,
      Message: "A",
    });
    const second = incident({
      Latitude: 1.30015,
      Longitude: 103.80015,
      Message: "B",
    });

    const before = idsByMessage(normalizeTrafficIncidents([first, second]));
    expect(new Set(before.values()).size).toBe(2);

    const after = idsByMessage(normalizeTrafficIncidents([second]));
    // Documented ambiguity: without a real id, removing the first co-located
    // row moves the survivor into the first occurrence slot.
    expect(after.get("B")).not.toBe(before.get("B"));
  });

  test("same-cell duplicates swap ids when the feed order changes", () => {
    const first = incident({
      Latitude: 1.30011,
      Longitude: 103.80011,
      Message: "A",
    });
    const second = incident({
      Latitude: 1.30015,
      Longitude: 103.80015,
      Message: "B",
    });

    const forward = idsByMessage(
      normalizeTrafficIncidents([first, second]),
    );
    const reverse = idsByMessage(
      normalizeTrafficIncidents([second, first]),
    );

    expect(new Set(forward.values()).size).toBe(2);
    expect(reverse.get("A")).toBe(forward.get("B"));
    expect(reverse.get("B")).toBe(forward.get("A"));
  });

  test("keeps simultaneous incidents separate with unique ids and no lost rows", () => {
    const rows = normalizeTrafficIncidents([
      incident({ Message: "Crash on CTE" }),
      incident({ Message: "Second crash at the same gantry" }),
      incident({ Type: "Roadwork", Message: "Lane closure" }),
      incident({
        Latitude: 1.36,
        Longitude: 103.83,
        Message: "Crash further away",
      }),
    ]);

    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
  });
});

describe("traffic incident quantization", () => {
  test("keeps exact 4-decimal coordinates in the correct cell", () => {
    const lower = normalizeTrafficIncidents([
      {
        Type: "Accident",
        Latitude: 1.3012,
        Longitude: 103.8,
        Message: "lower",
      },
    ]);
    const upper = normalizeTrafficIncidents([
      {
        Type: "Accident",
        Latitude: 1.3013,
        Longitude: 103.8,
        Message: "upper",
      },
    ]);

    expect(lower[0].id).not.toBe(upper[0].id);
  });
});
