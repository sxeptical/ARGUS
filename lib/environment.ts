/**
 * Pure normalizers and formatting helpers for NEA Heat Stress (WBGT),
 * Wind Vectors, and data.gov.sg Taxi Availability feeds.
 */
import type {
  DataGovTaxiAvailabilityResponse,
  DataGovWbgtResponse,
  DataGovWindResponse,
} from "@/types/schemas";
import type {
  HeatStressLevel,
  HeatStressStation,
  TaxiAvailability,
  WindStation,
} from "@/types";

const COMPASS_16 = [
  "N",
  "NNE",
  "NE",
  "ENE",
  "E",
  "ESE",
  "SE",
  "SSE",
  "S",
  "SSW",
  "SW",
  "WSW",
  "W",
  "WNW",
  "NW",
  "NNW",
] as const;

const KNOTS_TO_KMH = 1.852;

/** Convert meteorological wind bearing (degrees) to a 16-point compass rose label. */
export function degreesToCompass(deg: number): string {
  if (!Number.isFinite(deg)) return "—";
  const normalized = ((deg % 360) + 360) % 360;
  const index = Math.round(normalized / 22.5) % 16;
  return COMPASS_16[index];
}

export function knotsToKmh(knots: number): number {
  return Math.round(knots * KNOTS_TO_KMH * 10) / 10;
}

/**
 * NEA WBGT heat stress bands:
 * - Low: < 31.0 °C
 * - Moderate: 31.0 – 32.9 °C
 * - High: >= 33.0 °C
 */
export function classifyWbgtLevel(
  wbgt: number,
  apiLabel?: string | null,
): HeatStressLevel {
  const normalized = apiLabel?.trim().toLowerCase();
  if (normalized === "high") return "high";
  if (normalized === "moderate") return "moderate";
  if (normalized === "low") return "low";
  if (wbgt >= 33) return "high";
  if (wbgt >= 31) return "moderate";
  return "low";
}

export function heatStressAdvisory(level: HeatStressLevel): string {
  switch (level) {
    case "high":
      return "High heat stress — minimise outdoor exertion, rest in shade every 15 min.";
    case "moderate":
      return "Moderate heat stress — hydrate frequently and take shade breaks.";
    case "low":
      return "Low heat stress — normal outdoor conditions.";
  }
}

/**
 * Normalize NEA WBGT response across both `data.records[].item.readings[]` and
 * `data.stations`/`stationMetadata` + `data.readings[]` payload formats.
 */
export function normalizeHeatStress(
  response: DataGovWbgtResponse,
): HeatStressStation[] {
  const byId = new Map<string, HeatStressStation>();

  const records = response.data.records ?? [];
  if (records.length > 0) {
    const newest = [...records].sort(
      (a, b) => Date.parse(b.datetime ?? "") - Date.parse(a.datetime ?? ""),
    )[0];
    const observedAt = newest?.datetime ?? newest?.updatedTimestamp ?? null;
    for (const reading of newest?.item?.readings ?? []) {
      const id = reading.station?.id ?? reading.stationId;
      const wbgt = reading.wbgt ?? reading.value;
      const lat = reading.location?.latitude;
      const lng = reading.location?.longitude ?? reading.location?.longtitude;
      if (
        !id ||
        wbgt === undefined ||
        !Number.isFinite(wbgt) ||
        lat === undefined ||
        lng === undefined ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lng)
      ) {
        continue;
      }
      byId.set(id, {
        id,
        name: reading.station?.name?.trim() || reading.station?.townCenter?.trim() || id,
        lat,
        lng,
        wbgt: Math.round(wbgt * 10) / 10,
        level: classifyWbgtLevel(wbgt, reading.heatStress),
        observedAt: reading.datetime ?? observedAt,
      });
    }
    if (byId.size > 0) {
      return [...byId.values()].sort((a, b) => b.wbgt - a.wbgt || a.name.localeCompare(b.name, "en-SG"));
    }
  }

  const stationLookup = new Map<string, { name: string; lat: number; lng: number }>();
  for (const station of response.data.stations ?? []) {
    const loc = station.location ?? station.labelLocation;
    if (!loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) continue;
    stationLookup.set(station.id, {
      name: station.name?.trim() || station.id,
      lat: loc.latitude,
      lng: loc.longitude,
    });
  }
  for (const station of response.data.stationMetadata ?? []) {
    if (!Number.isFinite(station.latitude) || !Number.isFinite(station.longitude)) continue;
    stationLookup.set(station.id, {
      name: station.name?.trim() || station.id,
      lat: station.latitude,
      lng: station.longitude,
    });
  }

  const readings = response.data.readings ?? [];
  const latest = [...readings].sort(
    (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
  )[0];
  for (const item of latest?.data ?? []) {
    const meta = stationLookup.get(item.stationId);
    if (!meta || !Number.isFinite(item.value)) continue;
    const wbgt = Math.round(item.value * 10) / 10;
    byId.set(item.stationId, {
      id: item.stationId,
      name: meta.name,
      lat: meta.lat,
      lng: meta.lng,
      wbgt,
      level: classifyWbgtLevel(wbgt),
      observedAt: latest?.timestamp ?? null,
    });
  }

  return [...byId.values()].sort(
    (a, b) => b.wbgt - a.wbgt || a.name.localeCompare(b.name, "en-SG"),
  );
}

/**
 * Pair the latest NEA wind-speed (knots) and wind-direction (degrees) readings
 * per station. Stations missing either speed or direction are omitted.
 */
export function normalizeWindStations(
  speedResponse: DataGovWindResponse,
  directionResponse: DataGovWindResponse,
): WindStation[] {
  const stationMeta = new Map<string, { name: string; lat: number; lng: number }>();
  for (const station of [...speedResponse.data.stations, ...directionResponse.data.stations]) {
    const loc = station.location ?? station.labelLocation;
    if (!loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) continue;
    if (!stationMeta.has(station.id)) {
      stationMeta.set(station.id, {
        name: station.name?.trim() || station.id,
        lat: loc.latitude,
        lng: loc.longitude,
      });
    }
  }

  const latestSpeed = [...speedResponse.data.readings].sort(
    (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
  )[0];
  const latestDirection = [...directionResponse.data.readings].sort(
    (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
  )[0];
  if (!latestSpeed || !latestDirection) return [];

  const directionByStation = new Map<string, number>();
  for (const entry of latestDirection.data) {
    if (Number.isFinite(entry.value)) {
      directionByStation.set(entry.stationId, entry.value);
    }
  }

  const observedAt = latestSpeed.timestamp || latestDirection.timestamp || null;
  const results: WindStation[] = [];
  for (const entry of latestSpeed.data) {
    if (!Number.isFinite(entry.value)) continue;
    const dir = directionByStation.get(entry.stationId);
    const meta = stationMeta.get(entry.stationId);
    if (dir === undefined || !meta) continue;
    const normalizedDeg = ((Math.round(dir) % 360) + 360) % 360;
    const speedKnots = Math.round(entry.value * 10) / 10;
    results.push({
      id: entry.stationId,
      name: meta.name,
      lat: meta.lat,
      lng: meta.lng,
      speedKnots,
      speedKmh: knotsToKmh(speedKnots),
      directionDeg: normalizedDeg,
      compass: degreesToCompass(normalizedDeg),
      observedAt,
    });
  }

  return results.sort((a, b) => b.speedKnots - a.speedKnots || a.name.localeCompare(b.name, "en-SG"));
}

/** Normalize data.gov.sg GeoJSON MultiPoint taxi availability payload. */
export function normalizeTaxiAvailability(
  response: DataGovTaxiAvailabilityResponse,
): TaxiAvailability {
  const feature = response.features[0];
  if (!feature) {
    return { timestamp: null, count: 0, coordinates: [] };
  }
  const coordinates = feature.geometry.coordinates.filter(
    ([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat),
  );
  return {
    timestamp: feature.properties?.timestamp ?? null,
    count: feature.properties?.taxi_count ?? coordinates.length,
    coordinates,
  };
}
