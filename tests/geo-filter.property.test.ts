/** tear property tests for radius filtering and clipping. */
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import {
  clipGeometryToRadius,
  distanceM,
  formatRadius,
  geometryTouchesRadius,
  GEO_FILTER_MAX_RADIUS_M,
  GEO_FILTER_MIN_RADIUS_M,
  type GeoFilter,
} from "@/lib/geo-filter";

type LngLat = [number, number];
const CENTER: LngLat = [103.82, 1.35];

const filterGen = gen
  .tuple(gen.int({ min: 1, max: 20 }), gen.int({ min: -5, max: 5 }), gen.int({ min: -5, max: 5 }))
  .map(([steps, dx, dy]): GeoFilter => ({
    center: [CENTER[0] + dx * 0.001, CENTER[1] + dy * 0.001],
    radiusM: steps * 250,
  }));
// Points on a ~111 m grid around the centre, so lines cross the circle often.
const point = gen
  .tuple(gen.int({ min: -50, max: 50 }), gen.int({ min: -50, max: 50 }))
  .map(([x, y]): LngLat => [CENTER[0] + x * 0.001, CENTER[1] + y * 0.001]);
const line = gen.array(point, { minLength: 2, maxLength: 5 });

const SLACK_M = 1e-6;

propTest(
  "clipGeometryToRadius(line): every output vertex is inside, and clip is empty iff the line misses",
  property(filterGen, line, (filter, coords) => {
    const geometry = { type: "LineString" as const, coordinates: coords };
    const touches = geometryTouchesRadius(filter, geometry);
    const clipped = clipGeometryToRadius(filter, geometry);
    const pieces: LngLat[][] = !clipped
      ? []
      : clipped.type === "LineString"
        ? [clipped.coordinates as LngLat[]]
        : (clipped.coordinates as LngLat[][]);
    for (const piece of pieces) {
      expect(piece.length, "piece-has-two-points").toBeGreaterThanOrEqual(2);
      for (const p of piece) {
        expect(distanceM(filter.center, p), "clipped-inside").toBeLessThanOrEqual(filter.radiusM * (1 + 1e-9) + SLACK_M);
      }
    }
    // Endpoints already inside the circle must survive clipping unchanged.
    for (const p of coords) {
      if (distanceM(filter.center, p) < filter.radiusM - 1) {
        const kept = pieces.some((piece) => piece.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-9));
        expect(kept, "inside-vertex-kept").toBe(true);
      }
    }
    expect(clipped !== null, "clip-iff-touches").toBe(touches);
  }),
);

propTest(
  "clipGeometryToRadius(polygon): output stays inside the radius",
  property(filterGen, gen.array(point, { minLength: 3, maxLength: 6 }), (filter, ring) => {
    const closed = [...ring, ring[0]];
    const clipped = clipGeometryToRadius(filter, { type: "Polygon", coordinates: [closed] });
    if (!clipped) return;
    for (const r of clipped.coordinates as LngLat[][]) {
      for (const p of r) {
        expect(distanceM(filter.center, p), "polygon-clipped-inside").toBeLessThanOrEqual(filter.radiusM * (1 + 1e-9) + SLACK_M);
      }
    }
  }),
);

propTest(
  "formatRadius: reads back as the radius",
  property(gen.int({ min: GEO_FILTER_MIN_RADIUS_M, max: GEO_FILTER_MAX_RADIUS_M }), (radius) => {
    const text = formatRadius(radius);
    const match = /^(\d+(?:\.\d+)?) (km|m)$/.exec(text);
    expect(match, "format-shape").not.toBeNull();
    const metres = Number(match![1]) * (match![2] === "km" ? 1000 : 1);
    // 5 m is the 2-decimal km rounding; the slack absorbs float error ("4.03" * 1000).
    expect(Math.abs(metres - radius), "reads-back").toBeLessThanOrEqual(5 + 1e-6);
  }),
);

/**
 * Trailing zeros and a dangling decimal point are stripped. Pinned: 2995 is
 * the minimal case found before the fix (it rendered "3.0 km"). Radii off the
 * 250 m step are reachable via share links and stored prefs, which clamp but
 * never snap.
 */
propTest(
  "formatRadius: never ends in a zero decimal or a dangling point",
  property(gen.int({ min: GEO_FILTER_MIN_RADIUS_M, max: GEO_FILTER_MAX_RADIUS_M }), (radius) => {
    const text = formatRadius(radius);
    expect(/\.\d*0 /.test(text), "no-trailing-zero-decimal").toBe(false);
    expect(/\. /.test(text), "no-dangling-point").toBe(false);
  }).example([2995]),
);
