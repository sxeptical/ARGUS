import { describe, expect, test } from "bun:test";
import type { ForecastAreaGeometry } from "@/lib/data/forecast-areas-geometry";
import type { GeoFilter } from "@/lib/geo-filter";
import {
  buildRainMapData,
  filterAreaNamesByGeoFilter,
  minimapAreaStatusLabel,
  minimapDotOpacities,
  quietRainSummary,
  radiusGatedTone,
  radiusGeometryStatusText,
  rainRadiusGeometryState,
} from "@/lib/rain-map";
import type { RainOutlook, WeatherAlerts } from "@/types";

const EMPTY_STORMS: WeatherAlerts = { rain: null, lightning: null };
const EMPTY_OUTLOOK: RainOutlook = { nextTwoHours: null, periods: [] };
const DRY_RAIN = {
  observedAt: "2026-01-01T00:00:00Z",
  stationCount: 10,
  rainingStations: 0,
  peakMm: 0,
  maxMm: 0,
  heavyAreas: [],
  rainingAreas: [],
};
const QUIET_LIGHTNING = {
  strikes: 0,
  groundStrikes: 0,
  lastStrikeAt: null,
  areas: [],
};

describe("rain map availability", () => {
  test("tracks each feed independently", () => {
    expect(buildRainMapData("now", EMPTY_STORMS, EMPTY_OUTLOOK).available).toEqual({
      rain: false,
      lightning: false,
      outlook: false,
    });
    expect(
      buildRainMapData("now", { rain: null, lightning: QUIET_LIGHTNING }, EMPTY_OUTLOOK).available,
    ).toEqual({ rain: false, lightning: true, outlook: false });
    expect(
      buildRainMapData("now", { rain: DRY_RAIN, lightning: null }, EMPTY_OUTLOOK).available,
    ).toEqual({ rain: true, lightning: false, outlook: false });
  });

  test("a complete current feed with no rain is available and clear", () => {
    const result = buildRainMapData(
      "now",
      { rain: DRY_RAIN, lightning: QUIET_LIGHTNING },
      EMPTY_OUTLOOK,
    );
    expect(result.available).toEqual({ rain: true, lightning: true, outlook: false });
    expect(result.active).toEqual([]);
  });

  test("tracks the two-hour outlook independently of the current feeds", () => {
    expect(buildRainMapData("2h", EMPTY_STORMS, EMPTY_OUTLOOK).available).toEqual({
      rain: false,
      lightning: false,
      outlook: false,
    });
    const outlook: RainOutlook = {
      nextTwoHours: { validFrom: null, validTo: null, areaCount: 47, rain: [] },
      periods: [],
    };
    const result = buildRainMapData("2h", EMPTY_STORMS, outlook);
    expect(result.available).toEqual({ rain: false, lightning: false, outlook: true });
    expect(result.active).toEqual([]);
  });
});

// Bedok's label point is 1.321, 103.924. This polygon crosses a 1 km radius
// centred at 103.945, 1.321 (its east edge is ~550 m away) while the label
// point itself is ~2.3 km from that centre.
const BEDOK_POLYGON: ForecastAreaGeometry = {
  type: "Polygon",
  coordinates: [
    [
      [103.9, 1.31],
      [103.95, 1.31],
      [103.95, 1.33],
      [103.9, 1.33],
      [103.9, 1.31],
    ],
  ],
};
const RADIUS_NEAR_BEDOK_EDGE: GeoFilter = { center: [103.945, 1.321], radiusM: 1_000 };
const READY_BEDOK_GEOMETRY = {
  status: "ready" as const,
  map: new Map([["bedok", BEDOK_POLYGON]]),
};
const LOADING_GEOMETRY = { status: "loading" as const, map: null };
const ERROR_GEOMETRY = { status: "error" as const, map: null };
const RAINING_BEDOK: WeatherAlerts = {
  rain: { ...DRY_RAIN, rainingAreas: ["Bedok"], rainingStations: 1, maxMm: 2 },
  lightning: QUIET_LIGHTNING,
};

describe("rain radius before forecast geometry loads", () => {
  test("gates only the radius case on geometry status", () => {
    expect(rainRadiusGeometryState(RADIUS_NEAR_BEDOK_EDGE, "idle")).toBe("loading");
    expect(rainRadiusGeometryState(RADIUS_NEAR_BEDOK_EDGE, "loading")).toBe("loading");
    expect(rainRadiusGeometryState(RADIUS_NEAR_BEDOK_EDGE, "error")).toBe("unavailable");
    expect(rainRadiusGeometryState(RADIUS_NEAR_BEDOK_EDGE, "ready")).toBe("ready");
    expect(rainRadiusGeometryState(null, "error")).toBeNull();
    expect(radiusGeometryStatusText("loading")).toBe("Loading rain areas…");
    expect(radiusGeometryStatusText("unavailable")).toBe("Rain unavailable for radius");
    expect(radiusGeometryStatusText("ready")).toBeNull();
    expect(radiusGeometryStatusText(null)).toBeNull();
  });

  test("does not claim a count, active set, or outside radius while geometry loads", () => {
    const result = buildRainMapData(
      "now",
      RAINING_BEDOK,
      EMPTY_OUTLOOK,
      RADIUS_NEAR_BEDOK_EDGE,
      LOADING_GEOMETRY,
    );
    expect(result.radiusGeometry).toBe("loading");
    expect(result.inRadiusCount).toBeNull();
    expect(result.active).toEqual([]);
    const bedok = result.dots.find((dot) => dot.name === "Bedok");
    expect(bedok).toMatchObject({ inRadius: null, active: null });
    expect(
      minimapAreaStatusLabel(bedok!, "now", { rain: true, lightning: true, outlook: true }, "loading"),
    ).toBe("Loading rain areas…");
  });

  test("says rain is unavailable for the radius when geometry failed", () => {
    const result = buildRainMapData(
      "now",
      RAINING_BEDOK,
      EMPTY_OUTLOOK,
      RADIUS_NEAR_BEDOK_EDGE,
      ERROR_GEOMETRY,
    );
    expect(result.radiusGeometry).toBe("unavailable");
    expect(result.inRadiusCount).toBeNull();
    expect(result.active).toEqual([]);
    const bedok = result.dots.find((dot) => dot.name === "Bedok");
    expect(bedok).toMatchObject({ inRadius: null, active: null });
    expect(
      minimapAreaStatusLabel(
        bedok!,
        "now",
        { rain: true, lightning: true, outlook: true },
        "unavailable",
      ),
    ).toBe("Rain unavailable for radius");
  });

  test("matches master polygon results once geometry is ready", () => {
    const result = buildRainMapData(
      "now",
      RAINING_BEDOK,
      EMPTY_OUTLOOK,
      RADIUS_NEAR_BEDOK_EDGE,
      READY_BEDOK_GEOMETRY,
    );
    expect(result.radiusGeometry).toBe("ready");
    expect(result.inRadiusCount).toBe(1);
    expect(result.active.map((area) => area.name)).toEqual(["Bedok"]);
    expect(result.dots.find((dot) => dot.name === "Bedok")).toMatchObject({
      inRadius: true,
      active: { name: "Bedok", label: "Raining" },
    });
    expect(
      filterAreaNamesByGeoFilter(["Bedok"], RADIUS_NEAR_BEDOK_EDGE, READY_BEDOK_GEOMETRY.map),
    ).toEqual(["Bedok"]);
  });

  test("without a radius, unloaded geometry changes nothing", () => {
    const result = buildRainMapData(
      "now",
      RAINING_BEDOK,
      EMPTY_OUTLOOK,
      null,
      LOADING_GEOMETRY,
    );
    expect(result.radiusGeometry).toBeNull();
    expect(result.inRadiusCount).toBe(47);
    expect(result.active.map((area) => area.name)).toEqual(["Bedok"]);
    expect(result.dots.find((dot) => dot.name === "Bedok")).toMatchObject({
      inRadius: true,
      active: { name: "Bedok", label: "Raining" },
    });
  });
});

describe("tones and dots while radius results are gated by missing geometry", () => {
  test("radius-scoped tones stay neutral while gated and pass through otherwise", () => {
    expect(radiusGatedTone("success", "loading")).toBe("muted");
    expect(radiusGatedTone("warning", "loading")).toBe("muted");
    expect(radiusGatedTone("danger", "unavailable")).toBe("muted");
    expect(radiusGatedTone("warning", "ready")).toBe("warning");
    expect(radiusGatedTone("success", null)).toBe("success");
    expect(radiusGatedTone("danger", null)).toBe("danger");
    expect(radiusGatedTone("muted", "loading")).toBe("muted");
  });

  test("a dot with unknown radius membership is dimmed like an outside-radius dot", () => {
    expect(minimapDotOpacities({ inRadius: null, active: null }, false)).toEqual({
      fillOpacity: 0.35,
      strokeOpacity: 0.35,
    });
    expect(minimapDotOpacities({ inRadius: null, active: null }, true)).toEqual({
      fillOpacity: 0.35,
      strokeOpacity: 1,
    });
    expect(minimapDotOpacities({ inRadius: false, active: null }, false)).toEqual({
      fillOpacity: 0.35,
      strokeOpacity: 0.35,
    });
  });

  test("known-radius dots keep their existing opacities", () => {
    expect(minimapDotOpacities({ inRadius: true, active: null }, false)).toEqual({
      fillOpacity: 1,
      strokeOpacity: 1,
    });
    const dangerDot = {
      inRadius: true,
      active: { name: "Bedok", lat: 1.321, lng: 103.924, tone: "danger" as const, label: "Lightning", lightning: true },
    };
    expect(minimapDotOpacities(dangerDot, false)).toEqual({ fillOpacity: 0.34, strokeOpacity: 1 });
    const infoDot = {
      inRadius: true,
      active: { name: "Bedok", lat: 1.321, lng: 103.924, tone: "info" as const, label: "Raining", lightning: false },
    };
    expect(minimapDotOpacities(infoDot, false)).toEqual({ fillOpacity: 0.26, strokeOpacity: 1 });
  });
});

describe("minimap area label when a feed is missing", () => {
  const allAvailable = { rain: true, lightning: true, outlook: true };
  const quietDot = { inRadius: true, active: null };

  test("a missing now feed reads Unavailable, never Dry", () => {
    expect(minimapAreaStatusLabel(quietDot, "now", { ...allAvailable, rain: false }, null)).toBe(
      "Unavailable",
    );
    expect(
      minimapAreaStatusLabel(quietDot, "now", { ...allAvailable, lightning: false }, null),
    ).toBe("Unavailable");
    expect(
      minimapAreaStatusLabel(quietDot, "now", { rain: false, lightning: false, outlook: true }, null),
    ).toBe("Unavailable");
  });

  test("a complete now feed with no activity is Dry", () => {
    expect(minimapAreaStatusLabel(quietDot, "now", allAvailable, null)).toBe("Dry");
  });

  test("a missing 2h outlook reads Unavailable, a present one can be Dry", () => {
    expect(minimapAreaStatusLabel(quietDot, "2h", { ...allAvailable, outlook: false }, null)).toBe(
      "Unavailable",
    );
    expect(minimapAreaStatusLabel(quietDot, "2h", allAvailable, null)).toBe("Dry");
    // The current feeds do not decide the 2h window.
    expect(
      minimapAreaStatusLabel(quietDot, "2h", { rain: false, lightning: false, outlook: true }, null),
    ).toBe("Dry");
  });

  test("known activity and outside-radius still win over a missing feed", () => {
    const activeDot = {
      inRadius: true,
      active: { name: "Bedok", lat: 1.321, lng: 103.924, tone: "warning" as const, label: "Lightning", lightning: true },
    };
    expect(minimapAreaStatusLabel(activeDot, "now", { ...allAvailable, rain: false }, null)).toBe(
      "Lightning",
    );
    expect(
      minimapAreaStatusLabel(
        { inRadius: false, active: null },
        "now",
        { ...allAvailable, rain: false },
        null,
      ),
    ).toBe("Outside radius");
  });
});

describe("rain row when nothing is active", () => {
  const all = { rain: true, lightning: true, outlook: true };

  test("says Dry when every feed is present", () => {
    expect(quietRainSummary(all)).toBe("Dry");
  });

  test("keeps a valid dry 2-hour outlook when both current feeds are missing", () => {
    expect(quietRainSummary({ rain: false, lightning: false, outlook: true })).toBe(
      "2h dry · rain & lightning unavailable",
    );
  });

  test("names only the missing feeds and never calls missing rain dry", () => {
    expect(quietRainSummary({ ...all, rain: false })).toBe("No lightning · rain unavailable");
    expect(quietRainSummary({ ...all, lightning: false })).toBe("Dry · lightning unavailable");
    expect(quietRainSummary({ ...all, outlook: false })).toBe("Dry · 2h unavailable");
  });

  test("says Unavailable only when every feed is missing", () => {
    expect(quietRainSummary({ rain: false, lightning: false, outlook: false })).toBe("Unavailable");
  });
});
