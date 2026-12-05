/**
 * Lazy loader for the NParks recreation bundle.
 *
 * The full geometry is ~1.2 MB, and none of the four layers visible on first
 * load is a park, so it is fetched the first time the parks layer is shown
 * (including a persisted preference or a shared view link). The raw bundle
 * still lives in public/, so the deployed copy exists either way; this only
 * keeps it out of the JavaScript graph.
 *
 * The promise is cached at module level, so toggling the layer, changing the
 * theme (which remounts the map) or reopening a focus dialog never refetches.
 * A failed fetch is not cached as success: `retryParksData` clears the error
 * and tries again.
 */
import { areaHectares, buildParkSearchResults, formatParkName, parkLabelPoint } from "@/lib/parks";
import { featuresTouchingRadius, type GeoFilter } from "@/lib/geo-filter";
import { verifyDataHash, versionedUrl } from "@/lib/data-version";
import type { MapSearchResult, ParksGeoJson } from "@/types";

export type ParksLoadStatus = "idle" | "loading" | "ready" | "error";

export type ParksData = {
  readonly geojson: ParksGeoJson;
  /** One label point per park area. */
  readonly labels: {
    readonly type: "FeatureCollection";
    readonly features: ReadonlyArray<{
      type: "Feature";
      properties: { name: string; areaHa: number };
      geometry: { type: "Point"; coordinates: [number, number] };
    }>;
  };
  readonly parkFeatures: ParksGeoJson["features"];
  readonly searchResults: ReadonlyArray<MapSearchResult>;
};

export type ParksSnapshot = {
  readonly status: ParksLoadStatus;
  readonly data: ParksData | null;
  readonly error: string | null;
};

export function validateParksGeoJson(value: unknown): value is ParksGeoJson {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<ParksGeoJson>;
  return data.type === "FeatureCollection" && Array.isArray(data.features) && data.features.every((feature) => {
    const properties = feature?.properties;
    return ["park", "pcn", "trail"].includes(properties?.kind) && typeof properties?.name === "string" && properties.name.length > 0;
  });
}

/** Validate, then apply the display transforms the map and search expect. */
export function buildParksData(value: unknown): ParksData {
  if (!validateParksGeoJson(value)) throw new Error("Invalid parks geometry bundle");
  // NParks names are often all-caps abbreviations ("ADMIRALTY PK"); expose
  // readable names everywhere, and each park's size for labels and popups.
  const geojson: ParksGeoJson = {
    type: "FeatureCollection",
    features: value.features.map((feature) => {
      const { kind, name, park } = feature.properties;
      return {
        ...feature,
        properties: {
          ...feature.properties,
          name: formatParkName(name),
          ...(park ? { park: formatParkName(park) } : {}),
          ...(kind === "park" ? { areaHa: Math.round(areaHectares(feature.geometry) * 10) / 10 } : {}),
        },
      };
    }),
  };
  const parkFeatures = geojson.features.filter((feature) => feature.properties.kind === "park");
  const labels = {
    type: "FeatureCollection" as const,
    features: parkFeatures.flatMap((feature) => {
      const point = parkLabelPoint(feature.geometry);
      return point
        ? [{
            type: "Feature" as const,
            properties: { name: feature.properties.name, areaHa: feature.properties.areaHa ?? 0 },
            geometry: { type: "Point" as const, coordinates: point },
          }]
        : [];
    }),
  };
  return {
    geojson,
    labels,
    parkFeatures,
    searchResults: buildParkSearchResults(geojson),
  };
}

let snapshot: ParksSnapshot = { status: "idle", data: null, error: null };
let inflight: Promise<ParksData> | null = null;
const listeners = new Set<() => void>();

/**
 * Number of park areas touching a radius, using the same geometry test as the
 * pre-lazy layer count. Kept here so the dashboard and tests share it.
 */
export function countParkAreas(data: ParksData, geoFilter: GeoFilter | null): number {
  return featuresTouchingRadius(data.parkFeatures, geoFilter).length;
}

function publish(next: ParksSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function subscribeParks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getParksSnapshot(): ParksSnapshot {
  return snapshot;
}

export function loadParksData(): Promise<ParksData> {
  if (snapshot.status === "ready" && snapshot.data) return Promise.resolve(snapshot.data);
  if (inflight) return inflight;
  publish({ status: "loading", data: snapshot.data, error: null });
  inflight = fetch(versionedUrl("/parks-geometry.json", "parks"))
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    })
    .then(async (text) => {
      await verifyDataHash(text, "parks");
      const data = buildParksData(JSON.parse(text));
      publish({ status: "ready", data, error: null });
      return data;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error && error.message ? error.message : "Could not load parks";
      publish({ status: "error", data: snapshot.data, error: message });
      throw error;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Clear the failure and fetch again; already-loaded data is kept. */
export function retryParksData(): Promise<ParksData> {
  if (snapshot.status === "ready" && snapshot.data) return Promise.resolve(snapshot.data);
  publish({ status: "idle", data: snapshot.data, error: null });
  return loadParksData();
}
