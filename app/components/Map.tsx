import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useForecastGeometry } from "@/app/hooks/use-forecast-geometry";
// MapLibre v6 is ESM-only and requires a namespace import.
import * as maplibregl from "maplibre-gl";
import { setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

// Serve the worker directly because bundlers can miss its shared chunk.
// scripts/copy-maplibre-worker.mjs copies it here via predev/prebuild.
setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
import type { MrtRouteSegment } from "@/lib/mrt-routing";
import { EMPTY_MRT_ROUTE_SEGMENTS, type MapSearchTarget } from "@/app/components/map-types";
import { MRT_DISPLAY_LINE_STATIONS } from "@/lib/mrt-network";
import {
  buildBusRouteGeoJson,
  buildBusRouteStopsGeoJson,
  buildRouteGeoJson,
  resolveBusRouteDrawPath,
  resolveRemainingRouteStops,
  routeStationKeys,
  EMPTY_BUS_ROUTE_GEOJSON,
  EMPTY_BUS_ROUTE_STOPS_GEOJSON,
  type BusRouteOverlay,
  type MRTStationGeoJson,
} from "@/lib/map-geometry";
import {
  buildGeoFilterCircleGeoJson,
  buildGeoFilterMaskGeoJson,
  clipGeometryToRadius,
  clipLineToRadius,
  distanceM,
  featuresTouchingRadius,
  withinRadius,
  type GeoFilter,
} from "@/lib/geo-filter";
import mrtLinesData from "@/public/mrt-lines.json";
import {
  buildBusStopGeoJson,
  buildCameraGeoJson,
  buildFlightGeoJson,
  MRT_STATION_GEOJSON,
} from "@/lib/map-features";
import {
  carparkTone,
  evChargerTone,
  describeCarpark,
  describeEvCharger,
  type PopupLine,
} from "@/lib/mobility";
import { describeSpeedBand, speedBandTone } from "@/lib/traffic";
import {
  AMENITY_LAYERS,
  visiblePlaces,
  type AmenityFilters,
  type AmenityLayer,
} from "@/lib/amenity-layers";
import { amenityDisplayPoint } from "@/lib/amenity-index";
import { getAmenityPlace, getAmenityPlaces, getAmenitySnapshot, subscribeAmenities } from "@/lib/amenity-data";
import { type ParksData } from "@/lib/data/parks";
import { getForecastAreaGeometryMap } from "@/lib/data/forecast-areas-geometry";
import { describeParkFeature, PARK_KIND_TITLE } from "@/lib/parks";
import { photosForPark } from "@/lib/park-photos";
import { LAYER_BY_KEY, type SensorKey } from "@/lib/layers";
import { mapStyleUrl } from "@/lib/map-style";
import {
  createAppliedSearchTargetTracker,
  createMapLifecycleController,
} from "@/lib/map-lifecycle";
import { DEFAULT_MAP_CAMERA, type MapCameraView } from "@/lib/view-link";
import type { Theme } from "@/lib/theme";
import { heatStressAdvisory } from "@/lib/environment";
import type {
  AirRegionKey,
  BusStop,
  CarparkAvailability,
  EvChargingLocation,
  FlightState,
  HeatStressStation,
  MRTGeoJson,
  AirQualityOverlay,
  RainOverlay,
  TrafficCamera,
  TrafficIncident,
  TrafficSpeedBand,
  AmenityType,
  ParkFeatureKind,
  ParksGeoJson,
  WindStation,
} from "@/types";

export type { BusRouteOverlay };

type MapProps = {
  busStops: BusStop[];
  /**
   * Every known bus stop, used to resolve clicks on bus-route stops that may
   * sit outside the radius filter. Defaults to `busStops`.
   */
  allBusStops?: BusStop[];
  cameras: TrafficCamera[];
  flights: FlightState[];
  incidents: TrafficIncident[];
  trafficSpeeds?: TrafficSpeedBand[];
  carparks: CarparkAvailability[];
  evChargers: EvChargingLocation[];
  heatStress?: HeatStressStation[];
  wind?: WindStation[];
  taxiCoordinates?: Array<[number, number]>;
  airQualityOverlay?: AirQualityOverlay | null;
  rainOverlay?: RainOverlay | null;
  /** Display names of MRT lines currently flagged as disrupted by LTA. */
  disruptedMrtLines?: ReadonlyArray<string>;
  /** Visual theme; light swaps the basemap and overlay palette. */
  theme?: Theme;
  /** On/off state per map layer; keys are defined in the layer registry. */
  sensorVisibility: Record<SensorKey, boolean>;
  /** Sub-filter selections (gym brands, school levels, ...) per amenity. */
  amenityFilters?: AmenityFilters;
  /** Park geometry bundle, or null while it is still loading. */
  parks?: ParksData | null;
  searchTarget?: MapSearchTarget | null;
  initialCamera?: MapCameraView | null;
  onCameraChange?: (camera: MapCameraView) => void;
  onStopClick: (stop: BusStop) => void;
  onCameraClick: (camera: TrafficCamera) => void;
  onFlightClick: (flight: FlightState) => void;
  onMrtStationClick?: (stationName: string) => void;
  onParkClick: (feature: { kind: ParkFeatureKind; name: string; park?: string; type?: string; cycle?: boolean }) => void;
  /** Opens the clicked amenity in the focus dialog. */
  onAmenityClick?: (target: { type: AmenityType; id: string }) => void;
  mrtRouteSegments?: MrtRouteSegment[];
  busRouteOverlay?: BusRouteOverlay | null;
  /** Active radius filter, drawn as a circle; scopes MRT stations and parks. */
  geoFilter?: GeoFilter | null;
  /** While true, the next map click sets the radius filter centre. */
  geoFilterPicking?: boolean;
  onGeoFilterPick?: (center: [number, number]) => void;
};

// Mirror the CSS design tokens in MapLibre-compatible colors, per theme.
// The dark palette matches the `:root` tokens; the light palette matches the
// `:root[data-theme="light"]` overrides in app/globals.css.
const DARK_MAP_COLORS = {
  paper: "#0a0a0a",
  ink: "#f2f2f2",
  muted: "#8f8f8f",
  success: "#67d391",
  danger: "#ef7373",
  warning: "#e3b341",
  info: "#73b9d9",
  bus: "#54ffae",
  park: "#73d99a",
  parkConnector: "#8ff0b0",
  trail: "#d2f5de",
  carpark: "#8a9cf5",
  ev: "#4fd6e6",
  taxi: "#f0c84b",
  heat: "#f07a4b",
  wind: "#6ad3e6",
  geoFilter: "#73b9d9",
} as const;

type MapColors = { [K in keyof typeof DARK_MAP_COLORS]: string };

const LIGHT_MAP_COLORS: MapColors = {
  paper: "#fbfaf7",
  ink: "#2a2925",
  muted: "#8a8780",
  success: "#2f9e63",
  danger: "#d15252",
  warning: "#a87d1c",
  info: "#4d80a8",
  bus: "#14a06d",
  park: "#4d9e70",
  parkConnector: "#5cb482",
  trail: "#3f7d52",
  carpark: "#5c6bc0",
  ev: "#1c9aa8",
  taxi: "#b58b16",
  heat: "#c44d1d",
  wind: "#237e91",
  geoFilter: "#4d80a8",
};

const getMapColors = (theme: Theme): MapColors =>
  theme === "light" ? LIGHT_MAP_COLORS : DARK_MAP_COLORS;

/** Basemap style per theme; both are served by OpenFreeMap. */
const getMapStyleUrl = (theme: Theme) => mapStyleUrl(theme);

/**
 * Resting bus-stop opacity. Thousands of stops glow softly on the dark
 * basemap but read as solid blotches on a light one, so they recede there.
 */
const getBusStopOpacity = (theme: Theme) => (theme === "light" ? 0.5 : 0.88);

/** The user's camera, captured on unmount; the next mount restores it. */
type MapCamera = {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
};
let carriedCamera: MapCamera | null = null;
/** Search targets already honoured, tracked per map instance; see lib/map-lifecycle. */
const appliedSearchTargets = createAppliedSearchTargetTracker<MapSearchTarget>();
/** Last bus-route overlay framed, shared across theme remounts. */
let lastFittedBusRouteKey: string | null = null;

const NO_AMENITY_FILTERS: AmenityFilters = {};

const EMPTY_FEATURE_COLLECTION = { type: "FeatureCollection" as const, features: [] };

/**
 * One amenity's points, after its sub-filter and the radius filter. The radius
 * test uses the true coordinates, then each feature moves to its registry
 * display position so co-located markers do not hide each other. Hit-testing
 * follows that display geometry; popups and selection still read the record.
 */
const buildAmenityGeoJson = (amenity: AmenityLayer, filters: AmenityFilters, geoFilter: GeoFilter | null = null) => ({
  type: "FeatureCollection" as const,
  features: withinRadius([...visiblePlaces(amenity, filters)], geoFilter, (place) => [place.lng, place.lat]).map((place) => {
    const display = amenityDisplayPoint(amenity.type, place);
    return {
      type: "Feature" as const,
      properties: { id: place.id, name: place.name, muted: amenity.muted?.(place) ?? false },
      geometry: { type: "Point" as const, coordinates: [display.lng, display.lat] },
    };
  }),
});

// Carpark/EV points keep their layer colour while available, so the two
// layers stay distinguishable; only low/full/unknown points change colour.
const availabilityColorExpr = (
  layerColor: string,
  colors: MapColors,
): maplibregl.ExpressionSpecification => [
  "match",
  ["get", "tone"],
  "success",
  layerColor,
  "warning",
  colors.warning,
  "danger",
  colors.danger,
  colors.muted,
];

/** Increase basemap contrast without changing overlay colors. */
function improveDarkBasemapContrast(map: maplibregl.Map): void {
  for (const layer of map.getStyle().layers ?? []) {
    const id = layer.id.toLowerCase();
    try {
      switch (layer.type) {
        case "background":
          map.setPaintProperty(layer.id, "background-color", "#101316");
          break;
        case "fill": {
          const color = id.includes("water")
            ? "#102b3d"
            : id.includes("park") ||
                id.includes("wood") ||
                id.includes("landcover")
              ? "#19291f"
              : id.includes("building")
                ? "#292d31"
                : "#1b1f22";
          map.setPaintProperty(layer.id, "fill-color", color);
          map.setPaintProperty(layer.id, "fill-outline-color", "#30363b");
          break;
        }
        case "line": {
          const color =
            id.includes("road") || id.includes("highway")
              ? "#596169"
              : id.includes("water")
                ? "#24506a"
                : id.includes("boundary")
                  ? "#4b5563"
                  : "#41484f";
          map.setPaintProperty(layer.id, "line-color", color);
          break;
        }
        case "symbol":
          map.setPaintProperty(layer.id, "text-color", "#aeb6bf");
          map.setPaintProperty(layer.id, "text-halo-color", "#101316");
          map.setPaintProperty(layer.id, "text-halo-width", 1);
          break;
        case "raster":
          map.setPaintProperty(layer.id, "raster-saturation", -0.7);
          map.setPaintProperty(layer.id, "raster-brightness-max", 0.55);
          break;
      }
    } catch {
      // Some third-party layers use expressions that cannot be replaced by
      // every paint property. Keep the provider default for those layers.
    }
  }
}

/**
 * Warm up OpenFreeMap's positron style to match the light UI tokens. Stock
 * positron is cool grey with mid-grey water and black place labels, which
 * fights the overlays; this keeps land near-white, gives water and parks a
 * faint tint, and drops labels to a muted ink so data stays in front.
 */
function softenLightBasemap(map: maplibregl.Map): void {
  for (const layer of map.getStyle().layers ?? []) {
    const id = layer.id.toLowerCase();
    try {
      switch (layer.type) {
        case "background":
          map.setPaintProperty(layer.id, "background-color", "#f3f1ec");
          break;
        case "fill": {
          const color = id.includes("water")
            ? "#d3e2ea"
            : id.includes("park") || id.includes("wood")
              ? "#e1e9da"
              : id.includes("building")
                ? "#e6e3dc"
                : id.includes("residential")
                  ? "#eeebe5"
                  : "#ebe8e2";
          map.setPaintProperty(layer.id, "fill-color", color);
          if (id.includes("building")) {
            map.setPaintProperty(layer.id, "fill-outline-color", "#d9d5cc");
          }
          break;
        }
        case "line": {
          const color = id.includes("water")
            ? "#bcd2de"
            : id.includes("casing")
              ? "#dcd8cf"
              : id.includes("highway") || id.includes("road") || id.includes("aeroway")
                ? id.includes("path")
                  ? "#e2ded6"
                  : "#ffffff"
                : id.includes("rail")
                  ? "#d0ccc3"
                  : id.includes("boundary")
                    ? "#bdb8ae"
                    : "#d6d2c9";
          map.setPaintProperty(layer.id, "line-color", color);
          break;
        }
        case "symbol": {
          const color = id.includes("water")
            ? "#7593a5"
            : id.includes("city") || id.includes("country")
              ? "#55524b"
              : "#7a766e";
          map.setPaintProperty(layer.id, "text-color", color);
          map.setPaintProperty(layer.id, "text-halo-color", "#f7f6f2");
          map.setPaintProperty(layer.id, "text-halo-width", 1.2);
          break;
        }
      }
    } catch {
      // Same as the dark pass: keep the provider default where a paint
      // property cannot be replaced.
    }
  }
}

const MRT_LINES = mrtLinesData as MRTGeoJson;
const EMPTY_DISRUPTED_MRT_LINES: ReadonlyArray<string> = [];
const ROUTE_FOCUS_SCRIM_OPACITY = 0.72;
// Mirrors routeStationKeys in lib/map-geometry.
const ROUTE_STATION_KEY: maplibregl.ExpressionSpecification = ["concat", ["get", "line"], "|", ["get", "name"]];

const AIR_REGION_CENTERS: ReadonlyArray<{
  key: AirRegionKey;
  label: string;
  lng: number;
  lat: number;
}> = [
  { key: "north", label: "NORTH", lng: 103.82, lat: 1.41803 },
  { key: "south", label: "SOUTH", lng: 103.82, lat: 1.29587 },
  { key: "east", label: "EAST", lng: 103.94, lat: 1.35735 },
  { key: "west", label: "WEST", lng: 103.7, lat: 1.35735 },
  { key: "central", label: "CENTRAL", lng: 103.82, lat: 1.35735 },
];

function buildAirQualityGeoJson(
  overlay: AirQualityOverlay | null | undefined,
) {
  if (!overlay) {
    return { type: "FeatureCollection" as const, features: [] };
  }
  return {
    type: "FeatureCollection" as const,
    features: AIR_REGION_CENTERS.flatMap(({ key, label, lng, lat }) => {
      const { value, tone } = overlay[key];
      if (value === null || !Number.isFinite(value)) return [];
      return [
        {
          type: "Feature" as const,
          properties: {
            region: key,
            value,
            tone,
            label: `${label}\n${value}`,
          },
          geometry: {
            type: "Point" as const,
            coordinates: [lng, lat],
          },
        },
      ];
    }),
  };
}

function ringCentroidPoint(ring: ReadonlyArray<ReadonlyArray<number>>): [number, number] {
  if (ring.length === 0) return [0, 0];
  let sumLng = 0;
  let sumLat = 0;
  for (const [lng, lat] of ring) {
    sumLng += lng;
    sumLat += lat;
  }
  return [sumLng / ring.length, sumLat / ring.length];
}

function largestOuterRing(
  geometry: ReturnType<typeof clipGeometryToRadius>,
): ReadonlyArray<ReadonlyArray<number>> | null {
  if (!geometry) return null;
  if (geometry.type === "Polygon") {
    const coords = geometry.coordinates as ReadonlyArray<ReadonlyArray<ReadonlyArray<number>>>;
    return coords[0] ?? null;
  }
  if (geometry.type === "MultiPolygon") {
    const polys = geometry.coordinates as ReadonlyArray<
      ReadonlyArray<ReadonlyArray<ReadonlyArray<number>>>
    >;
    let best: ReadonlyArray<ReadonlyArray<number>> | null = null;
    for (const poly of polys) {
      const outer = poly[0];
      if (outer && (!best || outer.length > best.length)) best = outer;
    }
    return best;
  }
  return null;
}

function buildRainPatchesGeoJson(
  overlay: RainOverlay | null | undefined,
  geoFilter: GeoFilter | null = null,
) {
  if (!overlay || overlay.areas.length === 0) {
    return { type: "FeatureCollection" as const, features: [] };
  }
  return {
    type: "FeatureCollection" as const,
    features: overlay.areas.flatMap((area) => {
      const geometry = getForecastAreaGeometryMap()?.get(area.name.toLowerCase());
      if (!geometry) return [];
      const resolved = geoFilter ? clipGeometryToRadius(geoFilter, geometry) : geometry;
      if (!resolved) return [];
      return [
        {
          type: "Feature" as const,
          properties: {
            name: area.name,
            tone: area.tone,
            label: area.label,
            lightning: area.lightning,
          },
          geometry: resolved,
        },
      ];
    }),
  };
}

function buildRainLabelsGeoJson(
  overlay: RainOverlay | null | undefined,
  geoFilter: GeoFilter | null = null,
) {
  if (!overlay || overlay.areas.length === 0) {
    return { type: "FeatureCollection" as const, features: [] };
  }
  return {
    type: "FeatureCollection" as const,
    features: overlay.areas.flatMap((area) => {
      let coordinates: [number, number] = [area.lng, area.lat];
      if (geoFilter) {
        const geometry = getForecastAreaGeometryMap()?.get(area.name.toLowerCase());
        if (geometry) {
          const clipped = clipGeometryToRadius(geoFilter, geometry);
          if (!clipped) return [];
          if (distanceM(geoFilter.center, coordinates) > geoFilter.radiusM) {
            const ring = largestOuterRing(clipped);
            if (ring) coordinates = ringCentroidPoint(ring);
          }
        } else if (distanceM(geoFilter.center, coordinates) > geoFilter.radiusM) {
          return [];
        }
      }
      return [
        {
          type: "Feature" as const,
          properties: {
            name: area.name,
            tone: area.tone,
            mapLabel: `${area.name}\n${area.label}`,
          },
          geometry: {
            type: "Point" as const,
            coordinates,
          },
        },
      ];
    }),
  };
}

function fitMapToBusRoute(
  map: maplibregl.Map,
  overlay: BusRouteOverlay | null | undefined,
) {
  if (!overlay) return;
  const drawCoords = resolveBusRouteDrawPath(overlay);
  if (drawCoords.length < 2) return;
  const bounds = new maplibregl.LngLatBounds();
  for (const [lng, lat] of drawCoords) {
    bounds.extend([lng, lat]);
  }
  // Include remaining stop points so termini stay in frame even if the path
  // slightly undershoots stop coordinates.
  for (const stop of resolveRemainingRouteStops(overlay)) {
    if (Number.isFinite(stop.longitude) && Number.isFinite(stop.latitude)) {
      bounds.extend([stop.longitude, stop.latitude]);
    }
  }
  if (bounds.isEmpty()) return;
  map.fitBounds(bounds, {
    padding: { top: 48, bottom: 72, left: 48, right: 48 },
    maxZoom: 14,
    duration: 600,
  });
}

/** Frame a route once per overlay identity, including after a theme remount. */
function fitBusRouteOnce(map: maplibregl.Map, overlay: BusRouteOverlay | null): void {
  const key = overlay
    ? `${overlay.serviceNo}:${overlay.direction}:${overlay.selectedPathIndex ?? overlay.selectedStopIndex ?? "x"}:${overlay.path.length}`
    : null;
  if (key && key !== lastFittedBusRouteKey) {
    fitMapToBusRoute(map, overlay);
    lastFittedBusRouteKey = key;
  }
  if (!key) lastFittedBusRouteKey = null;
}

/** Honoured once per target object per map; remounts reuse the same object. */
function applySearchTarget(map: maplibregl.Map, target: MapSearchTarget | null): void {
  if (!target || !appliedSearchTargets.claim(map, target)) return;
  map.flyTo({
    center: [target.lng, target.lat],
    zoom: target.zoom,
    duration: 1000,
    essential: true,
  });
}

function buildPlaneIcon(size = 128): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) {
    return new ImageData(size, size);
  }

  context.clearRect(0, 0, size, size);
  context.translate(size / 2, size / 2);
  // The plane icon is registered as an SDF image, so this fill only shapes
  // the alpha mask; the rendered colour comes from icon-color paint props.
  context.fillStyle = DARK_MAP_COLORS.ink;

  const r = size * 0.44;
  const px = (x: number) => x * r;
  const py = (y: number) => y * r;

  // Sleek top-down jetliner silhouette pointing north (-y = 0° track).
  context.beginPath();
  context.moveTo(px(0), py(-0.96)); // nose tip
  // Right nose curve -> forward fuselage
  context.quadraticCurveTo(px(0.11), py(-0.82), px(0.11), py(-0.58));
  context.lineTo(px(0.11), py(-0.24)); // right wing root leading edge
  // Right swept main wing
  context.lineTo(px(0.94), py(0.16)); // wingtip leading edge
  context.lineTo(px(0.94), py(0.28)); // wingtip trailing edge
  context.lineTo(px(0.11), py(0.08)); // wing root trailing edge
  // Aft fuselage -> right horizontal stabilizer
  context.lineTo(px(0.085), py(0.56));
  context.lineTo(px(0.4), py(0.78)); // tailplane tip leading edge
  context.lineTo(px(0.4), py(0.88)); // tailplane tip trailing edge
  context.lineTo(px(0.055), py(0.77)); // tail root
  // Tail cone
  context.lineTo(px(0), py(0.94));
  // Left horizontal stabilizer -> aft fuselage
  context.lineTo(px(-0.055), py(0.77));
  context.lineTo(px(-0.4), py(0.88));
  context.lineTo(px(-0.4), py(0.78));
  context.lineTo(px(-0.085), py(0.56));
  // Left swept main wing
  context.lineTo(px(-0.11), py(0.08));
  context.lineTo(px(-0.94), py(0.28));
  context.lineTo(px(-0.94), py(0.16));
  context.lineTo(px(-0.11), py(-0.24));
  // Left forward fuselage -> nose tip
  context.lineTo(px(-0.11), py(-0.58));
  context.quadraticCurveTo(px(-0.11), py(-0.82), px(0), py(-0.96));
  context.closePath();
  context.fill();

  return context.getImageData(0, 0, size, size);
}

// The only font stack OpenFreeMap serves; MapLibre's default (Open Sans) 404s.
const MAP_FONT = ["Noto Sans Regular"];

function registerMapLoadListener(
  map: maplibregl.Map,
  listener: () => void,
): () => void {
  map.on("load", listener);
  return () => map.off("load", listener);
}

function registerLayerMouseListener(
  map: maplibregl.Map,
  eventName: "click" | "mouseenter" | "mouseleave",
  layerId: string,
  listener: (event: maplibregl.MapLayerMouseEvent) => void,
): () => void {
  map.on(eventName, layerId, listener);
  return () => map.off(eventName, layerId, listener);
}

/**
 * Raise the scrim and light up the ridden stations while a route is on screen.
 * A hidden MRT layer hides the route too, so nothing is focused then.
 */
function applyMrtRouteFocus(
  map: maplibregl.Map,
  routeSegments: MrtRouteSegment[],
  mrtVisible: boolean,
) {
  const stationKeys = mrtVisible ? routeStationKeys(routeSegments) : [];
  if (map.getLayer("route-focus-scrim-layer")) {
    map.setPaintProperty(
      "route-focus-scrim-layer",
      "background-opacity",
      stationKeys.length > 0 ? ROUTE_FOCUS_SCRIM_OPACITY : 0,
    );
  }
  for (const layerId of ["mrt-route-stations-layer", "mrt-route-stations-label-layer"]) {
    if (map.getLayer(layerId)) {
      map.setFilter(layerId, ["in", ROUTE_STATION_KEY, ["literal", stationKeys]]);
    }
  }
}

/** Recolor disrupted operational lines by name; future lines stay unchanged. */
function applyDisruptedLineColors(
  map: maplibregl.Map,
  disruptedLines: ReadonlyArray<string>,
  colors: MapColors,
) {
  if (!map.getLayer("mrt-lines-layer")) return;
  const lineColor: maplibregl.ExpressionSpecification =
    disruptedLines.length > 0
      ? [
          "match",
          ["get", "name"],
          [...disruptedLines],
          colors.danger,
          ["get", "color"],
        ]
      : ["get", "color"];
  map.setPaintProperty("mrt-lines-layer", "line-color", lineColor);
}

/** Fade the general bus stops so the active route's stops stand out. */
function applyBusRouteFocus(
  map: maplibregl.Map,
  hasRoute: boolean,
  restingOpacity: number,
) {
  if (!map.getLayer("bus-stops-layer")) return;
  map.setPaintProperty(
    "bus-stops-layer",
    "circle-opacity",
    hasRoute ? 0.18 : restingOpacity,
  );
  map.setPaintProperty(
    "bus-stops-layer",
    "circle-stroke-opacity",
    hasRoute ? 0.18 : 1,
  );
}

function buildGeoFilterCenterGeoJson(filter: GeoFilter | null) {
  return {
    type: "FeatureCollection" as const,
    features: filter
      ? [
          {
            type: "Feature" as const,
            properties: {},
            geometry: {
              type: "Point" as const,
              coordinates: [filter.center[0], filter.center[1]],
            },
          },
        ]
      : [],
  };
}

/** MRT/LRT lines cut at the radius, so only the track inside the circle is drawn. */
function clipMrtLines(lines: MRTGeoJson, filter: GeoFilter | null): MRTGeoJson {
  if (!filter) return lines;
  return {
    type: "FeatureCollection",
    features: lines.features.flatMap((feature) =>
      clipLineToRadius(
        filter,
        feature.geometry.coordinates as [number, number][],
      ).map((coordinates) => ({
        ...feature,
        geometry: { type: "LineString" as const, coordinates },
      })),
    ),
  };
}

function filterMrtStations(
  stations: MRTStationGeoJson,
  filter: GeoFilter | null,
): MRTStationGeoJson {
  return {
    type: "FeatureCollection",
    features: featuresTouchingRadius(stations.features, filter),
  };
}

/** Static point layers (park labels and amenities) inside the radius. */
function filterPointFeatures<C extends { features: ReadonlyArray<{ geometry: { type: "Point"; coordinates: number[] } }> }>(
  collection: C,
  filter: GeoFilter | null,
): C {
  return filter ? { ...collection, features: featuresTouchingRadius(collection.features as Array<C["features"][number]>, filter) } : collection;
}

const EMPTY_PARKS_GEOJSON: ParksGeoJson = { type: "FeatureCollection", features: [] };
const EMPTY_PARK_LABELS = { type: "FeatureCollection" as const, features: [] as ParksData["labels"]["features"] };

function filterParks(filter: GeoFilter | null, parks: ParksData | null) {
  if (!parks) return EMPTY_PARKS_GEOJSON;
  if (!filter) return parks.geojson;
  const features = parks.geojson.features.flatMap((feature) => {
    const geometry = clipGeometryToRadius(filter, feature.geometry);
    return geometry
      ? [{ ...feature, geometry: geometry as ParksGeoJson["features"][number]["geometry"] }]
      : [];
  });
  return { ...parks.geojson, features };
}

/** Push one amenity's points (sub-filter + radius filter) to its source. */
function setAmenitySourceData(
  map: maplibregl.Map,
  amenity: AmenityLayer,
  filters: AmenityFilters,
  geoFilter: GeoFilter | null,
) {
  (
    map.getSource(`${amenity.layer}-data`) as
      | maplibregl.GeoJSONSource
      | undefined
  )?.setData(buildAmenityGeoJson(amenity, filters, geoFilter));
}

function useLazyRef<T>(createValue: () => T): { current: T } {
  const ref = useRef<T | null>(null);
  if (ref.current === null) {
    ref.current = createValue();
  }
  return ref as { current: T };
}

function createBusStopMap() {
  return new globalThis.Map<string, BusStop>();
}

function createFlightMap() {
  return new globalThis.Map<string, FlightState>();
}

function createCameraMap() {
  return new globalThis.Map<string, TrafficCamera>();
}
function createIncidentMap() {
  return new globalThis.Map<string, TrafficIncident>();
}
function createHeatStressMap() {
  return new globalThis.Map<string, HeatStressStation>();
}
function createWindMap() {
  return new globalThis.Map<string, WindStation>();
}

const EMPTY_HEAT_STRESS: HeatStressStation[] = [];
const EMPTY_WIND: WindStation[] = [];
const EMPTY_TAXI_COORDS: Array<[number, number]> = [];

function buildWindArrowIcon(size = 96): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return new ImageData(size, size);
  context.clearRect(0, 0, size, size);
  context.translate(size / 2, size / 2);
  context.fillStyle = DARK_MAP_COLORS.ink;
  const r = size * 0.42;
  context.beginPath();
  context.moveTo(0, -r);
  context.lineTo(r * 0.52, r * 0.12);
  context.lineTo(r * 0.16, r * 0.02);
  context.lineTo(r * 0.16, r * 0.92);
  context.lineTo(-r * 0.16, r * 0.92);
  context.lineTo(-r * 0.16, r * 0.02);
  context.lineTo(-r * 0.52, r * 0.12);
  context.closePath();
  context.fill();
  return context.getImageData(0, 0, size, size);
}

function buildHeatStressGeoJson(stations: Iterable<HeatStressStation>, visible: boolean) {
  return {
    type: "FeatureCollection" as const,
    features: (visible ? [...stations] : []).map((station) => ({
      type: "Feature" as const,
      properties: {
        id: station.id,
        name: station.name,
        level: station.level,
        label: `${station.wbgt.toFixed(1)}°`,
      },
      geometry: { type: "Point" as const, coordinates: [station.lng, station.lat] },
    })),
  };
}

function buildWindGeoJson(stations: Iterable<WindStation>, visible: boolean) {
  return {
    type: "FeatureCollection" as const,
    features: (visible ? [...stations] : []).map((station) => ({
      type: "Feature" as const,
      properties: {
        id: station.id,
        name: station.name,
        // Wind direction is meteorological (blowing FROM); arrow points TOWARDS.
        rotation: (station.directionDeg + 180) % 360,
        label: `${Math.round(station.speedKmh)} km/h`,
      },
      geometry: { type: "Point" as const, coordinates: [station.lng, station.lat] },
    })),
  };
}

function buildTaxisGeoJson(coords: ReadonlyArray<[number, number]>, visible: boolean) {
  return {
    type: "FeatureCollection" as const,
    features: (visible ? coords : []).map(([lng, lat]) => ({
      type: "Feature" as const,
      properties: {},
      geometry: { type: "Point" as const, coordinates: [lng, lat] },
    })),
  };
}
function buildCarparksGeoJson(carparks: Iterable<CarparkAvailability>, visible: boolean) {
  return {
    type: "FeatureCollection" as const,
    features: (visible ? [...carparks] : []).map((carpark) => ({
      type: "Feature" as const,
      properties: { id: carpark.id, tone: carparkTone(carpark) },
      geometry: { type: "Point" as const, coordinates: [carpark.lng, carpark.lat] },
    })),
  };
}
function buildEvChargersGeoJson(locations: Iterable<EvChargingLocation>, visible: boolean) {
  return {
    type: "FeatureCollection" as const,
    features: (visible ? [...locations] : []).map((location) => ({
      type: "Feature" as const,
      properties: { id: location.id, tone: evChargerTone(location) },
      geometry: { type: "Point" as const, coordinates: [location.lng, location.lat] },
    })),
  };
}
function buildIncidentsGeoJson(incidents: Iterable<TrafficIncident>, visible: boolean) {
  return {
    type: "FeatureCollection" as const,
    features: (visible ? [...incidents] : []).map((incident) => ({
      type: "Feature" as const,
      properties: { id: incident.id, type: incident.type },
      geometry: { type: "Point" as const, coordinates: [incident.lng, incident.lat] },
    })),
  };
}
function buildTrafficSpeedsGeoJson(
  bands: Iterable<TrafficSpeedBand>,
  visible: boolean,
  geoFilter: GeoFilter | null = null,
) {
  if (!visible) return { type: "FeatureCollection" as const, features: [] };
  return {
    type: "FeatureCollection" as const,
    features: [...bands].flatMap((band) => {
      const coords: [number, number][] = [
        [band.startLng, band.startLat],
        [band.endLng, band.endLat],
      ];
      const segments = geoFilter ? clipLineToRadius(geoFilter, coords) : [coords];
      return segments.map((coordinates) => ({
        type: "Feature" as const,
        properties: {
          id: band.id,
          tone: speedBandTone(band.speedBand),
          speedBand: band.speedBand,
          roadName: band.roadName,
        },
        geometry: { type: "LineString" as const, coordinates },
      }));
    }),
  };
}
function createTrafficSpeedMap() {
  return new globalThis.Map<string, TrafficSpeedBand>();
}
const EMPTY_TRAFFIC_SPEEDS: TrafficSpeedBand[] = [];
function createCarparkMap() {
  return new globalThis.Map<string, CarparkAvailability>();
}
function createEvChargerMap() {
  return new globalThis.Map<string, EvChargingLocation>();
}

function useMapController({
  busStops,
  allBusStops,
  cameras,
  flights,
  incidents,
  trafficSpeeds = EMPTY_TRAFFIC_SPEEDS,
  carparks,
  evChargers,
  heatStress = EMPTY_HEAT_STRESS,
  wind = EMPTY_WIND,
  taxiCoordinates = EMPTY_TAXI_COORDS,
  airQualityOverlay = null,
  rainOverlay = null,
  disruptedMrtLines = EMPTY_DISRUPTED_MRT_LINES,
  theme = "dark",
  sensorVisibility,
  amenityFilters = NO_AMENITY_FILTERS,
  parks = null,
  onStopClick,
  onCameraClick,
  onFlightClick,
  onMrtStationClick,
  onParkClick,
  onAmenityClick,
  mrtRouteSegments = EMPTY_MRT_ROUTE_SEGMENTS,
  busRouteOverlay = null,
  searchTarget = null,
  initialCamera = null,
  onCameraChange,
  geoFilter = null,
  geoFilterPicking = false,
  onGeoFilterPick,
}: MapProps) {
  // Per-theme overlay palette. Callers remount this component on theme
  // change (`key={theme}` in page.tsx), so a fresh mount re-adds every layer
  // with the new colors and basemap; nothing here needs live re-painting.
  const MAP_COLORS = getMapColors(theme);
  const busStopOpacity = getBusStopOpacity(theme);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const busStopsRef = useLazyRef(createBusStopMap);
  const busStopLookupRef = useLazyRef(createBusStopMap);
  const camerasRef = useLazyRef(createCameraMap);
  const flightsRef = useLazyRef(createFlightMap);
  const incidentsRef = useLazyRef(createIncidentMap);
  const trafficSpeedsRef = useLazyRef(createTrafficSpeedMap);
  const carparksRef = useLazyRef(createCarparkMap);
  const evChargersRef = useLazyRef(createEvChargerMap);
  const heatStressRef = useLazyRef(createHeatStressMap);
  const windRef = useLazyRef(createWindMap);
  const taxiCoordsRef = useRef<Array<[number, number]>>(taxiCoordinates);
  const onStopClickRef = useRef(onStopClick);
  const onCameraClickRef = useRef(onCameraClick);
  const onFlightClickRef = useRef(onFlightClick);
  const onMrtStationClickRef = useRef(onMrtStationClick);
  const onParkClickRef = useRef(onParkClick);
  const onAmenityClickRef = useRef(onAmenityClick);
  const onCameraChangeRef = useRef(onCameraChange);
  const initialCameraRef = useRef<MapCameraView | null>(initialCamera);
  const appliedInitialCameraRef = useRef<MapCameraView | null>(null);
  // Whether this component instance already created a map. A second creation
  // in the same instance is a StrictMode remount, whose surviving map must
  // re-apply search targets; only a fresh instance (theme remount) inherits.
  const createdMapInInstanceRef = useRef(false);
  const hoverPopupRef = useRef<maplibregl.Popup | null>(null);
  const mrtLinesRef = useRef<MRTGeoJson | null>(null);
  const mrtRouteSegmentsRef = useRef<MrtRouteSegment[]>(mrtRouteSegments);
  const busRouteOverlayRef = useRef<BusRouteOverlay | null>(busRouteOverlay);
  const searchTargetRef = useRef<MapSearchTarget | null>(searchTarget);
  const airQualityOverlayRef = useRef<AirQualityOverlay | null>(airQualityOverlay);
  const rainOverlayRef = useRef<RainOverlay | null>(rainOverlay);
  const sensorVisibilityRef = useRef(sensorVisibility);
  const amenityFiltersRef = useRef(amenityFilters);
  const parksRef = useRef<ParksData | null>(parks);
  const geoFilterRef = useRef<GeoFilter | null>(geoFilter);
  const disruptedMrtLinesRef = useRef<ReadonlyArray<string>>(disruptedMrtLines);
  const geoFilterPickingRef = useRef(geoFilterPicking);
  const onGeoFilterPickRef = useRef(onGeoFilterPick);
  const mapLoadedRef = useRef(false);
  // Coalesce the heavy radius-filter setData calls to one batch per frame.
  const geoFilterFrameRef = useRef<number | null>(null);
  const amenityFrameRef = useRef<number | null>(null);
  // Layers whose sub-filter changed while hidden; flushed when shown again.
  const dirtyAmenityLayersRef = useRef<Set<string>>(new Set());
  const previousAmenityFiltersRef = useRef<AmenityFilters>(amenityFilters);
  const previousGeoFilterRef = useRef<GeoFilter | null>(geoFilter);
  const amenitySnapshot = useSyncExternalStore(subscribeAmenities, getAmenitySnapshot, getAmenitySnapshot);
  // WeatherPanel normally starts this fetch; also subscribe here so an
  // already-open rain overlay is redrawn when the polygons arrive.
  const forecastGeometry = useForecastGeometry();
  const [mapInitError, setMapInitError] = useState<string | null>(null);

  useEffect(() => {
    onStopClickRef.current = onStopClick;
  }, [onStopClick]);

  useEffect(() => {
    onCameraClickRef.current = onCameraClick;
  }, [onCameraClick]);

  useEffect(() => {
    onFlightClickRef.current = onFlightClick;
  }, [onFlightClick]);

  useEffect(() => {
    onMrtStationClickRef.current = onMrtStationClick;
  }, [onMrtStationClick]);
  useEffect(() => { onParkClickRef.current = onParkClick; }, [onParkClick]);
  useEffect(() => { onAmenityClickRef.current = onAmenityClick; }, [onAmenityClick]);
  useEffect(() => { onCameraChangeRef.current = onCameraChange; }, [onCameraChange]);
  useEffect(() => { initialCameraRef.current = initialCamera; }, [initialCamera]);

  useEffect(() => {
    sensorVisibilityRef.current = sensorVisibility;
  }, [sensorVisibility]);

  useEffect(() => {
    onGeoFilterPickRef.current = onGeoFilterPick;
  }, [onGeoFilterPick]);

  useEffect(() => {
    geoFilterPickingRef.current = geoFilterPicking;
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = geoFilterPicking ? "crosshair" : "";
  }, [geoFilterPicking]);

  // Live feeds arrive pre-filtered via props. The circle and mask are cheap
  // and follow the slider immediately; the heavier static layers (parks are
  // ~1.6 MB) are coalesced to one update per animation frame so dragging the
  // radius slider does not recompute them for every input event.
  useEffect(() => {
    geoFilterRef.current = geoFilter;
    const map = mapRef.current;
    if (!map) return;
    (map.getSource("geo-filter") as maplibregl.GeoJSONSource | undefined)
      ?.setData(buildGeoFilterCircleGeoJson(geoFilter));
    (map.getSource("geo-filter-mask") as maplibregl.GeoJSONSource | undefined)
      ?.setData(buildGeoFilterMaskGeoJson(geoFilter));
    (map.getSource("geo-filter-center") as maplibregl.GeoJSONSource | undefined)
      ?.setData(buildGeoFilterCenterGeoJson(geoFilter));
    geoFilterFrameRef.current = requestAnimationFrame(() => {
      geoFilterFrameRef.current = null;
      if (mapRef.current !== map) return;
      (map.getSource("mrt-lines") as maplibregl.GeoJSONSource | undefined)
        ?.setData(clipMrtLines(MRT_LINES, geoFilter));
      (map.getSource("mrt-stations") as maplibregl.GeoJSONSource | undefined)
        ?.setData(filterMrtStations(MRT_STATION_GEOJSON, geoFilter));
      // Parks are off on first load and their geometry is lazy; don't walk
      // ~1.2 MB of polygons on every radius slider tick while hidden.
      if (sensorVisibilityRef.current.parks && parksRef.current) {
        (map.getSource("parks-data") as maplibregl.GeoJSONSource | undefined)
          ?.setData(filterParks(geoFilter, parksRef.current));
        (map.getSource("park-labels") as maplibregl.GeoJSONSource | undefined)
          ?.setData(filterPointFeatures(parksRef.current.labels, geoFilter));
      }
      (map.getSource("rain-areas") as maplibregl.GeoJSONSource | undefined)
        ?.setData(buildRainPatchesGeoJson(rainOverlayRef.current, geoFilter));
      (map.getSource("rain-area-labels") as maplibregl.GeoJSONSource | undefined)
        ?.setData(buildRainLabelsGeoJson(rainOverlayRef.current, geoFilter));
    });
    return () => {
      if (geoFilterFrameRef.current !== null) {
        cancelAnimationFrame(geoFilterFrameRef.current);
        geoFilterFrameRef.current = null;
      }
    };
  }, [geoFilter]);

  // Park geometry arrives after the initial layer setup; fill its sources when
  // it does. While the layer is hidden the sources stay empty until first show.
  useEffect(() => {
    parksRef.current = parks;
    const map = mapRef.current;
    if (!map || !sensorVisibilityRef.current.parks) return;
    (map.getSource("parks-data") as maplibregl.GeoJSONSource | undefined)
      ?.setData(filterParks(geoFilterRef.current, parks));
    (map.getSource("park-labels") as maplibregl.GeoJSONSource | undefined)
      ?.setData(filterPointFeatures(parks?.labels ?? EMPTY_PARK_LABELS, geoFilterRef.current));
  }, [parks]);

  // A layer's records just arrived: fill it if visible, otherwise defer until
  // the layer is first shown (hidden layers keep empty MapLibre sources).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const amenity of AMENITY_LAYERS) {
      if (!sensorVisibilityRef.current[amenity.layer] || !getAmenityPlaces(amenity.type)) {
        dirtyAmenityLayersRef.current.add(amenity.layer);
        continue;
      }
      setAmenitySourceData(map, amenity, amenityFiltersRef.current, geoFilterRef.current);
      dirtyAmenityLayersRef.current.delete(amenity.layer);
    }
  }, [amenitySnapshot.version]);

  // Amenities depend on both the radius and their own sub-filter. Rebuild only
  // the layers whose selection (or the radius) changed, and defer hidden
  // layers until they are shown rather than filtering data nobody can see.
  // Coalesced to one frame for the same reason as the static layers above.
  useEffect(() => {
    amenityFiltersRef.current = amenityFilters;
    const map = mapRef.current;
    if (!map) return;
    amenityFrameRef.current = requestAnimationFrame(() => {
      amenityFrameRef.current = null;
      if (mapRef.current !== map) return;
      const currentGeoFilter = geoFilterRef.current;
      const currentFilters = amenityFiltersRef.current;
      const geoFilterChanged =
        previousGeoFilterRef.current !== currentGeoFilter;
      for (const amenity of AMENITY_LAYERS) {
        const changed =
          geoFilterChanged ||
          previousAmenityFiltersRef.current[amenity.type] !==
            currentFilters[amenity.type];
        if (!changed) continue;
        if (!sensorVisibilityRef.current[amenity.layer]) {
          dirtyAmenityLayersRef.current.add(amenity.layer);
          continue;
        }
        setAmenitySourceData(map, amenity, currentFilters, currentGeoFilter);
        dirtyAmenityLayersRef.current.delete(amenity.layer);
      }
      previousGeoFilterRef.current = currentGeoFilter;
      previousAmenityFiltersRef.current = currentFilters;
    });
    return () => {
      if (amenityFrameRef.current !== null) {
        cancelAnimationFrame(amenityFrameRef.current);
        amenityFrameRef.current = null;
      }
    };
  }, [geoFilter, amenityFilters]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const setLayerVisibility = (layerId: string, visible: boolean) => {
      if (!map.getLayer(layerId)) return;
      map.setLayoutProperty(
        layerId,
        "visibility",
        visible ? "visible" : "none",
      );
    };

    setLayerVisibility("bus-stops-layer", sensorVisibility.busStops);
    setLayerVisibility("cameras-clusters-layer", sensorVisibility.cameras);
    setLayerVisibility("cameras-count-layer", sensorVisibility.cameras);
    setLayerVisibility("cameras-point-layer", sensorVisibility.cameras);
    setLayerVisibility("flights-layer", sensorVisibility.flights);
    setLayerVisibility("flights-label-layer", sensorVisibility.flights);
    setLayerVisibility("mrt-lines-casing-layer", sensorVisibility.mrt);
    setLayerVisibility("mrt-lines-layer", sensorVisibility.mrt);
    setLayerVisibility("mrt-lines-future-casing-layer", sensorVisibility.mrt);
    setLayerVisibility("mrt-lines-future-layer", sensorVisibility.mrt);
    setLayerVisibility("mrt-route-casing-layer", sensorVisibility.mrt);
    setLayerVisibility("mrt-route-layer", sensorVisibility.mrt);
    setLayerVisibility("mrt-stations-layer", sensorVisibility.mrt);
    setLayerVisibility("mrt-stations-label-layer", sensorVisibility.mrt);
    setLayerVisibility("parks-fill-layer", sensorVisibility.parks);
    setLayerVisibility("parks-outline-layer", sensorVisibility.parks);
    setLayerVisibility("parks-label-layer", sensorVisibility.parks);
    setLayerVisibility("pcn-casing-layer", sensorVisibility.parks);
    setLayerVisibility("pcn-lines-layer", sensorVisibility.parks);
    setLayerVisibility("trails-lines-layer", sensorVisibility.parks);
    // Fill the park sources on first show; the geometry load may have
    // finished while the layer was hidden.
    if (sensorVisibility.parks && parksRef.current) {
      (map.getSource("parks-data") as maplibregl.GeoJSONSource | undefined)
        ?.setData(filterParks(geoFilterRef.current, parksRef.current));
      (map.getSource("park-labels") as maplibregl.GeoJSONSource | undefined)
        ?.setData(filterPointFeatures(parksRef.current.labels, geoFilterRef.current));
    }
    setLayerVisibility("incidents-point-layer", sensorVisibility.incidents);
    setLayerVisibility("traffic-speeds-casing-layer", sensorVisibility.trafficSpeeds);
    setLayerVisibility("traffic-speeds-line-layer", sensorVisibility.trafficSpeeds);
    setLayerVisibility("carparks-point-layer", sensorVisibility.carparks);
    setLayerVisibility("ev-chargers-point-layer", sensorVisibility.evChargers);
    setLayerVisibility("heat-stress-point-layer", sensorVisibility.heatStress);
    setLayerVisibility("heat-stress-label-layer", sensorVisibility.heatStress);
    setLayerVisibility("wind-arrow-layer", sensorVisibility.wind);
    setLayerVisibility("wind-label-layer", sensorVisibility.wind);
    setLayerVisibility("taxis-clusters-layer", sensorVisibility.taxis);
    setLayerVisibility("taxis-count-layer", sensorVisibility.taxis);
    setLayerVisibility("taxis-point-layer", sensorVisibility.taxis);
    for (const amenity of AMENITY_LAYERS) {
      const { layer } = amenity;
      setLayerVisibility(`${layer}-point-layer`, sensorVisibility[layer]);
      setLayerVisibility(`${layer}-label-layer`, sensorVisibility[layer]);
      // A visible layer may have loaded while hidden; fill it now.
      if (sensorVisibility[layer] && getAmenityPlaces(amenity.type)) {
        setAmenitySourceData(
          map,
          amenity,
          amenityFiltersRef.current,
          geoFilterRef.current,
        );
        dirtyAmenityLayersRef.current.delete(layer);
      }
    }
  }, [sensorVisibility]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !initialCamera || appliedInitialCameraRef.current === initialCamera) {
      return;
    }
    appliedInitialCameraRef.current = initialCamera;
    map.jumpTo({
      center: [initialCamera.lng, initialCamera.lat],
      zoom: initialCamera.zoom,
    });
    onCameraChangeRef.current?.(initialCamera);
  }, [initialCamera]);

  useEffect(() => {
    searchTargetRef.current = searchTarget;
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;
    applySearchTarget(map, searchTarget);
  }, [searchTarget]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    mrtRouteSegmentsRef.current = mrtRouteSegments;
    if (!mrtLinesRef.current) return;
    const routeGeoJson = buildRouteGeoJson(
      mrtLinesRef.current,
      mrtRouteSegmentsRef.current,
      MRT_DISPLAY_LINE_STATIONS,
    );
    const routeSource = map.getSource("mrt-route") as
      maplibregl.GeoJSONSource | undefined;
    if (routeSource) {
      routeSource.setData(routeGeoJson);
    }
    applyMrtRouteFocus(map, mrtRouteSegmentsRef.current, sensorVisibility.mrt);
  }, [mrtRouteSegments, sensorVisibility.mrt]);

  useEffect(() => {
    const map = mapRef.current;
    busRouteOverlayRef.current = busRouteOverlay;
    if (!busRouteOverlay) lastFittedBusRouteKey = null;
    if (!map) return;

    const geoJson = buildBusRouteGeoJson(busRouteOverlay);
    const source = map.getSource("bus-route") as
      maplibregl.GeoJSONSource | undefined;
    if (source) {
      source.setData(geoJson);
    }

    const stopsGeoJson = buildBusRouteStopsGeoJson(busRouteOverlay);
    const stopsSource = map.getSource("bus-route-stops") as
      maplibregl.GeoJSONSource | undefined;
    if (stopsSource) {
      stopsSource.setData(stopsGeoJson);
    }
    applyBusRouteFocus(map, geoJson.features.length > 0, busStopOpacity);
    fitBusRouteOnce(map, busRouteOverlay);
  }, [busRouteOverlay, busStopOpacity]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) {
      return;
    }

    const startupCamera = initialCameraRef.current;
    // Keep data panels usable if map construction fails (for example, no WebGL2).
    const reportMapInitError = (error: unknown) => {
      console.error(
        "Map unavailable; dashboard continues without the map layer",
        error,
      );
      // The map constructor is an external system: report its failure through
      // a callback so the state update is not a synchronous effect write.
      queueMicrotask(() =>
        setMapInitError(
          error instanceof Error && error.message
            ? error.message
            : "Map could not be initialized",
        ),
      );
    };
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: getMapStyleUrl(theme),
        attributionControl: { compact: true },
        // page.tsx remounts this component on a theme toggle (`key={theme}`)
        // so the other basemap can load; carrying the camera means the
        // switch does not reset the user's pan and zoom.
        ...(carriedCamera ??
          (startupCamera
            ? { center: [startupCamera.lng, startupCamera.lat], zoom: startupCamera.zoom }
            : { center: [DEFAULT_MAP_CAMERA.lng, DEFAULT_MAP_CAMERA.lat], zoom: DEFAULT_MAP_CAMERA.zoom })),
      });
      if (!carriedCamera && startupCamera) {
        appliedInitialCameraRef.current = startupCamera;
      }
    } catch (error) {
      reportMapInitError(error);
      return;
    }
    try {
      map.addControl(new maplibregl.NavigationControl(), "top-right");
      map.addControl(
        new maplibregl.GeolocateControl({
          positionOptions: { enableHighAccuracy: true },
          trackUserLocation: true,
          showUserHeading: true,
        } as unknown as maplibregl.GeolocateControlOptions),
        "top-right",
      );
    } catch (error) {
      // The map exists even though a control failed; release it instead of
      // leaving its worker running behind the unavailable fallback.
      map.remove();
      reportMapInitError(error);
      return;
    }

    // First map of a fresh component instance (a theme remount) inherits the
    // targets the previous map honoured; a same-instance remount (StrictMode
    // throwaway) must apply them itself.
    appliedSearchTargets.begin(map, !createdMapInInstanceRef.current);
    createdMapInInstanceRef.current = true;

    mapLoadedRef.current = false;
    let mapDisposed = false;
    let cleanedUp = false;
    // failMap below can fire before the real cleanup is registered at the
    // end of setup; the controller runs it then, exactly once, instead of
    // calling a placeholder and leaving the map alive until unmount.
    const lifecycle = createMapLifecycleController();
    const loadTimeoutId = window.setTimeout(() => {
      if (mapLoadedRef.current || mapDisposed) return;
      failMap("Map timed out while loading");
    }, 20_000);
    function failMap(message: string) {
      if (mapDisposed || mapLoadedRef.current) return;
      mapDisposed = true;
      window.clearTimeout(loadTimeoutId);
      setMapInitError(message);
      // The fallback replaces the container; release WebGL, the worker, the
      // observer and every listener instead of leaving a hidden map running.
      lifecycle.dispose(false);
    }
    // A failed remote style never fires `load`, which would leave a blank
    // canvas forever. Surface it through the existing unavailable fallback,
    // but ignore transient tile errors once the style is up.
    const handleMapError = (event: maplibregl.ErrorEvent) => {
      // Once the style parses, later errors are tile/sprite noise, not a
      // blank canvas.
      if (mapDisposed || mapLoadedRef.current || map.isStyleLoaded()) return;
      console.error("Map style failed to load", event.error);
      failMap(
        event.error instanceof Error && event.error.message
          ? event.error.message
          : "Map could not load its style",
      );
    };
    map.on("error", handleMapError);

    const layerListenerCleanups: Array<() => void> = [];
    const POPUP_TAP_LAYERS = [
      "incidents-point-layer",
      "traffic-speeds-line-layer",
      "carparks-point-layer",
      "ev-chargers-point-layer",
    ];
    // While picking a radius centre, the click belongs to the picker, not to
    // whatever feature happens to be under the cursor. Otherwise, tapping empty
    // map dismisses any touch-opened hover popup.
    const handleMapClick = (event: maplibregl.MapMouseEvent) => {
      if (geoFilterPickingRef.current) {
        onGeoFilterPickRef.current?.([event.lngLat.lng, event.lngLat.lat]);
        return;
      }
      if (!hoverPopupRef.current) return;
      const activeLayers = POPUP_TAP_LAYERS.filter((id) => map.getLayer(id));
      if (
        activeLayers.length === 0 ||
        map.queryRenderedFeatures(event.point, { layers: activeLayers }).length === 0
      ) {
        hoverPopupRef.current.remove();
        hoverPopupRef.current = null;
      }
    };
    const handleBusStopClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (geoFilterPickingRef.current) return;
      const feature = event.features?.[0];
      const code = feature?.properties?.BusStopCode;
      if (typeof code !== "string") return;
      const stop = busStopLookupRef.current.get(code);
      if (stop) onStopClickRef.current(stop);
    };
    const handleFlightClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (geoFilterPickingRef.current) return;
      const feature = event.features?.[0];
      const id = feature?.properties?.id;
      if (typeof id !== "string") return;
      const flight = flightsRef.current.get(id);
      if (flight) onFlightClickRef.current(flight);
    };
    const showHoverPopup = (lngLat: maplibregl.LngLatLike, title: string, titleClass: string, lines: ReadonlyArray<string | PopupLine>, photos: ReadonlyArray<{ src: string; alt: string }> = []) => {
      const content = document.createElement("div");
      const heading = document.createElement("div");
      heading.className = `argus-hover-popup-type ${titleClass}`;
      heading.textContent = title;
      content.append(heading);
      if (photos.length) {
        // One compact row (the map panel is short); fixed boxes so the popup
        // doesn't jump while thumbnails load.
        const strip = document.createElement("div");
        strip.className = `argus-hover-popup-photos argus-hover-popup-photos-${Math.min(photos.length, 3)}`;
        for (const photo of photos.slice(0, 3)) {
          const image = document.createElement("img");
          image.src = photo.src;
          image.alt = photo.alt;
          image.decoding = "async";
          image.referrerPolicy = "no-referrer";
          image.onerror = () => image.remove();
          strip.append(image);
        }
        content.append(strip);
      }
      for (const line of lines) {
        const row = document.createElement("div");
        if (typeof line === "string") {
          row.className = "argus-hover-popup-message";
          row.textContent = line;
        } else {
          row.className = `argus-hover-popup-${line.kind}${line.tone ? ` text-${line.tone}` : ""}`;
          row.textContent = line.text;
        }
        content.append(row);
      }
      hoverPopupRef.current?.remove();
      const open = (anchor?: maplibregl.PositionAnchor) =>
        new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: "argus-hover-popup", maxWidth: "280px", anchor })
          .setLngLat(lngLat)
          .setDOMContent(content)
          .addTo(map);
      let popup = open();
      // MapLibre's auto-anchor only flips above/below. A tall popup (mall
      // photos) can fit neither way in the short map panel, so open it beside
      // the point instead, on whichever side has room.
      const { offsetHeight: height, offsetWidth: width } = popup.getElement();
      const point = map.project(lngLat);
      const { clientHeight, clientWidth } = map.getContainer();
      if (point.y + height > clientHeight && point.y - height < 0) {
        popup.remove();
        popup = open(clientWidth - point.x >= width ? "left" : "right");
      }
      hoverPopupRef.current = popup;
    };
    const handleIncidentEnter = (event: maplibregl.MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id !== "string") return;
      const incident = incidentsRef.current.get(id);
      if (!incident) return;
      showHoverPopup(event.lngLat, incident.type.toUpperCase(), incident.type === "Accident" ? "text-danger" : incident.type === "Vehicle Breakdown" || incident.type === "Heavy Traffic" ? "text-warning" : "text-muted", [incident.message]);
    };
    const handleHeatStressEnter = (event: maplibregl.MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id !== "string") return;
      const station = heatStressRef.current.get(id);
      if (!station) return;
      const toneClass =
        station.level === "high"
          ? "text-danger"
          : station.level === "moderate"
            ? "text-warning"
            : "text-success";
      showHoverPopup(
        event.lngLat,
        `WBGT ${station.wbgt.toFixed(1)}°C · ${station.level.toUpperCase()}`,
        toneClass,
        [station.name, heatStressAdvisory(station.level)],
      );
    };
    const handleWindEnter = (event: maplibregl.MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id !== "string") return;
      const station = windRef.current.get(id);
      if (!station) return;
      showHoverPopup(event.lngLat, "WIND VECTOR", "text-signal-wind", [
        station.name,
        `${station.speedKmh.toFixed(1)} km/h (${station.speedKnots.toFixed(1)} kn) from ${station.compass} (${station.directionDeg}°)`,
      ]);
    };
    const handleTaxiClusterClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (geoFilterPickingRef.current) return;
      const feature = event.features?.[0];
      const clusterId = feature?.properties?.cluster_id;
      const geometry = feature?.geometry;
      if (typeof clusterId !== "number" || geometry?.type !== "Point") return;
      const source = map.getSource("taxis-data") as maplibregl.GeoJSONSource | undefined;
      if (!source) return;
      void source.getClusterExpansionZoom(clusterId).then((zoom) => {
        const [lng, lat] = geometry.coordinates;
        map.easeTo({ center: [lng, lat], zoom: Math.min(zoom + 0.5, 16) });
      });
    };
    const handleTrafficSpeedEnter = (event: maplibregl.MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id !== "string") return;
      const band = trafficSpeedsRef.current.get(id);
      if (!band) return;
      const tone = speedBandTone(band.speedBand);
      showHoverPopup(event.lngLat, "EXPRESSWAY FLOW", `text-${tone}`, describeSpeedBand(band));
    };
    const handleCarparkEnter = (event: maplibregl.MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id !== "string") return;
      const carpark = carparksRef.current.get(id);
      if (!carpark) return;
      showHoverPopup(event.lngLat, `${carpark.agency} CARPARK`, "text-signal-carpark", describeCarpark(carpark));
    };
    const handleEvChargerEnter = (event: maplibregl.MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id !== "string") return;
      const location = evChargersRef.current.get(id);
      if (!location) return;
      showHoverPopup(event.lngLat, "EV CHARGING", "text-signal-ev", describeEvCharger(location));
    };
    const amenityHandlers = (amenity: AmenityLayer) => ({
      onEnter: (event: maplibregl.MapLayerMouseEvent) => {
        const id = event.features?.[0]?.properties?.id;
        const place = typeof id === "string" ? getAmenityPlace(amenity.type, id) : null;
        if (!place) return;
        showHoverPopup(
          event.lngLat,
          amenity.popupTitle(place),
          LAYER_BY_KEY.get(amenity.layer)?.tone ?? "",
          amenity.describe(place),
          (place.photos ?? []).map((photo, index) => ({ src: photo.thumb, alt: `${place.name} photo ${index + 1}` })),
        );
      },
      onClick: (event: maplibregl.MapLayerMouseEvent) => {
        if (geoFilterPickingRef.current) return;
        const id = event.features?.[0]?.properties?.id;
        if (typeof id === "string") onAmenityClickRef.current?.({ type: amenity.type, id });
      },
    });
    // Parks overlap their own connectors and trails, so one map-level hover
    // picks the topmost recreation feature rather than racing per-layer
    // enter/leave events. It never replaces another layer's popup.
    const PARK_PATH_LAYERS = ["pcn-lines-layer", "trails-lines-layer"];
    // Paths are a few pixels wide; let the cursor be this close to count.
    const PARK_PATH_HOVER_PX = 5;
    let parkPopup: maplibregl.Popup | null = null;
    let parkHoverKey: string | null = null;
    const clearParkPopup = () => {
      if (!parkPopup) return;
      parkPopup.remove();
      if (hoverPopupRef.current === parkPopup) hoverPopupRef.current = null;
      parkPopup = null;
      parkHoverKey = null;
    };
    const handleParkHover = (event: maplibregl.MapMouseEvent) => {
      if (hoverPopupRef.current && hoverPopupRef.current !== parkPopup) return;
      const visible = sensorVisibilityRef.current.parks;
      const pathLayers = visible ? PARK_PATH_LAYERS.filter((id) => map.getLayer(id)) : [];
      const { x, y } = event.point;
      const near: [maplibregl.PointLike, maplibregl.PointLike] = [[x - PARK_PATH_HOVER_PX, y - PARK_PATH_HOVER_PX], [x + PARK_PATH_HOVER_PX, y + PARK_PATH_HOVER_PX]];
      const properties =
        (pathLayers.length ? map.queryRenderedFeatures(near, { layers: pathLayers })[0]?.properties : undefined) ??
        (visible && map.getLayer("parks-fill-layer") ? map.queryRenderedFeatures(event.point, { layers: ["parks-fill-layer"] })[0]?.properties : undefined);
      const kind = properties?.kind as ParkFeatureKind | undefined;
      if (!properties || !kind || !(kind in PARK_KIND_TITLE) || typeof properties.name !== "string") {
        clearParkPopup();
        return;
      }
      const key = `${kind}:${properties.name}`;
      if (key === parkHoverKey && parkPopup && hoverPopupRef.current === parkPopup) return;
      const name: string = properties.name;
      const photos = kind === "park" ? photosForPark(name) : [];
      showHoverPopup(event.lngLat, PARK_KIND_TITLE[kind], "text-signal-park", describeParkFeature({
        kind,
        name,
        photos,
        ...(typeof properties.park === "string" ? { park: properties.park } : {}),
        ...(typeof properties.type === "string" ? { type: properties.type } : {}),
        cycle: properties.cycle === true || properties.cycle === "true",
        ...(typeof properties.areaHa === "number" ? { areaHa: properties.areaHa } : {}),
      }), photos.map((photo, index) => ({ src: photo.thumb, alt: `${name} photo ${index + 1}` })));
      parkPopup = hoverPopupRef.current;
      parkHoverKey = key;
    };
    map.on("mousemove", handleParkHover);
    map.on("mouseout", clearParkPopup);
    layerListenerCleanups.push(() => {
      map.off("mousemove", handleParkHover);
      map.off("mouseout", clearParkPopup);
    });
    const handleHoverPopupLeave = () => {
      hoverPopupRef.current?.remove();
      hoverPopupRef.current = null;
    };
    const handleInteractiveLayerEnter = () => {
      map.getCanvas().style.cursor = geoFilterPickingRef.current
        ? "crosshair"
        : "pointer";
    };
    const handleInteractiveLayerLeave = () => {
      map.getCanvas().style.cursor = geoFilterPickingRef.current
        ? "crosshair"
        : "";
    };
    const handleCameraPointClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (geoFilterPickingRef.current) return;
      const feature = event.features?.[0];
      const cameraId = feature?.properties?.CameraID;
      if (typeof cameraId !== "string") return;
      const camera = camerasRef.current.get(cameraId);
      if (camera) onCameraClickRef.current(camera);
    };
    const handleCameraClusterClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (geoFilterPickingRef.current) return;
      const feature = event.features?.[0];
      const clusterId = feature?.properties?.cluster_id;
      const geometry = feature?.geometry as
        | { type: string; coordinates?: unknown }
        | undefined;
      const coords = geometry?.coordinates;
      if (typeof clusterId !== "number" || !Array.isArray(coords)) return;
      const source = map.getSource("cameras") as
        | maplibregl.GeoJSONSource
        | undefined;
      try {
        const result = (
          source as unknown as {
            getClusterExpansionZoom: (
              id: number,
            ) => Promise<number> | number;
          }
        )?.getClusterExpansionZoom(clusterId);
        const applyZoom = (zoom: number) => {
          if (!Number.isFinite(zoom)) return;
          map.easeTo({
            center: [coords[0] as number, coords[1] as number],
            zoom: Math.min(zoom, 16),
            duration: 400,
          });
        };
        if (result instanceof Promise) {
          result.then(applyZoom).catch(() => undefined);
        } else if (typeof result === "number") {
          applyZoom(result);
        }
      } catch {
        // Cluster zoom is best-effort; ignore failures.
      }
    };
    const handleMrtStationClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (geoFilterPickingRef.current) return;
      const feature = event.features?.[0];
      const stationName = feature?.properties?.name;
      const routeable = feature?.properties?.routeable;
      if (routeable !== true && routeable !== "true") return;
      if (typeof stationName !== "string" || !stationName.trim()) return;
      onMrtStationClickRef.current?.(stationName);
    };
    const handleMrtStationEnter = (event: maplibregl.MapLayerMouseEvent) => {
      const routeable = event.features?.some((feature) => {
        const value = feature.properties?.routeable;
        return value === true || value === "true";
      });
      map.getCanvas().style.cursor = geoFilterPickingRef.current
        ? "crosshair"
        : routeable
          ? "pointer"
          : "";
    };
    const handleParkClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (geoFilterPickingRef.current) return;
      const properties = event.features?.[0]?.properties;
      if (!properties || !["park", "pcn", "trail"].includes(properties.kind)) return;
      if (typeof properties.name !== "string" || !properties.name) return;
      onParkClickRef.current({
        kind: properties.kind as ParkFeatureKind,
        name: properties.name,
        ...(typeof properties.park === "string" ? { park: properties.park } : {}),
        ...(typeof properties.type === "string" ? { type: properties.type } : {}),
        ...(properties.cycle === true || properties.cycle === "true" ? { cycle: true } : {}),
      });
    };

    const handleMapLoad = () => {
      if (mapDisposed) return;
      mapLoadedRef.current = true;
      window.clearTimeout(loadTimeoutId);
      // Retune the provider basemap so it sits under the theme's tokens.
      if (theme === "dark") improveDarkBasemapContrast(map);
      else softenLightBasemap(map);

      // Radius filter circle sits beneath every data overlay.
      map.addSource("geo-filter", {
        type: "geojson",
        data: buildGeoFilterCircleGeoJson(geoFilterRef.current),
      });
      map.addSource("geo-filter-mask", {
        type: "geojson",
        data: buildGeoFilterMaskGeoJson(geoFilterRef.current),
      });
      map.addSource("geo-filter-center", {
        type: "geojson",
        data: buildGeoFilterCenterGeoJson(geoFilterRef.current),
      });
      map.addLayer({
        id: "geo-filter-mask-layer",
        type: "fill",
        source: "geo-filter-mask",
        paint: {
          "fill-color": MAP_COLORS.paper,
          "fill-opacity": 0.45,
        },
      });
      map.addLayer({
        id: "geo-filter-fill-layer",
        type: "fill",
        source: "geo-filter",
        paint: {
          "fill-color": MAP_COLORS.geoFilter,
          "fill-opacity": 0.05,
        },
      });
      map.addLayer({
        id: "geo-filter-line-layer",
        type: "line",
        source: "geo-filter",
        paint: {
          "line-color": MAP_COLORS.geoFilter,
          "line-width": 2,
          "line-opacity": 1,
          "line-dasharray": [3, 2],
        },
      });
      map.addLayer({
        id: "geo-filter-center-layer",
        type: "circle",
        source: "geo-filter-center",
        paint: {
          "circle-radius": 3.5,
          "circle-color": MAP_COLORS.geoFilter,
          "circle-stroke-width": 1.5,
          "circle-stroke-color": MAP_COLORS.paper,
        },
      });

      map.addSource("bus-stops", {
        type: "geojson",
        data: buildBusStopGeoJson(busStopsRef.current.values()),
      });

      const isCompactViewport =
        typeof window !== "undefined" &&
        window.matchMedia?.("(max-width: 639px)").matches === true;

      map.addLayer({
        id: "bus-stops-layer",
        type: "circle",
        source: "bus-stops",
        // Gate the ~5,000 stops to neighbourhood zoom on phones so island-wide
        // mobile views stay readable while desktop keeps showing all stops.
        ...(isCompactViewport ? { minzoom: 12.5 } : {}),
        layout: {
          visibility: sensorVisibilityRef.current.busStops ? "visible" : "none",
        },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 2.2, 12.5, 2.6, 15, 4],
          "circle-color": MAP_COLORS.bus,
          "circle-opacity": busStopOpacity,
          // A paper ring separates stops on dark tiles; on light tiles it
          // only adds a halo that makes dense areas look blotchy.
          "circle-stroke-width": theme === "light" ? 0 : 1,
          "circle-stroke-color": MAP_COLORS.paper,
        },
      });

      const initialBusRouteGeoJson = buildBusRouteGeoJson(
        busRouteOverlayRef.current,
      );
      const initialBusRouteStopsGeoJson = buildBusRouteStopsGeoJson(
        busRouteOverlayRef.current,
      );
      map.addSource("bus-route", {
        type: "geojson",
        data: initialBusRouteGeoJson.features.length
          ? initialBusRouteGeoJson
          : EMPTY_BUS_ROUTE_GEOJSON,
      });
      map.addSource("bus-route-stops", {
        type: "geojson",
        data: initialBusRouteStopsGeoJson.features.length
          ? initialBusRouteStopsGeoJson
          : EMPTY_BUS_ROUTE_STOPS_GEOJSON,
      });
      map.addLayer({
        id: "bus-route-casing-layer",
        type: "line",
        source: "bus-route",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": MAP_COLORS.paper,
          "line-width": 7.5,
          "line-opacity": 0.65,
        },
      });
      map.addLayer({
        id: "bus-route-layer",
        type: "line",
        source: "bus-route",
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": MAP_COLORS.bus,
          "line-width": 4.6,
          "line-opacity": 0.95,
        },
      });
      // Route stops sit above the general bus-stops layer so they stay visible
      // when zoomed out along the active service path.
      map.addLayer({
        id: "bus-route-stops-layer",
        type: "circle",
        source: "bus-route-stops",
        paint: {
          "circle-radius": [
            "match",
            ["get", "role"],
            "selected",
            7,
            "terminus",
            6.5,
            5,
          ],
          "circle-color": MAP_COLORS.bus,
          "circle-opacity": 1,
          "circle-stroke-width": [
            "match",
            ["get", "role"],
            "selected",
            2.5,
            "terminus",
            2,
            1.5,
          ],
          "circle-stroke-color": MAP_COLORS.paper,
        },
      });
      map.addLayer({
        id: "bus-route-stops-label-layer",
        type: "symbol",
        source: "bus-route-stops",
        minzoom: 12,
        layout: {
          "text-font": MAP_FONT, "text-field": ["get", "Description"],
          "text-size": 10,
          "text-anchor": "top",
          "text-offset": [0, 0.9],
          "text-optional": true,
          "text-max-width": 10,
        },
        paint: {
          "text-color": MAP_COLORS.ink,
          "text-halo-color": MAP_COLORS.paper,
          "text-halo-width": 1.2,
        },
      });
      applyBusRouteFocus(map, initialBusRouteGeoJson.features.length > 0, busStopOpacity);

      layerListenerCleanups.push(
        registerLayerMouseListener(
          map,
          "click",
          "bus-stops-layer",
          handleBusStopClick,
        ),
        registerLayerMouseListener(
          map,
          "mouseenter",
          "bus-stops-layer",
          handleInteractiveLayerEnter,
        ),
        registerLayerMouseListener(
          map,
          "mouseleave",
          "bus-stops-layer",
          handleInteractiveLayerLeave,
        ),
        // Same click handler: route stop codes resolve via busStopsRef.
        registerLayerMouseListener(
          map,
          "click",
          "bus-route-stops-layer",
          handleBusStopClick,
        ),
        registerLayerMouseListener(
          map,
          "mouseenter",
          "bus-route-stops-layer",
          handleInteractiveLayerEnter,
        ),
        registerLayerMouseListener(
          map,
          "mouseleave",
          "bus-route-stops-layer",
          handleInteractiveLayerLeave,
        ),
      );

      map.addSource("flights", {
        type: "geojson",
        data: buildFlightGeoJson(flightsRef.current.values()),
      });

      if (!map.hasImage("plane-icon")) {
        map.addImage("plane-icon", buildPlaneIcon(128), {
          sdf: true,
          pixelRatio: 2,
        });
      }

      map.addLayer({
        id: "flights-layer",
        type: "symbol",
        source: "flights",
        layout: {
          visibility: sensorVisibilityRef.current.flights ? "visible" : "none",
          "icon-image": "plane-icon",
          "icon-size": [
            "interpolate",
            ["linear"],
            ["zoom"],
            9,
            0.3,
            12,
            0.38,
            15,
            0.46,
          ],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-rotate": ["coalesce", ["get", "track"], 0],
          "icon-rotation-alignment": "map",
        },
        paint: {
          "icon-color": [
            "match",
            ["get", "direction"],
            "inbound",
            MAP_COLORS.success,
            "outbound",
            MAP_COLORS.danger,
            MAP_COLORS.info,
          ],
          "icon-halo-color": MAP_COLORS.paper,
          "icon-halo-width": 1.4,
          "icon-opacity": 0.98,
        },
      });

      map.addLayer({
        id: "flights-label-layer",
        type: "symbol",
        source: "flights",
        minzoom: 10.8,
        layout: {
          visibility: sensorVisibilityRef.current.flights ? "visible" : "none",
          "text-font": MAP_FONT, "text-field": ["get", "callsign"],
          "text-size": 10,
          "text-anchor": "left",
          "text-offset": [1.1, 0],
        },
        paint: {
          "text-color": MAP_COLORS.ink,
          "text-halo-color": MAP_COLORS.paper,
          "text-halo-width": 1,
        },
      });

      layerListenerCleanups.push(
        registerLayerMouseListener(
          map,
          "click",
          "flights-layer",
          handleFlightClick,
        ),
        registerLayerMouseListener(
          map,
          "mouseenter",
          "flights-layer",
          handleInteractiveLayerEnter,
        ),
        registerLayerMouseListener(
          map,
          "mouseleave",
          "flights-layer",
          handleInteractiveLayerLeave,
        ),
      );

      // Traffic cameras as a clustered GeoJSON source — scales to hundreds of
      // nodes without one DOM Marker per camera.
      map.addSource("cameras", {
        type: "geojson",
        data: buildCameraGeoJson(camerasRef.current.values()),
        cluster: true,
        clusterMaxZoom: 13,
        clusterRadius: 40,
      });

      map.addLayer({
        id: "cameras-clusters-layer",
        type: "circle",
        source: "cameras",
        filter: ["has", "point_count"],
        layout: {
          visibility: sensorVisibilityRef.current.cameras
            ? "visible"
            : "none",
        },
        paint: {
          "circle-color": MAP_COLORS.muted,
          "circle-radius": [
            "step",
            ["get", "point_count"],
            10,
            10,
            13,
            30,
            16,
          ],
          "circle-opacity": 0.9,
          "circle-stroke-width": 1.5,
          "circle-stroke-color": MAP_COLORS.paper,
        },
      });

      map.addLayer({
        id: "cameras-count-layer",
        type: "symbol",
        source: "cameras",
        filter: ["has", "point_count"],
        layout: {
          visibility: sensorVisibilityRef.current.cameras
            ? "visible"
            : "none",
          "text-font": MAP_FONT, "text-field": ["get", "point_count_abbreviated"],
          "text-size": 10,
        },
        paint: {
          "text-color": MAP_COLORS.paper,
        },
      });

      map.addLayer({
        id: "cameras-point-layer",
        type: "circle",
        source: "cameras",
        filter: ["!", ["has", "point_count"]],
        layout: {
          visibility: sensorVisibilityRef.current.cameras
            ? "visible"
            : "none",
        },
        paint: {
          "circle-radius": 5,
          "circle-color": MAP_COLORS.ink,
          "circle-opacity": 0.95,
          "circle-stroke-width": 1.5,
          "circle-stroke-color": MAP_COLORS.paper,
        },
      });

      layerListenerCleanups.push(
        registerLayerMouseListener(
          map,
          "click",
          "cameras-point-layer",
          handleCameraPointClick,
        ),
        registerLayerMouseListener(
          map,
          "click",
          "cameras-clusters-layer",
          handleCameraClusterClick,
        ),
        registerLayerMouseListener(
          map,
          "mouseenter",
          "cameras-point-layer",
          handleInteractiveLayerEnter,
        ),
        registerLayerMouseListener(
          map,
          "mouseleave",
          "cameras-point-layer",
          handleInteractiveLayerLeave,
        ),
        registerLayerMouseListener(
          map,
          "mouseenter",
          "cameras-clusters-layer",
          handleInteractiveLayerEnter,
        ),
        registerLayerMouseListener(
          map,
          "mouseleave",
          "cameras-clusters-layer",
          handleInteractiveLayerLeave,
        ),
      );

      try {
        const geoJson = MRT_LINES;
        mrtLinesRef.current = geoJson;

        // The planned-route overlay keeps using the full lines (mrtLinesRef).
        map.addSource("mrt-lines", {
          type: "geojson",
          data: clipMrtLines(geoJson, geoFilterRef.current),
        });

        // LRT lines are thinner and sort beneath MRT where they meet. Their
        // colour in mrt-lines.json is a lightened LTA LRT grey (#748477 is
        // near-invisible on the dark basemap).
        const isLrtLine: maplibregl.ExpressionSpecification = ["==", ["get", "mode"], "lrt"];
        map.addLayer({
          id: "mrt-lines-casing-layer",
          type: "line",
          source: "mrt-lines",
          filter: ["!=", "status", "future"],
          layout: {
            visibility: sensorVisibilityRef.current.mrt ? "visible" : "none",
            "line-sort-key": ["case", isLrtLine, 0, 1],
          },
          paint: {
            "line-color": MAP_COLORS.paper,
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, ["case", isLrtLine, 2.8, 3.8], 13.5, ["case", isLrtLine, 5.2, 6.8]],
            "line-opacity": 0.84,
          },
        });

        map.addLayer({
          id: "mrt-lines-layer",
          type: "line",
          source: "mrt-lines",
          filter: ["!=", "status", "future"],
          layout: {
            visibility: sensorVisibilityRef.current.mrt ? "visible" : "none",
            "line-sort-key": ["case", isLrtLine, 0, 1],
          },
          paint: {
            "line-color": ["get", "color"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, ["case", isLrtLine, 1.6, 2.4], 13.5, ["case", isLrtLine, 3, 4.2]],
            "line-opacity": 0.96,
          },
        });

        map.addLayer({
          id: "mrt-lines-future-casing-layer",
          type: "line",
          source: "mrt-lines",
          filter: ["==", "status", "future"],
          layout: {
            visibility: sensorVisibilityRef.current.mrt ? "visible" : "none",
          },
          paint: {
            "line-color": MAP_COLORS.paper,
            "line-width": 6.2,
            "line-opacity": 0.72,
            "line-dasharray": [2, 3],
          },
        });

        map.addLayer({
          id: "mrt-lines-future-layer",
          type: "line",
          source: "mrt-lines",
          filter: ["==", "status", "future"],
          layout: {
            visibility: sensorVisibilityRef.current.mrt ? "visible" : "none",
          },
          paint: {
            "line-color": ["get", "color"],
            "line-width": 3.8,
            "line-opacity": 0.82,
            "line-dasharray": [2, 3],
          },
        });

        const initialRouteGeoJson = buildRouteGeoJson(
          geoJson,
          mrtRouteSegmentsRef.current,
          MRT_DISPLAY_LINE_STATIONS,
        );

        map.addSource("mrt-route", {
          type: "geojson",
          data: initialRouteGeoJson,
        });

        map.addLayer({
          id: "mrt-route-casing-layer",
          type: "line",
          source: "mrt-route",
          layout: {
            visibility: sensorVisibilityRef.current.mrt ? "visible" : "none",
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": [
              "case",
              ["boolean", ["get", "disrupted"], false],
              MAP_COLORS.danger,
              MAP_COLORS.ink,
            ],
            "line-width": 7.2,
            "line-opacity": 0.45,
          },
        });

        map.addLayer({
          id: "mrt-route-layer",
          type: "line",
          source: "mrt-route",
          layout: {
            visibility: sensorVisibilityRef.current.mrt ? "visible" : "none",
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": [
              "case",
              ["boolean", ["get", "disrupted"], false],
              MAP_COLORS.danger,
              ["get", "color"],
            ],
            "line-width": 4.8,
            "line-opacity": 1,
          },
        });

        map.addSource("mrt-stations", {
          type: "geojson",
          data: filterMrtStations(MRT_STATION_GEOJSON, geoFilterRef.current),
        });

        // Interchanges keep their MRT colour on top of the LRT dot.
        const isLrtStation: maplibregl.ExpressionSpecification = ["in", "LRT", ["get", "line"]];
        map.addLayer({
          id: "mrt-stations-layer",
          type: "circle",
          source: "mrt-stations",
          layout: {
            visibility: sensorVisibilityRef.current.mrt ? "visible" : "none",
            "circle-sort-key": ["case", isLrtStation, 0, 1],
          },
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, ["case", isLrtStation, 2, 2.5], 13.5, ["case", isLrtStation, 3.5, 4]],
            "circle-color": ["get", "color"],
            "circle-opacity": ["case", ["get", "routeable"], 1, 0.35],
            "circle-stroke-width": 1,
            "circle-stroke-color": [
              "case",
              ["get", "routeable"],
              MAP_COLORS.paper,
              MAP_COLORS.muted,
            ],
          },
        });

        map.addLayer({
          id: "mrt-stations-label-layer",
          type: "symbol",
          source: "mrt-stations",
          minzoom: 11.5,
          layout: {
            visibility: sensorVisibilityRef.current.mrt ? "visible" : "none",
            "text-font": MAP_FONT, "text-field": ["get", "label"],
            "text-size": 10,
            "text-anchor": "top",
            "text-offset": [0, 1],
          },
          paint: {
            "text-color": MAP_COLORS.ink,
            "text-halo-color": MAP_COLORS.paper,
            "text-halo-width": 1,
          },
        });

        // The ridden stations, redrawn above the scrim. Clicks still land on
        // mrt-stations-layer underneath. Filtered to nothing until a route is
        // set; labels use the name because `label` is blanked on all but one
        // of an interchange's points.
        map.addLayer({
          id: "mrt-route-stations-layer",
          type: "circle",
          source: "mrt-stations",
          filter: ["in", ROUTE_STATION_KEY, ["literal", []]],
          paint: {
            "circle-radius": 4.5,
            "circle-color": MAP_COLORS.ink,
            "circle-stroke-width": 1.5,
            "circle-stroke-color": MAP_COLORS.paper,
          },
        });

        map.addLayer({
          id: "mrt-route-stations-label-layer",
          type: "symbol",
          source: "mrt-stations",
          minzoom: 11.5,
          filter: ["in", ROUTE_STATION_KEY, ["literal", []]],
          layout: {
            "text-font": MAP_FONT, "text-field": ["get", "name"],
            "text-size": 11,
            "text-anchor": "top",
            "text-offset": [0, 1],
          },
          paint: {
            "text-color": MAP_COLORS.ink,
            "text-halo-color": MAP_COLORS.paper,
            "text-halo-width": 1.2,
          },
        });

        layerListenerCleanups.push(
          registerLayerMouseListener(
            map,
            "click",
            "mrt-stations-layer",
            handleMrtStationClick,
          ),
          registerLayerMouseListener(
            map,
            "mouseenter",
            "mrt-stations-layer",
            handleMrtStationEnter,
          ),
          registerLayerMouseListener(
            map,
            "mouseleave",
            "mrt-stations-layer",
            handleInteractiveLayerLeave,
          ),
        );


        // Recreation reads as three things: park areas (filled + outlined),
        // park connectors (solid island-wide paths) and trails (dashed paths
        // inside parks, from street zoom). Big parks are labelled first.
        // Geometry is lazy: create empty sources and fill on first show.
        const parksVisible = sensorVisibilityRef.current.parks;
        const parksVisibility = parksVisible ? "visible" : "none";
        const initialParks = parksVisible ? parksRef.current : null;
        map.addSource("parks-data", { type: "geojson", data: filterParks(geoFilterRef.current, initialParks) });
        map.addLayer({ id: "parks-fill-layer", type: "fill", source: "parks-data", filter: ["==", ["get", "kind"], "park"], layout: { visibility: parksVisibility }, paint: { "fill-color": MAP_COLORS.park, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 10, 0.24, 15, 0.14] } });
        map.addLayer({ id: "parks-outline-layer", type: "line", source: "parks-data", filter: ["==", ["get", "kind"], "park"], layout: { visibility: parksVisibility }, paint: { "line-color": MAP_COLORS.park, "line-width": 0.8, "line-opacity": 0.6 } });
        map.addLayer({ id: "trails-lines-layer", type: "line", source: "parks-data", minzoom: 12, filter: ["==", ["get", "kind"], "trail"], layout: { visibility: parksVisibility, "line-cap": "round", "line-join": "round" }, paint: { "line-color": MAP_COLORS.trail, "line-width": 1.2, "line-opacity": 0.85, "line-dasharray": [1.6, 1.4] } });
        map.addLayer({ id: "pcn-casing-layer", type: "line", source: "parks-data", filter: ["==", ["get", "kind"], "pcn"], layout: { visibility: parksVisibility, "line-cap": "round", "line-join": "round" }, paint: { "line-color": MAP_COLORS.paper, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 15, 5], "line-opacity": 0.7 } });
        map.addLayer({ id: "pcn-lines-layer", type: "line", source: "parks-data", filter: ["==", ["get", "kind"], "pcn"], layout: { visibility: parksVisibility, "line-cap": "round", "line-join": "round" }, paint: { "line-color": MAP_COLORS.parkConnector, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.6, 15, 3] } });
        map.addSource("park-labels", { type: "geojson", data: filterPointFeatures(initialParks?.labels ?? EMPTY_PARK_LABELS, geoFilterRef.current) });
        map.addLayer({ id: "parks-label-layer", type: "symbol", source: "park-labels", minzoom: 10.5, layout: {
          visibility: parksVisibility,
          // Only parks of 40 ha+ until street zoom, so the island view isn't a wall of names.
          "text-font": MAP_FONT, "text-field": ["step", ["zoom"], ["case", [">=", ["coalesce", ["get", "areaHa"], 0], 40], ["get", "name"], ""], 13, ["get", "name"]],
          "text-size": 10,
          "symbol-sort-key": ["-", 0, ["coalesce", ["get", "areaHa"], 0]],
        }, paint: { "text-color": MAP_COLORS.park, "text-halo-color": MAP_COLORS.paper, "text-halo-width": 1.2 } });
        for (const layerId of ["parks-fill-layer", "pcn-lines-layer", "trails-lines-layer"]) {
          layerListenerCleanups.push(registerLayerMouseListener(map, "click", layerId, handleParkClick), registerLayerMouseListener(map, "mouseenter", layerId, handleInteractiveLayerEnter), registerLayerMouseListener(map, "mouseleave", layerId, handleInteractiveLayerLeave));
        }
        // Seed from the refs: traffic speed bands can land before the style loads.
        const trafficSpeedsVisible = sensorVisibilityRef.current.trafficSpeeds;
        const trafficSpeedsVisibility = trafficSpeedsVisible ? "visible" : "none";
        map.addSource("traffic-speeds-data", {
          type: "geojson",
          data: buildTrafficSpeedsGeoJson(
            trafficSpeedsRef.current.values(),
            trafficSpeedsVisible,
            geoFilterRef.current,
          ),
        });
        map.addLayer({
          id: "traffic-speeds-casing-layer",
          type: "line",
          source: "traffic-speeds-data",
          layout: {
            visibility: trafficSpeedsVisibility,
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": MAP_COLORS.paper,
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3.6, 13, 5.5, 16, 8],
            "line-opacity": 0.72,
          },
        });
        map.addLayer({
          id: "traffic-speeds-line-layer",
          type: "line",
          source: "traffic-speeds-data",
          layout: {
            visibility: trafficSpeedsVisibility,
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": [
              "match",
              ["get", "tone"],
              "danger",
              MAP_COLORS.danger,
              "warning",
              MAP_COLORS.warning,
              "success",
              MAP_COLORS.success,
              MAP_COLORS.muted,
            ],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.1, 13, 3.4, 16, 5.2],
            "line-opacity": 0.92,
          },
        });
        layerListenerCleanups.push(
          registerLayerMouseListener(map, "click", "traffic-speeds-line-layer", (event) => {
            if (!geoFilterPickingRef.current) handleTrafficSpeedEnter(event);
          }),
          registerLayerMouseListener(map, "mouseenter", "traffic-speeds-line-layer", handleTrafficSpeedEnter),
          registerLayerMouseListener(map, "mouseleave", "traffic-speeds-line-layer", handleHoverPopupLeave),
          registerLayerMouseListener(map, "mouseenter", "traffic-speeds-line-layer", handleInteractiveLayerEnter),
          registerLayerMouseListener(map, "mouseleave", "traffic-speeds-line-layer", handleInteractiveLayerLeave),
        );
        // Seed from the refs: incidents can land before the style loads, and
        // the data effect only re-runs when that data changes.
        map.addSource("incidents-data", { type: "geojson", data: buildIncidentsGeoJson(incidentsRef.current.values(), sensorVisibilityRef.current.incidents) });
        map.addLayer({ id: "incidents-point-layer", type: "circle", source: "incidents-data", layout: { visibility: sensorVisibilityRef.current.incidents ? "visible" : "none" }, paint: {
          "circle-color": ["match", ["get", "type"], "Accident", MAP_COLORS.danger, "Vehicle Breakdown", MAP_COLORS.warning, "Heavy Traffic", MAP_COLORS.warning, MAP_COLORS.muted],
          "circle-radius": 4,
          "circle-stroke-color": MAP_COLORS.paper,
          "circle-stroke-width": 1,
        } });
        layerListenerCleanups.push(
          registerLayerMouseListener(map, "click", "incidents-point-layer", (event) => {
            if (!geoFilterPickingRef.current) handleIncidentEnter(event);
          }),
          registerLayerMouseListener(map, "mouseenter", "incidents-point-layer", handleIncidentEnter),
          registerLayerMouseListener(map, "mouseleave", "incidents-point-layer", handleHoverPopupLeave),
          registerLayerMouseListener(map, "mouseenter", "incidents-point-layer", handleInteractiveLayerEnter),
          registerLayerMouseListener(map, "mouseleave", "incidents-point-layer", handleInteractiveLayerLeave),
        );
        const availabilityPointPaint = (layerColor: string): maplibregl.CircleLayerSpecification["paint"] => ({
          "circle-color": availabilityColorExpr(layerColor, MAP_COLORS),
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 2.2, 11.5, 2.6, 15, 5.5],
          "circle-stroke-color": MAP_COLORS.paper,
          "circle-stroke-width": 1,
        });
        // Seed from the refs: feed data can land before the style loads, and
        // the data effects only re-run when that data changes.
        const { carparks: carparksVisible, evChargers: evChargersVisible } = sensorVisibilityRef.current;
        for (const [sourceId, layerId, visible, layerColor, onEnter, data] of [
          ["carparks-data", "carparks-point-layer", carparksVisible, MAP_COLORS.carpark, handleCarparkEnter, buildCarparksGeoJson(carparksRef.current.values(), carparksVisible)],
          ["ev-chargers-data", "ev-chargers-point-layer", evChargersVisible, MAP_COLORS.ev, handleEvChargerEnter, buildEvChargersGeoJson(evChargersRef.current.values(), evChargersVisible)],
        ] as const) {
          map.addSource(sourceId, { type: "geojson", data });
          map.addLayer({ id: layerId, type: "circle", source: sourceId, ...(isCompactViewport ? { minzoom: 11.5 } : {}), layout: { visibility: visible ? "visible" : "none" }, paint: availabilityPointPaint(layerColor) });
          layerListenerCleanups.push(
            registerLayerMouseListener(map, "click", layerId, (event) => {
              if (!geoFilterPickingRef.current) onEnter(event);
            }),
            registerLayerMouseListener(map, "mouseenter", layerId, onEnter),
            registerLayerMouseListener(map, "mouseleave", layerId, handleHoverPopupLeave),
            registerLayerMouseListener(map, "mouseenter", layerId, handleInteractiveLayerEnter),
            registerLayerMouseListener(map, "mouseleave", layerId, handleInteractiveLayerLeave),
          );
        }

        // NEA Heat Stress (WBGT) sensors: colour-coded thermal rings + °C labels.
        const heatVisible = sensorVisibilityRef.current.heatStress;
        map.addSource("heat-stress-data", {
          type: "geojson",
          data: buildHeatStressGeoJson(heatStressRef.current.values(), heatVisible),
        });
        const heatColorExpr: maplibregl.ExpressionSpecification = [
          "match",
          ["get", "level"],
          "high",
          MAP_COLORS.danger,
          "moderate",
          MAP_COLORS.warning,
          MAP_COLORS.success,
        ];
        map.addLayer({
          id: "heat-stress-point-layer",
          type: "circle",
          source: "heat-stress-data",
          layout: { visibility: heatVisible ? "visible" : "none" },
          paint: {
            "circle-color": heatColorExpr,
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 6, 14, 9],
            "circle-opacity": 0.85,
            "circle-stroke-color": MAP_COLORS.paper,
            "circle-stroke-width": 1.5,
          },
        });
        map.addLayer({
          id: "heat-stress-label-layer",
          type: "symbol",
          source: "heat-stress-data",
          layout: {
            visibility: heatVisible ? "visible" : "none",
            "text-font": MAP_FONT,
            "text-field": ["get", "label"],
            "text-size": 10,
            "text-offset": [0, 1.35],
            "text-anchor": "top",
          },
          paint: {
            "text-color": heatColorExpr,
            "text-halo-color": MAP_COLORS.paper,
            "text-halo-width": 1.2,
          },
        });
        layerListenerCleanups.push(
          registerLayerMouseListener(map, "click", "heat-stress-point-layer", (event) => {
            if (!geoFilterPickingRef.current) handleHeatStressEnter(event);
          }),
          registerLayerMouseListener(map, "mouseenter", "heat-stress-point-layer", handleHeatStressEnter),
          registerLayerMouseListener(map, "mouseleave", "heat-stress-point-layer", handleHoverPopupLeave),
          registerLayerMouseListener(map, "mouseenter", "heat-stress-point-layer", handleInteractiveLayerEnter),
          registerLayerMouseListener(map, "mouseleave", "heat-stress-point-layer", handleInteractiveLayerLeave),
        );

        // NEA Wind Vectors: rotated directional arrow + speed label.
        const windVisible = sensorVisibilityRef.current.wind;
        if (!map.hasImage("wind-arrow-icon")) {
          map.addImage("wind-arrow-icon", buildWindArrowIcon(96), {
            sdf: true,
            pixelRatio: 2,
          });
        }
        map.addSource("wind-data", {
          type: "geojson",
          data: buildWindGeoJson(windRef.current.values(), windVisible),
        });
        map.addLayer({
          id: "wind-arrow-layer",
          type: "symbol",
          source: "wind-data",
          layout: {
            visibility: windVisible ? "visible" : "none",
            "icon-image": "wind-arrow-icon",
            "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.42, 14, 0.58],
            "icon-rotate": ["get", "rotation"],
            "icon-rotation-alignment": "map",
            "icon-allow-overlap": true,
          },
          paint: {
            "icon-color": MAP_COLORS.wind,
            "icon-halo-color": MAP_COLORS.paper,
            "icon-halo-width": 1,
          },
        });
        map.addLayer({
          id: "wind-label-layer",
          type: "symbol",
          source: "wind-data",
          layout: {
            visibility: windVisible ? "visible" : "none",
            "text-font": MAP_FONT,
            "text-field": ["get", "label"],
            "text-size": 9.5,
            "text-offset": [0, 1.4],
            "text-anchor": "top",
          },
          paint: {
            "text-color": MAP_COLORS.wind,
            "text-halo-color": MAP_COLORS.paper,
            "text-halo-width": 1.2,
          },
        });
        layerListenerCleanups.push(
          registerLayerMouseListener(map, "click", "wind-arrow-layer", (event) => {
            if (!geoFilterPickingRef.current) handleWindEnter(event);
          }),
          registerLayerMouseListener(map, "mouseenter", "wind-arrow-layer", handleWindEnter),
          registerLayerMouseListener(map, "mouseleave", "wind-arrow-layer", handleHoverPopupLeave),
          registerLayerMouseListener(map, "mouseenter", "wind-arrow-layer", handleInteractiveLayerEnter),
          registerLayerMouseListener(map, "mouseleave", "wind-arrow-layer", handleInteractiveLayerLeave),
        );

        // Live Available Taxis: clustered GeoJSON so thousands of points stay smooth.
        const taxisVisible = sensorVisibilityRef.current.taxis;
        map.addSource("taxis-data", {
          type: "geojson",
          data: buildTaxisGeoJson(taxiCoordsRef.current, taxisVisible),
          cluster: true,
          clusterMaxZoom: 13,
          clusterRadius: 42,
        });
        map.addLayer({
          id: "taxis-clusters-layer",
          type: "circle",
          source: "taxis-data",
          filter: ["has", "point_count"],
          layout: { visibility: taxisVisible ? "visible" : "none" },
          paint: {
            "circle-color": MAP_COLORS.taxi,
            "circle-opacity": 0.25,
            "circle-stroke-color": MAP_COLORS.taxi,
            "circle-stroke-width": 1.25,
            "circle-radius": ["step", ["get", "point_count"], 12, 50, 16, 200, 21],
          },
        });
        map.addLayer({
          id: "taxis-count-layer",
          type: "symbol",
          source: "taxis-data",
          filter: ["has", "point_count"],
          layout: {
            visibility: taxisVisible ? "visible" : "none",
            "text-font": MAP_FONT,
            "text-field": ["get", "point_count_abbreviated"],
            "text-size": 10,
          },
          paint: {
            "text-color": MAP_COLORS.taxi,
            "text-halo-color": MAP_COLORS.paper,
            "text-halo-width": 1,
          },
        });
        map.addLayer({
          id: "taxis-point-layer",
          type: "circle",
          source: "taxis-data",
          filter: ["!", ["has", "point_count"]],
          layout: { visibility: taxisVisible ? "visible" : "none" },
          paint: {
            "circle-color": MAP_COLORS.taxi,
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 2.5, 16, 4.5],
            "circle-opacity": 0.9,
            "circle-stroke-color": MAP_COLORS.paper,
            "circle-stroke-width": 0.8,
          },
        });
        layerListenerCleanups.push(
          registerLayerMouseListener(map, "click", "taxis-clusters-layer", handleTaxiClusterClick),
          registerLayerMouseListener(map, "mouseenter", "taxis-clusters-layer", handleInteractiveLayerEnter),
          registerLayerMouseListener(map, "mouseleave", "taxis-clusters-layer", handleInteractiveLayerLeave),
        );
        // Amenities are added in registry order, so later entries draw on top.
        // Only a visible layer is seeded; hidden layers get an empty source and
        // are filled the first time they are shown.
        for (const amenity of AMENITY_LAYERS) {
          const sourceId = `${amenity.layer}-data`;
          const pointLayerId = `${amenity.layer}-point-layer`;
          const visible = sensorVisibilityRef.current[amenity.layer];
          const visibility = visible ? "visible" : "none";
          const color: maplibregl.DataDrivenPropertyValueSpecification<string> = ["case", ["get", "muted"], MAP_COLORS.muted, amenity.color];
          // Dense layers start later and smaller so they do not flood the map.
          const pointsFrom = amenity.minZoom?.points;
          const { onEnter, onClick } = amenityHandlers(amenity);
          const initialData = visible && getAmenityPlaces(amenity.type)
            ? buildAmenityGeoJson(amenity, amenityFiltersRef.current, geoFilterRef.current)
            : EMPTY_FEATURE_COLLECTION;
          map.addSource(sourceId, { type: "geojson", data: initialData });
          map.addLayer({ id: pointLayerId, type: "circle", source: sourceId, ...(pointsFrom === undefined ? {} : { minzoom: pointsFrom }), layout: { visibility }, paint: {
            "circle-color": color,
            "circle-radius": pointsFrom === undefined ? ["interpolate", ["linear"], ["zoom"], 10, 3.5, 15, 7] : ["interpolate", ["linear"], ["zoom"], pointsFrom, 2.5, 15, 5.5],
            "circle-stroke-color": MAP_COLORS.paper,
            "circle-stroke-width": 1.5,
          } });
          map.addLayer({ id: `${amenity.layer}-label-layer`, type: "symbol", source: sourceId, minzoom: amenity.minZoom?.labels ?? 14, layout: { visibility, "text-font": MAP_FONT, "text-field": ["get", "name"], "text-size": 10, "text-offset": [0, 1.1], "text-anchor": "top" }, paint: { "text-color": color, "text-halo-color": MAP_COLORS.paper, "text-halo-width": 1 } });
          layerListenerCleanups.push(registerLayerMouseListener(map, "click", pointLayerId, onClick), registerLayerMouseListener(map, "mouseenter", pointLayerId, onEnter), registerLayerMouseListener(map, "mouseleave", pointLayerId, handleHoverPopupLeave), registerLayerMouseListener(map, "mouseenter", pointLayerId, handleInteractiveLayerEnter), registerLayerMouseListener(map, "mouseleave", pointLayerId, handleInteractiveLayerLeave));
        }
      } catch (error) {
        console.warn("Map layers failed to initialize", error);
      }

      // Separate block so an MRT/sensor layer failure cannot silently drop the
      // air-quality overlay (and vice versa).
      try {
        const airQualityColorExpr: maplibregl.ExpressionSpecification = [
          "match",
          ["get", "tone"],
          "success",
          MAP_COLORS.success,
          "warning",
          MAP_COLORS.warning,
          "danger",
          MAP_COLORS.danger,
          MAP_COLORS.muted,
        ];
        map.addSource("air-quality-regions", {
          type: "geojson",
          data: buildAirQualityGeoJson(airQualityOverlayRef.current),
        });
        map.addLayer({
          id: "air-quality-regions-glow-layer",
          type: "circle",
          source: "air-quality-regions",
          paint: {
            "circle-radius": [
              "interpolate",
              ["linear"],
              ["zoom"],
              10,
              46,
              12,
              88,
            ],
            "circle-color": airQualityColorExpr,
            "circle-blur": 0.85,
            "circle-opacity": 0.26,
          },
        });
        map.addLayer({
          id: "air-quality-regions-node-layer",
          type: "circle",
          source: "air-quality-regions",
          paint: {
            "circle-radius": 18,
            "circle-color": MAP_COLORS.paper,
            "circle-opacity": 0.88,
            "circle-stroke-width": 1.5,
            "circle-stroke-color": airQualityColorExpr,
          },
        });
        map.addLayer({
          id: "air-quality-regions-label-layer",
          type: "symbol",
          source: "air-quality-regions",
          layout: {
            "text-font": MAP_FONT, "text-field": ["get", "label"],
            "text-size": 10,
            "text-allow-overlap": true,
            "text-ignore-placement": true,
          },
          paint: {
            "text-color": airQualityColorExpr,
            "text-halo-color": MAP_COLORS.paper,
            "text-halo-width": 1,
          },
        });
      } catch (error) {
        console.warn("Air quality overlay failed to initialize", error);
      }

      try {
        const rainToneColorExpr: maplibregl.ExpressionSpecification = [
          "match",
          ["get", "tone"],
          "info",
          MAP_COLORS.info,
          "warning",
          MAP_COLORS.warning,
          "danger",
          MAP_COLORS.danger,
          MAP_COLORS.muted,
        ];
        const belowTransit = map.getLayer("mrt-lines-casing-layer")
          ? "mrt-lines-casing-layer"
          : undefined;
        map.addSource("rain-areas", {
          type: "geojson",
          data: buildRainPatchesGeoJson(rainOverlayRef.current, geoFilterRef.current),
        });
        map.addLayer(
          {
            id: "rain-areas-fill-layer",
            type: "fill",
            source: "rain-areas",
            paint: {
              "fill-color": rainToneColorExpr,
              "fill-opacity": [
                "interpolate",
                ["linear"],
                ["zoom"],
                10,
                0.24,
                15,
                0.14,
              ],
            },
          },
          belowTransit,
        );
        map.addLayer(
          {
            id: "rain-areas-outline-layer",
            type: "line",
            source: "rain-areas",
            paint: {
              "line-color": rainToneColorExpr,
              "line-width": [
                "case",
                ["boolean", ["get", "lightning"], false],
                1.4,
                0.9,
              ],
              "line-opacity": 0.7,
            },
          },
          belowTransit,
        );
        map.addSource("rain-area-labels", {
          type: "geojson",
          data: buildRainLabelsGeoJson(rainOverlayRef.current, geoFilterRef.current),
        });
        map.addLayer({
          id: "rain-areas-label-layer",
          type: "symbol",
          source: "rain-area-labels",
          layout: {
            "text-font": MAP_FONT,
            "text-field": ["get", "mapLabel"],
            "text-size": 9.5,
            "text-allow-overlap": false,
          },
          paint: {
            "text-color": rainToneColorExpr,
            "text-halo-color": MAP_COLORS.paper,
            "text-halo-width": 1.2,
          },
        });
      } catch (error) {
        console.warn("Rain overlay failed to initialize", error);
      }

      // Route focus stacks last: one scrim dims everything added so far, the
      // basemap included, and only the routes the user picked sit above it.
      map.addLayer({
        id: "route-focus-scrim-layer",
        type: "background",
        paint: {
          "background-color": MAP_COLORS.paper,
          "background-opacity": 0,
        },
      });
      for (const layerId of [
        "bus-route-casing-layer",
        "bus-route-layer",
        "bus-route-stops-layer",
        "bus-route-stops-label-layer",
        "mrt-route-casing-layer",
        "mrt-route-layer",
        "mrt-route-stations-layer",
        "mrt-route-stations-label-layer",
      ]) {
        if (map.getLayer(layerId)) map.moveLayer(layerId);
      }
      applyMrtRouteFocus(map, mrtRouteSegmentsRef.current, sensorVisibilityRef.current.mrt);
      // The layer did not exist when the disruption effect last ran.
      applyDisruptedLineColors(map, disruptedMrtLinesRef.current, MAP_COLORS);
      // Replay commands that arrived before the style was ready. Both helpers
      // ignore work already done, so a theme remount keeps the user's camera.
      applySearchTarget(map, searchTargetRef.current);
      fitBusRouteOnce(map, busRouteOverlayRef.current);
      // Every source above was just seeded from the current refs, so anything
      // deferred while the style was loading is no longer stale.
      dirtyAmenityLayersRef.current.clear();
      previousAmenityFiltersRef.current = amenityFiltersRef.current;
      previousGeoFilterRef.current = geoFilterRef.current;
      emitCamera();
    };

    const emitCamera = () => {
      const center = map.getCenter();
      onCameraChangeRef.current?.({
        lat: center.lat,
        lng: center.lng,
        zoom: map.getZoom(),
      });
    };

    const resizeObserver =
      typeof ResizeObserver !== "undefined" && containerRef.current
        ? new ResizeObserver(() => map.resize())
        : null;
    if (resizeObserver && containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    const removeMapLoadListener = registerMapLoadListener(map, handleMapLoad);
    map.on("click", handleMapClick);
    map.on("moveend", emitCamera);
    if (geoFilterPickingRef.current) map.getCanvas().style.cursor = "crosshair";

    // Sync mobile-only zoom gating when crossing the 640px breakpoint (e.g.
    // phone rotation or responsive resize).
    const compactMedia =
      typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia("(max-width: 639px)")
        : null;
    const syncCompactZoomRanges = () => {
      if (!mapLoadedRef.current || !compactMedia) return;
      const compact = compactMedia.matches;
      if (map.getLayer("bus-stops-layer")) {
        map.setLayerZoomRange("bus-stops-layer", compact ? 12.5 : 0, 24);
      }
      for (const id of ["carparks-point-layer", "ev-chargers-point-layer"]) {
        if (map.getLayer(id)) {
          map.setLayerZoomRange(id, compact ? 11.5 : 0, 24);
        }
      }
    };
    compactMedia?.addEventListener("change", syncCompactZoomRanges);

    mapRef.current = map;

    lifecycle.registerCleanup((captureCamera: boolean) => {
      if (cleanedUp) return;
      cleanedUp = true;
      mapDisposed = true;
      // A loaded map carries its honoured targets to a theme remount; a
      // throwaway or failed one (not loaded) discards them.
      appliedSearchTargets.dispose(map, mapLoadedRef.current);
      compactMedia?.removeEventListener("change", syncCompactZoomRanges);
      removeMapLoadListener();
      window.clearTimeout(loadTimeoutId);
      resizeObserver?.disconnect();
      map.off("error", handleMapError);
      map.off("click", handleMapClick);
      map.off("moveend", emitCamera);
      for (const removeLayerListener of layerListenerCleanups) {
        removeLayerListener();
      }
      hoverPopupRef.current?.remove();
      hoverPopupRef.current = null;
      if (captureCamera) {
        carriedCamera = {
          center: [map.getCenter().lng, map.getCenter().lat],
          zoom: map.getZoom(),
          bearing: map.getBearing(),
          pitch: map.getPitch(),
        };
      }
      map.remove();
      mapRef.current = null;
    });

    return () => lifecycle.dispose(true);
  }, [busStopsRef, busStopLookupRef, camerasRef, carparksRef, evChargersRef, flightsRef, heatStressRef, incidentsRef, trafficSpeedsRef, windRef, MAP_COLORS, theme, busStopOpacity]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    busStopsRef.current = new globalThis.Map(
      busStops.map((stop) => [stop.BusStopCode, stop]),
    );
    busStopLookupRef.current = allBusStops
      ? new globalThis.Map(allBusStops.map((stop) => [stop.BusStopCode, stop]))
      : busStopsRef.current;

    const busStopSource = map.getSource("bus-stops") as
      maplibregl.GeoJSONSource | undefined;
    if (busStopSource) {
      busStopSource.setData(
        buildBusStopGeoJson(sensorVisibility.busStops ? busStops : []),
      );
    }
  }, [allBusStops, busStopLookupRef, busStops, busStopsRef, sensorVisibility.busStops]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    flightsRef.current = new globalThis.Map(
      flights.map((flight) => [flight.id, flight]),
    );

    const flightsSource = map.getSource("flights") as
      maplibregl.GeoJSONSource | undefined;
    if (!flightsSource) return;

    flightsSource.setData(
      buildFlightGeoJson(sensorVisibility.flights ? flights : []),
    );
  }, [flights, flightsRef, sensorVisibility.flights]);

  // The ref lets the load handler apply the current state after the layer is
  // created, including a disruption that arrived before the style loaded.
  useEffect(() => {
    disruptedMrtLinesRef.current = disruptedMrtLines;
    const map = mapRef.current;
    if (!map) return;
    applyDisruptedLineColors(map, disruptedMrtLines, MAP_COLORS);
  }, [disruptedMrtLines, MAP_COLORS]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    camerasRef.current = new globalThis.Map(
      cameras.map((camera) => [camera.CameraID, camera]),
    );

    const camerasSource = map.getSource("cameras") as
      maplibregl.GeoJSONSource | undefined;
    if (!camerasSource) return;

    camerasSource.setData(
      buildCameraGeoJson(sensorVisibility.cameras ? cameras : []),
    );
  }, [cameras, camerasRef, sensorVisibility.cameras]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    incidentsRef.current = new globalThis.Map(incidents.map((incident) => [incident.id, incident]));
    const source = map.getSource("incidents-data") as maplibregl.GeoJSONSource | undefined;
    source?.setData(buildIncidentsGeoJson(incidents, sensorVisibility.incidents));
  }, [incidents, incidentsRef, sensorVisibility.incidents]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    trafficSpeedsRef.current = new globalThis.Map(trafficSpeeds.map((band) => [band.id, band]));
    const source = map.getSource("traffic-speeds-data") as maplibregl.GeoJSONSource | undefined;
    source?.setData(buildTrafficSpeedsGeoJson(trafficSpeeds, sensorVisibility.trafficSpeeds, geoFilter));
  }, [trafficSpeeds, trafficSpeedsRef, sensorVisibility.trafficSpeeds, geoFilter]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    carparksRef.current = new globalThis.Map(carparks.map((carpark) => [carpark.id, carpark]));
    const source = map.getSource("carparks-data") as maplibregl.GeoJSONSource | undefined;
    source?.setData(buildCarparksGeoJson(carparks, sensorVisibility.carparks));
  }, [carparks, carparksRef, sensorVisibility.carparks]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    evChargersRef.current = new globalThis.Map(evChargers.map((location) => [location.id, location]));
    const source = map.getSource("ev-chargers-data") as maplibregl.GeoJSONSource | undefined;
    source?.setData(buildEvChargersGeoJson(evChargers, sensorVisibility.evChargers));
  }, [evChargers, evChargersRef, sensorVisibility.evChargers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    heatStressRef.current = new globalThis.Map(heatStress.map((station) => [station.id, station]));
    const source = map.getSource("heat-stress-data") as maplibregl.GeoJSONSource | undefined;
    source?.setData(buildHeatStressGeoJson(heatStress, sensorVisibility.heatStress));
  }, [heatStress, heatStressRef, sensorVisibility.heatStress]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    windRef.current = new globalThis.Map(wind.map((station) => [station.id, station]));
    const source = map.getSource("wind-data") as maplibregl.GeoJSONSource | undefined;
    source?.setData(buildWindGeoJson(wind, sensorVisibility.wind));
  }, [wind, windRef, sensorVisibility.wind]);

  useEffect(() => {
    taxiCoordsRef.current = taxiCoordinates;
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource("taxis-data") as maplibregl.GeoJSONSource | undefined;
    source?.setData(buildTaxisGeoJson(taxiCoordinates, sensorVisibility.taxis));
  }, [taxiCoordinates, sensorVisibility.taxis]);

  useEffect(() => {
    airQualityOverlayRef.current = airQualityOverlay;
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource("air-quality-regions") as
      | maplibregl.GeoJSONSource
      | undefined;
    source?.setData(buildAirQualityGeoJson(airQualityOverlay));
  }, [airQualityOverlay]);

  useEffect(() => {
    rainOverlayRef.current = rainOverlay;
    const map = mapRef.current;
    if (!map) return;
    const patchSource = map.getSource("rain-areas") as
      | maplibregl.GeoJSONSource
      | undefined;
    patchSource?.setData(buildRainPatchesGeoJson(rainOverlay, geoFilterRef.current));
    const labelSource = map.getSource("rain-area-labels") as
      | maplibregl.GeoJSONSource
      | undefined;
    labelSource?.setData(buildRainLabelsGeoJson(rainOverlay, geoFilterRef.current));
  }, [rainOverlay, forecastGeometry.map]);

  return { containerRef, mapInitError };
}

export default function Map(props: MapProps) {
  const { containerRef, mapInitError } = useMapController(props);

  if (mapInitError) {
    return (
      <div className="grid h-full w-full place-items-center border border-line bg-surface p-4">
        <div className="max-w-sm text-center">
          <div className="text-[10px] uppercase tracking-[0.12em] text-warning">
            Map unavailable
          </div>
          <div className="mt-1.5 text-xs leading-relaxed text-muted">
            The interactive map could not start on this device (MapLibre needs
            WebGL2). Live data panels below remain active.
          </div>
        </div>
      </div>
    );
  }

  return <div ref={containerRef} className="h-full w-full" />;
}

