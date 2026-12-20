/** tear property tests: shareable view links survive build → parse → build. */
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { GEO_FILTER_MAX_RADIUS_M, GEO_FILTER_MIN_RADIUS_M } from "@/lib/geo-filter";
import { LAYERS, type SensorKey } from "@/lib/layers";
import { buildViewLinkUrl, parseViewLinkParams, type SharedViewState } from "@/lib/view-link";

// Edge-heavy coordinates: bounds, zero, and values that need rounding.
const coord = (limit: number) =>
  gen.oneOf(
    gen.int({ min: -limit, max: limit }),
    // Micro-degrees, so most values need rounding to 5 decimals.
    gen.int({ min: -limit * 1e6, max: limit * 1e6 }).map((n) => n / 1e6),
    gen.constantFrom(limit, -limit, 0, 1.000005, -1.000005, 0.000004, limit - 0.000004),
  );

const state = gen.record({
  camera: gen.option(
    gen.record({
      lat: coord(90),
      lng: coord(180),
      zoom: gen.oneOf(gen.int({ min: -2, max: 25 }), gen.int({ min: -2000, max: 25000 }).map((n) => n / 1000)),
    }),
  ),
  layers: gen.option(gen.array(gen.bool(), { minLength: LAYERS.length, maxLength: LAYERS.length })),
  geoFilter: gen.option(
    gen.record({
      lng: coord(180),
      lat: coord(90),
      radiusM: gen.oneOf(gen.int({ min: 0, max: 6000 }), gen.constantFrom(249.5, 250, 4999.5, 5000)),
    }),
  ),
  // No filter can be stated (`null`, encoded as r=none since upstream 9385d0a)
  // or left out (`undefined`, an old-style link that keeps the saved filter).
  filterOmitted: gen.bool(),
  mapFocus: gen.bool(),
});

type Drawn = {
  camera: { lat: number; lng: number; zoom: number } | null;
  layers: boolean[] | null;
  geoFilter: { lng: number; lat: number; radiusM: number } | null;
  filterOmitted: boolean;
  mapFocus: boolean;
};

function toShared(s: Drawn): SharedViewState {
  const layers = s.layers;
  return {
    camera: s.camera,
    sensorVisibility: layers
      ? (Object.fromEntries(LAYERS.map((l, i) => [l.key, layers[i]])) as Record<SensorKey, boolean>)
      : undefined,
    geoFilter: s.geoFilter
      ? { center: [s.geoFilter.lng, s.geoFilter.lat] as const, radiusM: s.geoFilter.radiusM }
      : s.filterOmitted
        ? undefined
        : null,
    mapFocus: s.mapFocus,
  };
}

const BASE = "https://argus.example/dash";

propTest(
  "view link: parse(build(state)) keeps every field and rebuilding is stable",
  property(state, (raw) => {
    const shared = toShared(raw);
    const url = buildViewLinkUrl(BASE, shared);
    const query = url.includes("?") ? url.slice(url.indexOf("?")) : "";
    const parsed = parseViewLinkParams(query);

    expect(buildViewLinkUrl(BASE, parsed), "rebuild-stable").toBe(url);

    if (shared.camera) {
      expect(parsed.camera, "camera-kept").toBeDefined();
      expect(Math.abs(parsed.camera!.lat - shared.camera.lat), "lat-close").toBeLessThanOrEqual(5.0001e-6);
      expect(Math.abs(parsed.camera!.lng - shared.camera.lng), "lng-close").toBeLessThanOrEqual(5.0001e-6);
      const z = Math.min(22, Math.max(0, shared.camera.zoom));
      expect(Math.abs(parsed.camera!.zoom - z), "zoom-close").toBeLessThanOrEqual(0.0050001);
    } else {
      expect(parsed.camera, "no-camera").toBeUndefined();
    }

    if (shared.sensorVisibility) {
      expect(parsed.sensorVisibility, "layers-kept").toEqual(shared.sensorVisibility);
    } else {
      expect(parsed.sensorVisibility, "no-layers").toBeUndefined();
    }

    if (shared.geoFilter) {
      const g = parsed.geoFilter;
      expect(g, "filter-kept").toBeDefined();
      expect(Math.abs(g!.center[0] - shared.geoFilter.center[0]), "filter-lng-close").toBeLessThanOrEqual(5.0001e-6);
      expect(Math.abs(g!.center[1] - shared.geoFilter.center[1]), "filter-lat-close").toBeLessThanOrEqual(5.0001e-6);
      expect(g!.radiusM, "radius-in-range").toBeGreaterThanOrEqual(GEO_FILTER_MIN_RADIUS_M);
      expect(g!.radiusM, "radius-in-range").toBeLessThanOrEqual(GEO_FILTER_MAX_RADIUS_M);
      const clamped = Math.min(GEO_FILTER_MAX_RADIUS_M, Math.max(GEO_FILTER_MIN_RADIUS_M, shared.geoFilter.radiusM));
      expect(Math.abs(g!.radiusM - clamped), "radius-close").toBeLessThanOrEqual(0.5);
    } else {
      // 9385d0a: an explicit null clears the recipient's saved filter; an
      // omitted filter keeps the historical meaning (leave it untouched).
      if (shared.geoFilter === null) expect(parsed.geoFilter, "explicit-no-filter").toBeNull();
      else expect(parsed.geoFilter, "no-filter").toBeUndefined();
    }

    expect(parsed.mapFocus === true, "focus-kept").toBe(shared.mapFocus === true);
  }),
);
