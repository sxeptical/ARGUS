/**
 * Pure indexing helpers for the static amenity registry. A build-time
 * generator uses these to freeze collision groups, display offsets, filter
 * chips and radius counts, so the runtime never needs the full place records
 * until a layer is switched on. Tests recompute the same values from the full
 * bundles and compare them with the generated output.
 */
import type { AmenityType } from "@/types";

/** Points this close (centre to centre) are treated as one on-map collision. */
export const AMENITY_COINCIDENCE_THRESHOLD_M = 10;
/** Display-only radius of the ring drawn around a collision group. */
export const AMENITY_COLLISION_RADIUS_M = 24;
/** Keep ring members at least this far apart, widening the ring for big groups. */
export const AMENITY_COLLISION_SPACING_M = 12;
const METRES_PER_DEGREE_LAT = (Math.PI / 180) * 6_371_000;

export type AmenityDisplayPoint = { readonly lat: number; readonly lng: number };

/** Display offsets are keyed per amenity type, since ids are only unique within a type. */
export function amenityDisplayKey(type: string, id: string): string {
  return `${type}:${id}`;
}

export type IndexedPlace = { readonly id: string; readonly lat: number; readonly lng: number };

export type OffsetLayer = {
  readonly type: string;
  readonly places: ReadonlyArray<IndexedPlace>;
};

export type CoLocatedItem = {
  readonly type: string;
  readonly id: string;
  readonly lat: number;
  readonly lng: number;
  readonly key: string;
};

export type IndexedLayerOption = { readonly value: string; readonly label: string; readonly count: number };

export type SubFilterSpec<Place> = {
  readonly label: string;
  readonly of: (place: Place) => string;
  readonly options: ReadonlyArray<string>;
  readonly optionLabel?: Readonly<Record<string, string>>;
  readonly byCount?: boolean;
  readonly first?: string;
  readonly last?: string;
};

function metresBetween(a: AmenityDisplayPoint, b: AmenityDisplayPoint): number {
  const dLat = ((b.lat - a.lat) * Math.PI) / 180 * 6_371_000;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180 * 6_371_000 * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
}

/**
 * Group points within `thresholdM` of each other across every layer. Only
 * groups of two or more come back; members are in registry order, then id,
 * so the result is independent of source order.
 */
export function groupCoLocated(layers: ReadonlyArray<OffsetLayer>, thresholdM: number): CoLocatedItem[][] {
  const items = layers
    .flatMap((layer, layerIndex) =>
      layer.places.map(({ id, lat, lng }) => ({ type: layer.type, id, lat, lng, layerIndex, key: amenityDisplayKey(layer.type, id) })),
    )
    .sort((a, b) => a.layerIndex - b.layerIndex || a.id.localeCompare(b.id, "en-SG"));

  if (items.length < 2 || thresholdM <= 0) return [];

  // Grid-bucket nearby points so ~5k places stay cheap; bucket by a cell a bit
  // wider than the threshold so every neighbour is in the 3x3 block around it.
  const cellLatDeg = (thresholdM * 1.5) / METRES_PER_DEGREE_LAT;
  let maxAbsLat = 0;
  for (const item of items) maxAbsLat = Math.max(maxAbsLat, Math.abs(item.lat));
  const cellLngDeg = cellLatDeg / Math.max(0.2, Math.cos((Math.min(maxAbsLat, 80) * Math.PI) / 180));
  const buckets = new Map<string, number[]>();
  const cellOf = (lat: number, lng: number) => `${Math.floor(lat / cellLatDeg)}:${Math.floor(lng / cellLngDeg)}`;
  items.forEach((item, index) => {
    const key = cellOf(item.lat, item.lng);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(index);
    else buckets.set(key, [index]);
  });

  // Union-find over every pair within the threshold (transitive, so a cluster
  // of nearby points becomes one group rather than overlapping sub-rings).
  const parent = items.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== index) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  };
  items.forEach((item, index) => {
    const cellLat = Math.floor(item.lat / cellLatDeg);
    const cellLng = Math.floor(item.lng / cellLngDeg);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        for (const other of buckets.get(`${cellLat + dy}:${cellLng + dx}`) ?? []) {
          if (other <= index) continue;
          if (metresBetween(item, items[other]) <= thresholdM) {
            const a = find(index);
            const b = find(other);
            if (a !== b) parent[a] = b;
          }
        }
      }
    }
  });

  const groups = new Map<number, CoLocatedItem[]>();
  items.forEach((item, index) => {
    const root = find(index);
    const group = groups.get(root);
    if (group) group.push(item);
    else groups.set(root, [item]);
  });
  return [...groups.values()].filter((members) => members.length > 1);
}

export function ringOffsets(
  groups: ReadonlyArray<ReadonlyArray<CoLocatedItem>>,
  radiusM: number,
): ReadonlyMap<string, AmenityDisplayPoint> {
  const offsets = new Map<string, AmenityDisplayPoint>();
  for (const members of groups) {
    // Members sit on a ring; enough spacing that each dot keeps its own hit area.
    const ringRadius = Math.max(radiusM, (members.length * AMENITY_COLLISION_SPACING_M) / (2 * Math.PI));
    members.forEach((item, position) => {
      const angle = (2 * Math.PI * position) / members.length;
      const eastM = Math.cos(angle) * ringRadius;
      const northM = Math.sin(angle) * ringRadius;
      const cosLat = Math.max(0.2, Math.cos((item.lat * Math.PI) / 180));
      offsets.set(item.key, {
        lat: item.lat + northM / METRES_PER_DEGREE_LAT,
        lng: item.lng + eastM / (METRES_PER_DEGREE_LAT * cosLat),
      });
    });
  }
  return offsets;
}

export function buildChoices<Place>(
  { of, options, optionLabel, byCount, first, last }: SubFilterSpec<Place>,
  places: ReadonlyArray<Place>,
): IndexedLayerOption[] {
  const counts = new Map<string, number>();
  for (const place of places) {
    const value = of(place);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const pin = (value: string) => (value === first ? -1 : value === last ? 1 : 0);
  return options
    .map((value) => ({ value, label: optionLabel?.[value] ?? value, count: counts.get(value) ?? 0 }))
    .filter((option) => option.count > 0)
    .sort(
      (a, b) =>
        pin(a.value) - pin(b.value) ||
        (byCount ? b.count - a.count || a.value.localeCompare(b.value, "en-SG") : 0),
    );
}

/** Amenity registry order, shared by the generator and the runtime collision map. */
export const AMENITY_INDEX_ORDER: ReadonlyArray<AmenityType> = [
  "mall",
  "hawker",
  "gym",
  "community-club",
  "pharmacy",
  "hotel",
  "heritage",
  "library",
  "supermarket",
  "school",
  "healthcare",
];
