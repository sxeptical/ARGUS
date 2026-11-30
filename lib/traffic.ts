/**
 * Pure domain helpers for LTA Traffic Speed Bands (expressway congestion)
 * and Estimated Travel Times (checkpoint & expressway corridors).
 */
import type { PopupLine, AvailabilityTone } from "@/lib/mobility";
import type { ExpresswayTravelTimeSegment, TrafficSpeedBand } from "@/types";

export type SpeedBandTone = AvailabilityTone;

export const CHECKPOINT_LOCATIONS = {
  woodlands: {
    id: "woodlands" as const,
    label: "Woodlands Checkpoint",
    shortLabel: "Woodlands",
    lat: 1.4469,
    lng: 103.769,
    zoom: 13,
  },
  tuas: {
    id: "tuas" as const,
    label: "Tuas Checkpoint",
    shortLabel: "Tuas",
    lat: 1.3492,
    lng: 103.6361,
    zoom: 13,
  },
} as const;

export type CheckpointId = keyof typeof CHECKPOINT_LOCATIONS;

const EXPRESSWAY_NAME_RE =
  /^(?:PIE|AYE|CTE|ECP|BKE|SLE|TPE|KJE|KPE|MCE|NSC|PAN[- ]ISLAND EXPRESSWAY|AYER RAJAH EXPRESSWAY|CENTRAL EXPRESSWAY|EAST COAST PARKWAY|BUKIT TIMAH EXPRESSWAY|SELETAR EXPRESSWAY|TAMPINES EXPRESSWAY|KRANJI EXPRESSWAY|KALLANG[- ]PAYA LEBAR EXPRESSWAY|MARINA COASTAL EXPRESSWAY|NORTH[- ]SOUTH CORRIDOR)$/i;

/**
 * LTA marks expressways as RoadCategory "1" (v3) or "A" (v4).
 * Fall back to exact expressway road names only when category is absent.
 */
export const isExpresswaySpeedBand = (
  roadCategory: string,
  roadName: string,
): boolean => {
  const category = roadCategory.trim().toUpperCase();
  if (category === "1" || category === "A") return true;
  if (!category) return EXPRESSWAY_NAME_RE.test(roadName.trim());
  return false;
};

/** Full LTA road names for the expressway acronyms used by EstTravelTimes. */
const EXPRESSWAY_FULL_NAMES: Readonly<Record<string, string>> = {
  PIE: "PAN ISLAND EXPRESSWAY",
  AYE: "AYER RAJAH EXPRESSWAY",
  CTE: "CENTRAL EXPRESSWAY",
  ECP: "EAST COAST PARKWAY",
  BKE: "BUKIT TIMAH EXPRESSWAY",
  SLE: "SELETAR EXPRESSWAY",
  TPE: "TAMPINES EXPRESSWAY",
  KJE: "KRANJI EXPRESSWAY",
  KPE: "KALLANG PAYA LEBAR EXPRESSWAY",
  MCE: "MARINA COASTAL EXPRESSWAY",
  NSC: "NORTH SOUTH CORRIDOR",
};

const normalizeRoadName = (name: string): string =>
  name.trim().toUpperCase().replace(/-/g, " ");

/**
 * Does one speed-band link belong to the expressway selected in the travel
 * times filter? Accepts the acronym and the full road name on either side,
 * since v3 and v4 feeds name roads differently. "ALL" matches everything.
 */
export const speedBandMatchesExpressway = (
  band: Pick<TrafficSpeedBand, "roadName">,
  expressway: string,
): boolean => {
  const target = normalizeRoadName(expressway);
  if (!target || target === "ALL") return true;
  const name = normalizeRoadName(band.roadName);
  return (
    name === target ||
    name === EXPRESSWAY_FULL_NAMES[target] ||
    EXPRESSWAY_FULL_NAMES[name] === target
  );
};

/**
 * Expressway congestion tone from LTA's 1–8 speed band:
 * - Band 1–2 (0–19 km/h): heavy congestion (danger)
 * - Band 3–5 (20–49 km/h): slow traffic (warning)
 * - Band 6–8 (50+ km/h): smooth flow (success)
 */
export const speedBandTone = (speedBand: number): SpeedBandTone => {
  if (!Number.isFinite(speedBand) || speedBand < 1) return "muted";
  if (speedBand <= 2) return "danger";
  if (speedBand <= 5) return "warning";
  return "success";
};

export const speedBandStatusLabel = (tone: SpeedBandTone): string => {
  switch (tone) {
    case "danger":
      return "Heavy congestion";
    case "warning":
      return "Slow traffic";
    case "success":
      return "Smooth flow";
    default:
      return "Unknown speed";
  }
};

export const formatSpeedRange = (band: TrafficSpeedBand): string => {
  if (band.speedBand >= 8 || band.minSpeedKmh >= 70) {
    return `${band.minSpeedKmh}+ km/h · Band ${band.speedBand}`;
  }
  return `${band.minSpeedKmh}–${band.maxSpeedKmh} km/h · Band ${band.speedBand}`;
};

export const describeSpeedBand = (band: TrafficSpeedBand): PopupLine[] => {
  const tone = speedBandTone(band.speedBand);
  return [
    { text: band.roadName, kind: "name" },
    { text: speedBandStatusLabel(tone), kind: "status", tone },
    { text: formatSpeedRange(band), kind: "count" },
    { text: "Live from LTA · updates every 5 minutes", kind: "hint" },
  ];
};

/** Convert ALL-CAPS LTA junction names into readable title case while preserving acronyms. */
const PRESERVE_UPPER = new Set([
  "AYE",
  "BKE",
  "CTE",
  "ECP",
  "KJE",
  "KPE",
  "MCE",
  "NSC",
  "PIE",
  "SLE",
  "TPE",
  "AVE",
  "RD",
  "ST",
  "DR",
  "PK",
  "CRES",
  "LINK",
  "CTRL",
  "INT",
  "I/C",
  "JB",
]);

export const formatJunctionName = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed
    .split(/(\s+|\/|-)/)
    .map((part) => {
      if (!part || /^(\s+|\/|-)$/.test(part)) return part;
      const upper = part.toUpperCase();
      if (PRESERVE_UPPER.has(upper)) return upper;
      return upper[0] + upper.slice(1).toLowerCase();
    })
    .join("");
};

export interface TravelTimeCorridor {
  readonly id: string;
  readonly expressway: string;
  readonly direction: 1 | 2;
  readonly farEndPoint: string;
  readonly startPoint: string;
  readonly endPoint: string;
  readonly totalMinutes: number;
  readonly segments: ReadonlyArray<ExpresswayTravelTimeSegment>;
}

export interface CheckpointTravelTime {
  readonly checkpoint: CheckpointId;
  readonly label: string;
  readonly shortLabel: string;
  readonly expressway: string;
  readonly corridor: TravelTimeCorridor;
  readonly lat: number;
  readonly lng: number;
  readonly zoom: number;
}

/**
 * Group EstTravelTimes segments by (expressway, direction, farEndPoint) and sum
 * segment minutes to get each corridor's total estimated travel time.
 */
export const buildTravelTimeCorridors = (
  segments: ReadonlyArray<ExpresswayTravelTimeSegment>,
): TravelTimeCorridor[] => {
  const grouped = new Map<string, ExpresswayTravelTimeSegment[]>();
  for (const segment of segments) {
    const key = `${segment.expressway}|${segment.direction}|${segment.farEndPoint.toUpperCase()}`;
    const list = grouped.get(key);
    if (list) list.push(segment);
    else grouped.set(key, [segment]);
  }

  const corridors: TravelTimeCorridor[] = [];
  for (const [id, list] of grouped) {
    const first = list[0];
    const last = list[list.length - 1];
    const totalMinutes = list.reduce((sum, item) => sum + item.estTimeMin, 0);
    corridors.push({
      id,
      expressway: first.expressway,
      direction: first.direction,
      farEndPoint: first.farEndPoint,
      startPoint: first.startPoint,
      endPoint: last.endPoint,
      totalMinutes,
      segments: list,
    });
  }

  return corridors.sort(
    (a, b) =>
      a.expressway.localeCompare(b.expressway, "en-SG") ||
      a.direction - b.direction ||
      a.farEndPoint.localeCompare(b.farEndPoint, "en-SG"),
  );
};

const matchesCheckpoint = (corridor: TravelTimeCorridor, pattern: RegExp): boolean =>
  pattern.test(corridor.farEndPoint) || pattern.test(corridor.endPoint);

/**
 * Pick the primary Woodlands and Tuas checkpoint corridors from the expressway
 * travel time list. Prefers corridors whose FarEndPoint explicitly names the
 * checkpoint (e.g. "WOODLANDS CHECKPOINT" / "TUAS CHECKPOINT"), falling back
 * to corridors ending at Woodlands / Tuas.
 */
export const extractCheckpointTravelTimes = (
  corridors: ReadonlyArray<TravelTimeCorridor>,
): CheckpointTravelTime[] => {
  const pick = (
    checkpoint: CheckpointId,
    exactRe: RegExp,
    broadRe: RegExp,
    preferredExpressway: string,
  ): CheckpointTravelTime | null => {
    const exact = corridors.filter((c) => matchesCheckpoint(c, exactRe));
    const candidates =
      exact.length > 0
        ? exact
        : corridors.filter((c) => matchesCheckpoint(c, broadRe));
    if (candidates.length === 0) return null;

    const chosen =
      candidates.find((c) => c.expressway === preferredExpressway) ??
      candidates.reduce((best, item) =>
        item.totalMinutes > best.totalMinutes ? item : best,
      );
    const meta = CHECKPOINT_LOCATIONS[checkpoint];
    return {
      checkpoint,
      label: meta.label,
      shortLabel: meta.shortLabel,
      expressway: chosen.expressway,
      corridor: chosen,
      lat: meta.lat,
      lng: meta.lng,
      zoom: meta.zoom,
    };
  };

  const results: CheckpointTravelTime[] = [];
  const woodlands = pick(
    "woodlands",
    /woodlands\s+checkpoint/i,
    /\bwoodlands\b/i,
    "BKE",
  );
  if (woodlands) results.push(woodlands);

  const tuas = pick("tuas", /tuas\s+checkpoint/i, /\btuas\b/i, "AYE");
  if (tuas) results.push(tuas);

  return results;
};

/** Highlight elevated per-segment travel times on expressway corridors. */
export const corridorTone = (corridor: TravelTimeCorridor): SpeedBandTone => {
  if (corridor.segments.length === 0) return "muted";
  const avgPerSegment = corridor.totalMinutes / corridor.segments.length;
  if (avgPerSegment >= 6 || corridor.totalMinutes >= 35) return "danger";
  if (avgPerSegment >= 3.5 || corridor.totalMinutes >= 20) return "warning";
  return "success";
};
