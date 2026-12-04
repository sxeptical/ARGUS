/**
 * On-demand access to the generated amenity detail index.
 *
 * The first map view only needs each layer's total and its sub-filter chips;
 * those stay in the first-load `amenity-index` module. The per-place rows
 * (needed solely for exact radius counts) and the collision/display offsets
 * (needed once an amenity layer is drawn) live in a separate chunk. It is
 * imported only when a radius filter is active or an amenity layer is first
 * shown, and a failed import can be retried with `retryAmenityIndex`.
 *
 * Until the detail chunk arrives, counts that would need it return `null` so
 * the UI can keep its "…" placeholder. Totals and chip-filtered counts without
 * a radius are still exact from the small summary, so they never wait.
 */
import { AMENITY_TOTAL_COUNTS } from "@/lib/generated/amenity-index";
import {
  AMENITY_COINCIDENCE_THRESHOLD_M,
  AMENITY_COLLISION_RADIUS_M,
  amenityDisplayKey,
  type AmenityDisplayPoint,
} from "@/lib/amenity-indexing";
import { AMENITY_LAYER_BY_TYPE, type AmenityFilters, type AmenityLayer, type AmenityPlace, type SelectedAmenity } from "@/lib/amenity-layers";
import { getAmenityPlace } from "@/lib/amenity-data";
import { distanceM, type GeoFilter } from "@/lib/geo-filter";
import type { AmenityType } from "@/types";

type AmenityIndexModule = typeof import("@/lib/generated/amenity-index-full");

export type AmenityIndexStatus = "idle" | "loading" | "ready" | "error";

export type AmenityIndexSnapshot = {
  readonly status: AmenityIndexStatus;
  readonly version: number;
  readonly error: string | null;
};

let detail: AmenityIndexModule | null = null;
let status: AmenityIndexStatus = "idle";
let error: string | null = null;
let version = 0;
let inflight: Promise<AmenityIndexModule> | null = null;
const listeners = new Set<() => void>();
let snapshot: AmenityIndexSnapshot = { status, version, error };

function publish() {
  version += 1;
  snapshot = { status, version, error };
  for (const listener of listeners) listener();
}

export function subscribeAmenityIndex(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAmenityIndexSnapshot(): AmenityIndexSnapshot {
  return snapshot;
}

/** The loaded detail module, or null before it has arrived. */
export function getAmenityIndex(): AmenityIndexModule | null {
  return detail;
}

/** Import the detail chunk, sharing one request and allowing a retry after failure. */
export function loadAmenityIndex(): Promise<AmenityIndexModule> {
  if (detail) return Promise.resolve(detail);
  if (inflight) return inflight;
  status = "loading";
  error = null;
  publish();
  const promise = import("@/lib/generated/amenity-index-full")
    .then((module) => {
      detail = module;
      status = "ready";
      error = null;
      publish();
      return module;
    })
    .catch((reason: unknown) => {
      status = "error";
      error = reason instanceof Error && reason.message ? reason.message : "could not load amenity index";
      publish();
      throw reason;
    })
    .finally(() => {
      inflight = null;
    });
  inflight = promise;
  return promise;
}

/** Retry after a failed chunk load; a loaded index stays loaded. */
export function retryAmenityIndex(): Promise<AmenityIndexModule> {
  if (detail) return Promise.resolve(detail);
  status = "idle";
  error = null;
  publish();
  return loadAmenityIndex();
}

export type AmenityGroupMember = {
  readonly type: AmenityType;
  readonly id: string;
  readonly key: string;
};

let groups: ReadonlyArray<ReadonlyArray<AmenityGroupMember>> | null = null;
let groupByKey: ReadonlyMap<string, ReadonlyArray<AmenityGroupMember>> | null = null;

function ensureGroups(module: AmenityIndexModule) {
  if (groups) return;
  groups = module.AMENITY_COLLISION_GROUPS.map((members) =>
    members.map(([type, id]) => ({ type, id, key: amenityDisplayKey(type, id) })),
  );
  groupByKey = new Map(
    groups.flatMap((members) => members.map((member) => [member.key, members] as const)),
  );
}

/** Collision groups in registry order, or null until the detail chunk loads. */
export function getAmenityGroups(): ReadonlyArray<ReadonlyArray<AmenityGroupMember>> | null {
  return detail ? groups : null;
}

let displayCoords: ReadonlyMap<string, AmenityDisplayPoint> | null = null;

function ensureDisplayCoords(module: AmenityIndexModule) {
  if (displayCoords) return;
  displayCoords = new Map(
    module.AMENITY_DISPLAY_COORDS.map(([key, lat, lng]) => [key, { lat, lng }] as const),
  );
}

/** The point to draw for a place; its true coordinates when nothing collides. */
export function amenityDisplayPoint(type: AmenityType, place: AmenityPlace): AmenityDisplayPoint {
  if (!detail) return place;
  ensureDisplayCoords(detail);
  return displayCoords?.get(amenityDisplayKey(type, place.id)) ?? place;
}

/**
 * Exact count for a layer before its records have loaded.
 *
 * Without a radius the totals/chip counts are exact from the small summary.
 * With a radius, null means the detail chunk is still loading (or failed), so
 * the caller can show "…" instead of a number that might be wrong.
 */
export function countVisiblePlaces(
  amenity: AmenityLayer,
  filters: AmenityFilters,
  geoFilter: GeoFilter | null,
): number | null {
  const selection = filters[amenity.type];
  if (!geoFilter) {
    if (!amenity.filter || !selection) return AMENITY_TOTAL_COUNTS[amenity.type];
    let count = 0;
    for (const choice of amenity.filter.choices) {
      if (selection[choice.value] !== false) count += choice.count;
    }
    return count;
  }

  if (!detail) return null;
  const rows = detail.AMENITY_COUNT_ROWS[amenity.type];
  if (!rows) return 0;
  const checkOption = Boolean(amenity.filter && selection);
  let count = 0;
  for (const [lat, lng, option] of rows) {
    if (checkOption) {
      const value = amenity.filter!.options[option];
      if (value !== undefined && selection![value] === false) continue;
    }
    if (geoFilter && distanceM(geoFilter.center, [lng, lat]) > geoFilter.radiusM) continue;
    count += 1;
  }
  return count;
}

/**
 * The other places in a selection's collision group (the ones ringed around
 * it on the map), in registry order. `shown` drops places the map is not
 * drawing, so the focus dialog only lists markers the user can see. Members
 * of a layer that has not loaded yet are skipped: the map is not drawing them.
 */
export function coLocatedAmenities(
  type: AmenityType,
  id: string,
  shown: (amenity: AmenityLayer, place: AmenityPlace) => boolean,
): SelectedAmenity[] {
  if (!detail) return [];
  ensureGroups(detail);
  const group = groupByKey?.get(amenityDisplayKey(type, id)) ?? [];
  return group.flatMap((member) => {
    if (member.type === type && member.id === id) return [];
    const amenity = AMENITY_LAYER_BY_TYPE.get(member.type)!;
    const place = getAmenityPlace(member.type, member.id);
    return place && shown(amenity, place) ? [{ type: amenity.type, place } as SelectedAmenity] : [];
  });
}

export { AMENITY_COINCIDENCE_THRESHOLD_M, AMENITY_COLLISION_RADIUS_M };
