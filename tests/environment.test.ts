import { describe, expect, test } from "bun:test";
import {
  classifyWbgtLevel,
  degreesToCompass,
  knotsToKmh,
  normalizeHeatStress,
  normalizeTaxiAvailability,
  normalizeWindStations,
} from "@/lib/environment";
import { getHeatStress } from "@/lib/api-clients/environment";
import { withFetch } from "./helpers/upstream";
import {
  DataGovTaxiAvailabilityResponseSchema,
  DataGovWbgtResponseSchema,
  DataGovWindResponseSchema,
} from "@/types/schemas";

describe("heat stress (WBGT)", () => {
  test("classifies NEA WBGT thresholds and honours explicit API labels", () => {
    expect(classifyWbgtLevel(29.5)).toBe("low");
    expect(classifyWbgtLevel(31.0)).toBe("moderate");
    expect(classifyWbgtLevel(32.9)).toBe("moderate");
    expect(classifyWbgtLevel(33.0)).toBe("high");
    expect(classifyWbgtLevel(30.0, "High")).toBe("high");
  });

  test("normalizes records[].item.readings[] WBGT format (including longtitude typo)", () => {
    const parsed = DataGovWbgtResponseSchema.parse({
      data: {
        records: [
          {
            datetime: "2026-12-01T12:00:00+08:00",
            item: {
              readings: [
                {
                  station: { id: "S1", name: "Woodlands" },
                  location: { latitude: "1.43", longtitude: "103.78" },
                  wbgt: "33.4",
                  heatStress: "High",
                },
                {
                  station: { id: "S2", name: "Sentosa" },
                  location: { latitude: 1.25, longitude: 103.82 },
                  wbgt: 30.2,
                },
              ],
            },
          },
        ],
      },
    });
    const stations = normalizeHeatStress(parsed);
    expect(stations).toHaveLength(2);
    expect(stations[0]).toMatchObject({
      id: "S1",
      name: "Woodlands",
      wbgt: 33.4,
      level: "high",
      lat: 1.43,
      lng: 103.78,
    });
    expect(stations[1]?.level).toBe("low");
  });

  test("normalizes stationMetadata + readings[] WBGT format", () => {
    const parsed = DataGovWbgtResponseSchema.parse({
      data: {
        stationMetadata: [
          { id: "S139", name: "Tuas Terminal", latitude: 1.309, longitude: 103.635 },
        ],
        readings: [
          {
            timestamp: "2026-12-01T12:15:00+08:00",
            data: [{ stationId: "S139", value: 31.6 }],
          },
        ],
      },
    });
    const stations = normalizeHeatStress(parsed);
    expect(stations).toEqual([
      {
        id: "S139",
        name: "Tuas Terminal",
        lat: 1.309,
        lng: 103.635,
        wbgt: 31.6,
        level: "moderate",
        observedAt: "2026-12-01T12:15:00+08:00",
      },
    ]);
  });
});

describe("wind vectors", () => {
  test("converts bearings to 16-point compass and knots to km/h", () => {
    expect(degreesToCompass(0)).toBe("N");
    expect(degreesToCompass(90)).toBe("E");
    expect(degreesToCompass(225)).toBe("SW");
    expect(degreesToCompass(355)).toBe("N");
    expect(knotsToKmh(10)).toBe(18.5);
  });

  test("pairs latest wind speed and direction readings per station", () => {
    const speed = DataGovWindResponseSchema.parse({
      data: {
        stations: [
          { id: "S24", name: "Upper Changi", location: { latitude: 1.3678, longitude: 103.9826 } },
          { id: "S99", name: "Missing Dir", location: { latitude: 1.3, longitude: 103.8 } },
        ],
        readings: [
          {
            timestamp: "2026-12-01T12:10:00+08:00",
            data: [
              { stationId: "S24", value: 8.5 },
              { stationId: "S99", value: 4.0 },
            ],
          },
        ],
      },
    });
    const direction = DataGovWindResponseSchema.parse({
      data: {
        stations: [
          { id: "S24", name: "Upper Changi", location: { latitude: 1.3678, longitude: 103.9826 } },
        ],
        readings: [
          {
            timestamp: "2026-12-01T12:10:00+08:00",
            data: [{ stationId: "S24", value: 45 }],
          },
        ],
      },
    });
    expect(normalizeWindStations(speed, direction)).toEqual([
      {
        id: "S24",
        name: "Upper Changi",
        lat: 1.3678,
        lng: 103.9826,
        speedKnots: 8.5,
        speedKmh: 15.7,
        directionDeg: 45,
        compass: "NE",
        observedAt: "2026-12-01T12:10:00+08:00",
      },
    ]);
  });
});

describe("taxi availability", () => {
  test("extracts GeoJSON MultiPoint coordinates and count", () => {
    const parsed = DataGovTaxiAvailabilityResponseSchema.parse({
      features: [
        {
          geometry: {
            type: "MultiPoint",
            coordinates: [
              [103.85, 1.29],
              [103.91, 1.33],
            ],
          },
          properties: {
            timestamp: "2026-12-01T12:00:00+08:00",
            taxi_count: 2,
          },
        },
      ],
    });
    expect(normalizeTaxiAvailability(parsed)).toEqual({
      timestamp: "2026-12-01T12:00:00+08:00",
      count: 2,
      coordinates: [
        [103.85, 1.29],
        [103.91, 1.33],
      ],
    });
  });
});

describe("shared cache producer isolation", () => {
  test("one caller aborting does not poison the shared heat stress cache", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    await withFetch(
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
                data: {
                  records: [
                    {
                      datetime: "2026-12-01T12:00:00+08:00",
                      item: {
                        readings: [
                          {
                            station: { id: "S1", name: "Woodlands" },
                            location: { latitude: 1.43, longitude: 103.78 },
                            wbgt: 33.4,
                          },
                        ],
                      },
                    },
                  ],
                },
              }),
            ),
          );
        });
      },
      async () => {
        const controller = new AbortController();
        const aborted = getHeatStress(controller.signal);
        await started;
        controller.abort();
        await expect(aborted).rejects.toMatchObject({ name: "AbortError" });

        release();
        const stations = await getHeatStress();
        expect(stations).toHaveLength(1);
        expect(stations[0].id).toBe("S1");
      },
    );
  });
});
