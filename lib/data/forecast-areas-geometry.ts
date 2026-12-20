/**
 * Lazy loader for NEA forecast-area polygons. The minimap needs them for its
 * SVG patches and the main map's rain overlay needs them for clipping, so
 * they are fetched when the weather panel mounts rather than bundled into the
 * initial JavaScript graph. The same JSON already exists in public/.
 */
import { verifyDataHash, versionedUrl } from "@/lib/data-version";

export type ForecastAreaGeometry =
  | { type: "Polygon"; coordinates: number[][][] }
  | { type: "MultiPolygon"; coordinates: number[][][][] };

export type ForecastAreasGeoJson = {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    properties: { name: string };
    geometry: ForecastAreaGeometry;
  }>;
};

export type ForecastGeometryStatus = "idle" | "loading" | "ready" | "error";

export type ForecastGeometrySnapshot = {
  readonly status: ForecastGeometryStatus;
  readonly map: ReadonlyMap<string, ForecastAreaGeometry> | null;
  readonly error: string | null;
};

export function validateForecastAreasGeoJson(
  value: unknown,
): value is ForecastAreasGeoJson {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<ForecastAreasGeoJson>;
  return (
    data.type === "FeatureCollection" &&
    Array.isArray(data.features) &&
    data.features.every((feature) => {
      const name = feature?.properties?.name;
      const type = feature?.geometry?.type;
      return (
        typeof name === "string" &&
        name.length > 0 &&
        (type === "Polygon" || type === "MultiPolygon") &&
        Array.isArray(feature.geometry.coordinates) &&
        feature.geometry.coordinates.length > 0
      );
    })
  );
}

let snapshot: ForecastGeometrySnapshot = { status: "idle", map: null, error: null };
let inflight: Promise<ReadonlyMap<string, ForecastAreaGeometry>> | null = null;
const listeners = new Set<() => void>();

function publish(next: ForecastGeometrySnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function subscribeForecastGeometry(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getForecastGeometrySnapshot(): ForecastGeometrySnapshot {
  return snapshot;
}

export function getForecastAreaGeometryMap(): ReadonlyMap<string, ForecastAreaGeometry> | null {
  return snapshot.map;
}

export function loadForecastAreaGeometry(): Promise<ReadonlyMap<string, ForecastAreaGeometry>> {
  if (snapshot.status === "ready" && snapshot.map) return Promise.resolve(snapshot.map);
  if (inflight) return inflight;
  publish({ status: "loading", map: snapshot.map, error: null });
  inflight = fetch(versionedUrl("/forecast-areas-geometry.json", "forecastGeometry"))
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    })
    .then(async (text) => {
      await verifyDataHash(text, "forecastGeometry");
      const raw = JSON.parse(text) as unknown;
      if (!validateForecastAreasGeoJson(raw)) throw new Error("Invalid forecast-area geometry");
      const map = new Map(
        raw.features.map((feature) => [feature.properties.name.toLowerCase(), feature.geometry] as const),
      );
      publish({ status: "ready", map, error: null });
      return map;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error && error.message ? error.message : "Could not load forecast areas";
      publish({ status: "error", map: snapshot.map, error: message });
      throw error;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function retryForecastAreaGeometry(): Promise<ReadonlyMap<string, ForecastAreaGeometry>> {
  if (snapshot.status === "ready" && snapshot.map) return Promise.resolve(snapshot.map);
  publish({ status: "idle", map: snapshot.map, error: null });
  return loadForecastAreaGeometry();
}
