import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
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

const textOf = (path: string) => readFileSync(path, "utf8");
const parksText = textOf("public/parks-geometry.json");
const gymsText = textOf("public/gyms.json");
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
    expect(data.geojson.features.length).toBeGreaterThan(100);
    expect(data.searchResults.length).toBeGreaterThan(100);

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
    expect(places.length).toBeGreaterThan(100);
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
      return new Response(photosText, { status: 200 });
    }) as unknown as typeof fetch;

    await expect(loadParkPhotos()).rejects.toThrow("HTTP 500");
    expect(getParkPhotosSnapshot().status).toBe("error");
    const photos = await retryParkPhotos();
    expect(photos.size).toBeGreaterThan(10);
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
