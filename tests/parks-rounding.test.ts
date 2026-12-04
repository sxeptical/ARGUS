import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { countParkAreas, buildParksData } from "@/lib/data/parks";
import { featuresTouchingRadius } from "@/lib/geo-filter";
import { PARK_AREA_COUNT } from "@/lib/generated/park-stats";
import { areaHectares } from "@/lib/parks";
import type { ParksGeoJson } from "@/types";

const parks = JSON.parse(readFileSync("public/parks-geometry.json", "utf8")) as ParksGeoJson;
const decimals = (value: number) => (String(value).split(".")[1] ?? "").length;

function ringsOf(feature: ParksGeoJson["features"][number]): number[][][] {
  const geometry = feature.geometry;
  if (geometry.type === "Polygon") return geometry.coordinates as number[][][];
  if (geometry.type === "MultiPolygon") return (geometry.coordinates as number[][][][]).flat();
  return [];
}

describe("parks geometry rounding", () => {
  test("every coordinate is rounded to at most seven decimals", () => {
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
      } else if (typeof value === "number") {
        expect(decimals(value)).toBeLessThanOrEqual(7);
      }
    };
    for (const feature of parks.features) visit(feature.geometry.coordinates);
  });

  test("polygon rings stay closed", () => {
    for (const feature of parks.features) {
      for (const ring of ringsOf(feature)) {
        expect(ring.length).toBeGreaterThanOrEqual(2);
        expect(ring[0]).toEqual(ring[ring.length - 1]);
      }
    }
  });

  test("displayed park area labels are unchanged from the pre-rounding bundle", () => {
    // These include the parks whose label changed when coordinates were
    // rounded to five or six decimals; seven keeps them identical.
    const expected: Record<string, number> = {
      "WOODLANDS WATERFRONT PK": 11.0,
      "RAIL CORRIDOR": 75.3,
      "EAST COAST PARK AREA H": 15.1,
      "KENT RIDGE PARK": 47.5,
      "WINDSOR NATURE PARK": 60.1,
      "HINDHEDE NATURE PARK": 10.0,
      "TANJONG PAGAR PK": 0.6,
      "SPRINGLEAF AVE PG": 0.6,
      "LABRADOR NATURE PARK": 13.5,
      "KALLANG LINEAR PARK": 1.7,
      "RAFFLES PLACE PK": 0.8,
      "RIFLE RANGE NATURE PARK": 66.5,
    };
    for (const [name, areaHa] of Object.entries(expected)) {
      const feature = parks.features.find((item) => item.properties.name === name);
      expect(feature).toBeDefined();
      expect(Math.round(areaHectares(feature!.geometry) * 10) / 10).toBe(areaHa);
    }
  });

  test("park counts match the original radius calculation", () => {
    const data = buildParksData(parks);
    const originalParkFeatures = parks.features.filter(
      (feature) => feature.properties.kind === "park",
    );
    const filters = [
      null,
      { center: [103.82, 1.357] as const, radiusM: 1_000 },
      { center: [103.82, 1.357] as const, radiusM: 2_500 },
      { center: [103.9, 1.35] as const, radiusM: 500 },
      { center: [103.7, 1.33] as const, radiusM: 5_000 },
    ];
    expect(PARK_AREA_COUNT).toBe(originalParkFeatures.length);
    for (const filter of filters) {
      expect(countParkAreas(data, filter)).toBe(
        featuresTouchingRadius(originalParkFeatures, filter).length,
      );
    }
  });

  test("every park area still has a finite size", () => {
    for (const feature of parks.features) {
      if (feature.properties.kind !== "park") continue;
      const hectares = areaHectares(feature.geometry);
      expect(Number.isFinite(hectares)).toBe(true);
      expect(hectares).toBeGreaterThanOrEqual(0);
    }
  });
});
