import { afterEach, describe, expect, test } from "bun:test";
import { getAmenitySnapshot, loadAmenityPlaces, retryAmenityPlaces } from "@/lib/amenity-data";
import {
  getForecastGeometrySnapshot,
  loadForecastAreaGeometry,
  retryForecastAreaGeometry,
} from "@/lib/data/forecast-areas-geometry";
import {
  getParksSnapshot,
  loadParksData,
  retryParksData,
} from "@/lib/data/parks";
import { getParkPhotosSnapshot, loadParkPhotos, retryParkPhotos } from "@/lib/park-photos";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const parksFixture = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { kind: "park", name: "TEST PK" },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [103.8, 1.3],
            [103.81, 1.3],
            [103.81, 1.31],
            [103.8, 1.3],
          ],
        ],
      },
    },
  ],
};

const gymsFixture = [
  {
    id: "gym-1",
    name: "Test Gym",
    brand: "Independent",
    category: "gym",
    address: "1 Test Road",
    lat: 1.3,
    lng: 103.8,
    openingHours: null,
    website: null,
    source: "osm",
  },
];

describe("parks loader", () => {
  test("does not cache a rejected promise and retries successfully", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return new Response("nope", { status: 503 });
      return jsonResponse(parksFixture);
    }) as unknown as typeof fetch;

    await expect(loadParksData()).rejects.toThrow("HTTP 503");
    expect(getParksSnapshot().status).toBe("error");
    expect(getParksSnapshot().error).toContain("HTTP 503");

    const data = await retryParksData();
    expect(getParksSnapshot().status).toBe("ready");
    expect(data.geojson.features).toHaveLength(1);
    expect(data.geojson.features[0].properties.name).toBe("Test Park");
    expect(data.searchResults).toHaveLength(1);

    // A second load is served from the module cache.
    await loadParksData();
    expect(calls).toBe(2);
  });
});

describe("amenity loader", () => {
  test("retries after a failed fetch and caches the loaded layer", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) throw new Error("network down");
      return jsonResponse(gymsFixture);
    }) as unknown as typeof fetch;

    await expect(loadAmenityPlaces("gym")).rejects.toThrow("network down");
    expect(getAmenitySnapshot().statuses.gym).toBe("error");

    const places = await retryAmenityPlaces("gym");
    expect(getAmenitySnapshot().statuses.gym).toBe("ready");
    expect(places.map((place) => place.id)).toEqual(["gym-1"]);
    expect(getAmenitySnapshot().errors.gym).toBeUndefined();

    await loadAmenityPlaces("gym");
    expect(calls).toBe(2);
  });
});

describe("park photos loader", () => {
  test("retries after failure then serves the cached bundle", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return new Response("nope", { status: 500 });
      return jsonResponse({
        "Test Park": [
          {
            thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/a.jpg",
            page: null,
            author: "Photographer",
            license: "CC0",
            source: "commons",
          },
        ],
      });
    }) as unknown as typeof fetch;

    await expect(loadParkPhotos()).rejects.toThrow("HTTP 500");
    expect(getParkPhotosSnapshot().status).toBe("error");
    const photos = await retryParkPhotos();
    expect(photos.get("Test Park")).toHaveLength(1);
    await loadParkPhotos();
    expect(calls).toBe(2);
  });
});

describe("forecast geometry loader", () => {
  test("retries after failure and caches the geometry map", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return jsonResponse({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { name: "Test Area" },
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [103.8, 1.3],
                  [103.81, 1.3],
                  [103.81, 1.31],
                  [103.8, 1.3],
                ],
              ],
            },
          },
        ],
      });
    }) as unknown as typeof fetch;

    await expect(loadForecastAreaGeometry()).rejects.toThrow("offline");
    expect(getForecastGeometrySnapshot().status).toBe("error");
    const map = await retryForecastAreaGeometry();
    expect(map.get("test area")?.type).toBe("Polygon");
    await loadForecastAreaGeometry();
    expect(calls).toBe(2);
  });
});
