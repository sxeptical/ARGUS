import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  getAmenityPlaces,
  getAmenitySnapshot,
  loadAmenityPlaces,
  retryAmenityPlaces,
} from "@/lib/amenity-data";
import {
  getForecastGeometrySnapshot,
  loadForecastAreaGeometry,
  retryForecastAreaGeometry,
  validateForecastAreasGeoJson,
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

const textOf = (path: string) => readFileSync(path, "utf8");
const parksText = textOf("public/parks-geometry.json");
const gymsText = textOf("public/gyms.json");
const pharmaciesText = textOf("public/pharmacies.json");
const photosText = textOf("public/park-photos.json");
const forecastText = textOf("public/forecast-areas-geometry.json");

describe("parks loader", () => {
  test("does not cache a rejected promise and retries successfully", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return new Response("nope", { status: 503 });
      return new Response(parksText, { status: 200 });
    }) as unknown as typeof fetch;

    await expect(loadParksData()).rejects.toThrow("HTTP 503");
    expect(getParksSnapshot().status).toBe("error");
    expect(getParksSnapshot().error).toContain("HTTP 503");

    const data = await retryParksData();
    expect(getParksSnapshot().status).toBe("ready");
    expect(data.geojson.features).toHaveLength(3000);
    expect(data.searchResults).toHaveLength(462);
    expect(
      data.geojson.features.find((feature) => feature.properties.name === "Admiralty Park")
        ?.properties,
    ).toEqual({ kind: "park", name: "Admiralty Park", areaHa: 24.6 });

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
      return new Response(gymsText, { status: 200 });
    }) as unknown as typeof fetch;

    await expect(loadAmenityPlaces("gym")).rejects.toThrow("network down");
    expect(getAmenitySnapshot().statuses.gym).toBe("error");

    const places = await retryAmenityPlaces("gym");
    expect(getAmenitySnapshot().statuses.gym).toBe("ready");
    expect(places).toHaveLength(380);
    expect(places[0]).toMatchObject({
      id: "osm-node-12850170659",
      name: "24/7 Fitness",
      address: null,
      lat: 1.299406,
      lng: 103.847415,
    });
    expect(places.at(-1)).toMatchObject({
      id: "osm-node-4476093992",
      name: "Zion sport and ziva yoga",
    });
    expect(getAmenitySnapshot().errors.gym).toBeUndefined();

    await loadAmenityPlaces("gym");
    expect(calls).toBe(2);
  });

  test("does not publish places when the detail index fails", async () => {
    globalThis.fetch = (async () =>
      new Response(pharmaciesText, { status: 200 })) as unknown as typeof fetch;

    await expect(
      loadAmenityPlaces("pharmacy", async () => {
        throw new Error("chunk 404");
      }),
    ).rejects.toThrow("chunk 404");

    expect(getAmenitySnapshot().statuses.pharmacy).toBe("error");
    expect(getAmenitySnapshot().errors.pharmacy).toContain("chunk 404");
    expect(getAmenitySnapshot().errorCauses.pharmacy).toBe("index");
    expect(getAmenityPlaces("pharmacy")).toBeNull();

    const places = await retryAmenityPlaces("pharmacy");
    expect(getAmenitySnapshot().statuses.pharmacy).toBe("ready");
    expect(getAmenityPlaces("pharmacy")).toHaveLength(249);
    expect(places).toHaveLength(249);
  });
});

describe("park photos loader", () => {
  test("retries after failure then serves the cached bundle", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return new Response("nope", { status: 500 });
      return new Response(photosText, { status: 200 });
    }) as unknown as typeof fetch;

    await expect(loadParkPhotos()).rejects.toThrow("HTTP 500");
    expect(getParkPhotosSnapshot().status).toBe("error");
    const photos = await retryParkPhotos();
    expect(photos.size).toBe(71);
    expect(photos.get("Admiralty Park")).toHaveLength(2);
    expect(photos.get("Admiralty Park")?.[0]).toMatchObject({
      author: "Gemsdare",
      license: "CC BY-SA 3.0",
      source: "commons",
      year: 2013,
    });
    await loadParkPhotos();
    expect(calls).toBe(2);
  });
});

describe("forecast geometry loader", () => {
  test("rejects features with empty coordinates", () => {
    const collection = (geometry: unknown) => ({
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: { name: "Bedok" }, geometry }],
    });
    expect(validateForecastAreasGeoJson(collection({ type: "Polygon", coordinates: [] }))).toBe(
      false,
    );
    expect(
      validateForecastAreasGeoJson(collection({ type: "MultiPolygon", coordinates: [] })),
    ).toBe(false);
    expect(
      validateForecastAreasGeoJson(
        collection({
          type: "Polygon",
          coordinates: [
            [
              [103.9, 1.31],
              [103.95, 1.31],
              [103.95, 1.33],
              [103.9, 1.31],
            ],
          ],
        }),
      ),
    ).toBe(true);
  });

  test("retries after failure and caches the geometry map", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return new Response(forecastText, { status: 200 });
    }) as unknown as typeof fetch;

    await expect(loadForecastAreaGeometry()).rejects.toThrow("offline");
    expect(getForecastGeometrySnapshot().status).toBe("error");
    const map = await retryForecastAreaGeometry();
    expect(map.size).toBe(47);
    await loadForecastAreaGeometry();
    expect(calls).toBe(2);
  });
});
