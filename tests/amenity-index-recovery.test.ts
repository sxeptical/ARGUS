import { describe, expect, test } from "bun:test";
import {
  AMENITY_LAYER_BY_TYPE,
  type AmenityPlace,
} from "@/lib/amenity-layers";
import { createAmenityIndexStore } from "@/lib/amenity-index";
import * as detail from "@/lib/generated/amenity-index-full";
import type { GeoFilter } from "@/lib/geo-filter";
import type { AmenityType } from "@/types";

const mall = AMENITY_LAYER_BY_TYPE.get("mall")!;
const geoFilter: GeoFilter = { center: [103.857, 1.293], radiusM: 1_000 };

describe("amenity detail index failure and recovery", () => {
  test("starts idle, reports a failed load, and never invents a radius count", async () => {
    const store = createAmenityIndexStore(async () => {
      throw new Error("chunk blocked");
    });

    expect(store.getSnapshot()).toMatchObject({ status: "idle", error: null });
    expect(store.getAmenityIndex()).toBeNull();
    expect(store.getGroups()).toBeNull();
    expect(store.countVisiblePlaces(mall, {}, geoFilter)).toBeNull();

    await expect(store.load()).rejects.toThrow("chunk blocked");

    expect(store.getSnapshot()).toMatchObject({
      status: "error",
      error: "chunk blocked",
    });
    expect(store.getAmenityIndex()).toBeNull();
    expect(store.getGroups()).toBeNull();
    expect(store.countVisiblePlaces(mall, {}, geoFilter)).toBeNull();
  });

  test("retry loads again and recovers exact counts and display offsets", async () => {
    let calls = 0;
    const store = createAmenityIndexStore(async () => {
      calls += 1;
      if (calls === 1) throw new Error("transient");
      return detail;
    });

    await expect(store.load()).rejects.toThrow("transient");
    expect(calls).toBe(1);
    expect(store.getSnapshot().status).toBe("error");

    await store.retry();

    expect(calls).toBe(2);
    expect(store.getSnapshot()).toMatchObject({ status: "ready", error: null });
    expect(store.getAmenityIndex()).toBe(detail);
    expect(store.getGroups()?.length).toBe(detail.AMENITY_COLLISION_GROUPS.length);
    expect(store.countVisiblePlaces(mall, {}, geoFilter)).toBe(18);

    const [key, displayLat, displayLng] = detail.AMENITY_DISPLAY_COORDS[0]!;
    const [type, id] = key.split(":") as [AmenityType, string];
    const place: AmenityPlace = { id, name: "test", address: null, lat: 0, lng: 0 };
    expect(store.displayPoint(type, place)).toEqual({ lat: displayLat, lng: displayLng });
  });

  test("a second failed retry remains visible, and a later retry succeeds", async () => {
    let calls = 0;
    const store = createAmenityIndexStore(async () => {
      calls += 1;
      if (calls < 3) throw new Error(`attempt ${calls}`);
      return detail;
    });

    await expect(store.load()).rejects.toThrow("attempt 1");
    await expect(store.retry()).rejects.toThrow("attempt 2");

    expect(calls).toBe(2);
    expect(store.getSnapshot()).toMatchObject({
      status: "error",
      error: "attempt 2",
    });
    expect(store.countVisiblePlaces(mall, {}, geoFilter)).toBeNull();

    await store.retry();

    expect(calls).toBe(3);
    expect(store.getSnapshot().status).toBe("ready");
    expect(store.countVisiblePlaces(mall, {}, geoFilter)).toBe(18);
  });

  test("retrying a ready index does not request the chunk again", async () => {
    let calls = 0;
    const store = createAmenityIndexStore(async () => {
      calls += 1;
      return detail;
    });

    await store.load();
    await store.retry();

    expect(calls).toBe(1);
  });
});
