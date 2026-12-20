import { FALLBACK_FORECAST_AREAS } from "@/lib/data/forecast-areas";
import { MRT_STATION_GEOJSON } from "@/lib/map-features";
import { PCD_TRAIN_LINES, stationNameForCode } from "@/lib/train-crowds";
import type {
  AirRegionKey,
  RegionalAirReadings,
  TrafficIncident,
  TrainServiceAlert,
  WeatherAlerts,
  WeatherData,
  WeatherFeed,
} from "@/types";

export type SignalCategory = "rail" | "road" | "weather" | "storm";

export type SignalLocation = {
  readonly lat: number;
  readonly lng: number;
  readonly zoom: number;
};

export type SignalRow = {
  /** Stable across polls, so notifications can tell new signals from known ones. */
  id: string;
  category: SignalCategory;
  tone: "danger" | "warning" | "info" | "muted";
  text: string;
  /** Alert heading when the category covers several kinds, e.g. lightning vs rain. */
  title?: string;
  /** Map target to fly to when the user clicks this signal. */
  location?: SignalLocation;
};

const FORECAST_AREA_BY_LOWER = new Map(
  FALLBACK_FORECAST_AREAS.map((area) => [area.name.toLowerCase(), area]),
);

const MRT_STATION_COORD_BY_LOWER = new Map<string, { lat: number; lng: number }>();
const MRT_LINE_COORDS_BY_LOWER = new Map<string, Array<{ lat: number; lng: number }>>();
for (const feature of MRT_STATION_GEOJSON.features) {
  const [lng, lat] = feature.geometry.coordinates;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
  const stationKey = feature.properties.name.toLowerCase();
  if (!MRT_STATION_COORD_BY_LOWER.has(stationKey)) {
    MRT_STATION_COORD_BY_LOWER.set(stationKey, { lat, lng });
  }
  const lineKey = feature.properties.line.toLowerCase();
  const list = MRT_LINE_COORDS_BY_LOWER.get(lineKey) ?? [];
  list.push({ lat, lng });
  MRT_LINE_COORDS_BY_LOWER.set(lineKey, list);
}

const AIR_REGION_CENTERS: Readonly<Record<AirRegionKey, { lat: number; lng: number }>> = {
  north: { lat: 1.41803, lng: 103.82 },
  south: { lat: 1.29587, lng: 103.82 },
  east: { lat: 1.35735, lng: 103.94 },
  west: { lat: 1.35735, lng: 103.7 },
  central: { lat: 1.35735, lng: 103.82 },
};

function centroidOf(coords: ReadonlyArray<{ lat: number; lng: number }>): { lat: number; lng: number } | null {
  if (coords.length === 0) return null;
  let latSum = 0;
  let lngSum = 0;
  for (const coord of coords) {
    latSum += coord.lat;
    lngSum += coord.lng;
  }
  return { lat: latSum / coords.length, lng: lngSum / coords.length };
}

function resolveAreaLocation(areas: readonly string[]): SignalLocation | undefined {
  for (const name of areas) {
    const area = FORECAST_AREA_BY_LOWER.get(name.trim().toLowerCase());
    if (area) return { lat: area.lat, lng: area.lng, zoom: 13 };
  }
  return undefined;
}

function resolveIncidentLocation(incident: TrafficIncident): SignalLocation | undefined {
  if (!Number.isFinite(incident.lat) || !Number.isFinite(incident.lng)) return undefined;
  return { lat: incident.lat, lng: incident.lng, zoom: 15 };
}

function resolveRailLocation(alert: TrainServiceAlert): SignalLocation | undefined {
  const seen = new Set<string>();
  const stationCoords: Array<{ lat: number; lng: number }> = [];
  for (const entry of alert.affectedStations) {
    const resolved = stationNameForCode(entry) ?? entry.trim();
    const key = resolved.toLowerCase();
    if (!key || seen.has(key)) continue;
    const coord = MRT_STATION_COORD_BY_LOWER.get(key);
    if (coord) {
      seen.add(key);
      stationCoords.push(coord);
    }
  }
  const stationCenter = centroidOf(stationCoords);
  if (stationCenter) {
    return {
      lat: stationCenter.lat,
      lng: stationCenter.lng,
      zoom: stationCoords.length === 1 ? 15 : 13.5,
    };
  }

  const lineCoords: Array<{ lat: number; lng: number }> = [];
  for (const line of alert.affectedLines) {
    const trimmed = line.trim();
    const displayName = PCD_TRAIN_LINES[trimmed.toUpperCase()] ?? trimmed;
    const coords = MRT_LINE_COORDS_BY_LOWER.get(displayName.toLowerCase());
    if (coords) lineCoords.push(...coords);
  }
  const lineCenter = centroidOf(lineCoords);
  if (lineCenter) {
    return { lat: lineCenter.lat, lng: lineCenter.lng, zoom: 12.5 };
  }
  return undefined;
}

function resolvePsiLocation(regions: RegionalAirReadings | undefined): SignalLocation | undefined {
  if (!regions) return undefined;
  let best: { key: AirRegionKey; value: number } | null = null;
  for (const key of Object.keys(AIR_REGION_CENTERS) as AirRegionKey[]) {
    const value = regions[key];
    if (typeof value === "number" && Number.isFinite(value) && (!best || value > best.value)) {
      best = { key, value };
    }
  }
  if (!best) return undefined;
  const center = AIR_REGION_CENTERS[best.key];
  return { lat: center.lat, lng: center.lng, zoom: 12 };
}

const listAreas = (areas: readonly string[]): string => {
  if (areas.length === 0) return "Singapore";
  if (areas.length <= 3) return areas.join(", ");
  return `${areas.slice(0, 3).join(", ")} +${areas.length - 3} more`;
};

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

// Ids are fixed per kind: a storm is one alert while it lasts, and a new one
// only after it has cleared.
const LIGHTNING_SIGNAL_ID = "storm:lightning";
const HEAVY_RAIN_SIGNAL_ID = "storm:heavy-rain";
const PSI_SIGNAL_ID = "weather:psi-unhealthy";

/**
 * Weather feeds whose absence hides a signal, mapped to the ids held while
 * they are missing. Only psi qualifies: the weather signal comes solely
 * from PSI, while forecast feeds rainOutlook's next two hours,
 * twentyFourHour feeds its periods, and temperature, humidity, uv, pm25
 * and fourDay are display-only — none of them can clear a signal.
 */
const WEATHER_FEED_SIGNAL_IDS: Partial<Record<WeatherFeed, readonly string[]>> = {
  psi: [PSI_SIGNAL_ID],
};

/**
 * Signals whose feed failed or stalled this round, so whether they are still
 * active is unknown. Notifications keep these rather than treating them as
 * cleared, which would re-alert the same storm once the feed recovers.
 * `weather.missingFeeds` does the same for signals behind the weather
 * snapshot: a missing PSI feed holds the unhealthy-PSI id until a present
 * PSI reading says it cleared.
 */
export function unknownSignalIds(
  alerts: WeatherAlerts | undefined,
  weather?: Pick<WeatherData, "missingFeeds">,
): ReadonlySet<string> {
  const ids = new Set<string>();
  if (alerts) {
    if (!alerts.lightning) ids.add(LIGHTNING_SIGNAL_ID);
    if (!alerts.rain) ids.add(HEAVY_RAIN_SIGNAL_ID);
  }
  for (const feed of weather?.missingFeeds ?? []) {
    for (const id of WEATHER_FEED_SIGNAL_IDS[feed] ?? []) ids.add(id);
  }
  return ids;
}

function stormSignals(alerts: WeatherAlerts | undefined): SignalRow[] {
  const rows: SignalRow[] = [];
  const lightning = alerts?.lightning;
  if (lightning && lightning.strikes > 0) {
    const location = resolveAreaLocation(lightning.areas);
    rows.push({
      id: LIGHTNING_SIGNAL_ID,
      category: "storm",
      title: "Lightning",
      // Cloud-to-ground strikes are the ones that hit people outdoors.
      tone: lightning.groundStrikes > 0 ? "danger" : "warning",
      text: `Near ${listAreas(lightning.areas)}: ${plural(lightning.strikes, "strike")}${
        lightning.groundStrikes > 0 ? ` (${lightning.groundStrikes} to ground)` : ""
      } in 30 min`,
      ...(location ? { location } : {}),
    });
  }
  const rain = alerts?.rain;
  // The wettest gauge is also the heaviest, so `peakMm` is the heavy total.
  if (rain && rain.heavyAreas.length > 0) {
    const location = resolveAreaLocation(rain.heavyAreas);
    rows.push({
      id: HEAVY_RAIN_SIGNAL_ID,
      category: "storm",
      title: "Heavy rain",
      tone: "warning",
      text: `${listAreas(rain.heavyAreas)}: up to ${rain.peakMm} mm in 15 min`,
      ...(location ? { location } : {}),
    });
  }
  return rows;
}

function conciseMessage(message: string): string {
  const fragment = message.trim().split(/[.!?](?:\s|$)/, 1)[0]?.trim() ?? "";
  return (fragment || message.trim()).slice(0, 100);
}

function incidentTone(type: string): SignalRow["tone"] {
  if (type === "Accident") return "danger";
  if (type === "Vehicle Breakdown" || type === "Heavy Traffic") return "warning";
  return "muted";
}

// The message is left out because LTA rewords it as a disruption progresses.
function railSignalId(alert: TrainServiceAlert): string {
  const lines =
    alert.affectedLines.length > 0
      ? [...alert.affectedLines].sort().join(",")
      : "network";
  return `rail:${lines}:${alert.startTime ?? "unknown"}`;
}

export function buildSignalDigest(input: {
  trainAlerts: TrainServiceAlert[];
  incidents: TrafficIncident[];
  weather: WeatherData;
  weatherAlerts?: WeatherAlerts;
}): SignalRow[] {
  const rail = input.trainAlerts
    .filter((alert) => alert.status === "disrupted")
    .map((alert) => {
      const location = resolveRailLocation(alert);
      return {
        id: railSignalId(alert),
        category: "rail" as const,
        tone: "danger" as const,
        text: `${alert.affectedLines.length > 0 ? alert.affectedLines.join(", ") : "MRT Network"}: ${conciseMessage(alert.message)}`,
        ...(location ? { location } : {}),
      };
    });
  const road = input.incidents.map((incident) => {
    const location = resolveIncidentLocation(incident);
    return {
      id: `road:${incident.id}`,
      category: "road" as const,
      tone: incidentTone(incident.type),
      text: incident.message,
      ...(location ? { location } : {}),
    };
  });
  const { psi, psiStatus, psiRegions } = input.weather;
  const psiLocation = resolvePsiLocation(psiRegions);
  // NEA's "Unhealthy" starts above PSI 100; alert from there upwards.
  const weather =
    psi !== null && psi > 100
      ? [{
          // Not keyed on the reading, so only crossing the threshold is new.
          id: PSI_SIGNAL_ID,
          category: "weather" as const,
          tone: "danger" as const,
          text: `PSI ${psi} (${psiStatus})`,
          ...(psiLocation ? { location: psiLocation } : {}),
        }]
      : [];
  // Storms sit right after rail: they outrank a long list of road incidents.
  return [...rail, ...stormSignals(input.weatherAlerts), ...road, ...weather];
}
