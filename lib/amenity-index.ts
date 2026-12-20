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
 * the UI can show "…" while loading or "—" after a failure.
 */
import { AMENITY_TOTAL_COUNTS } from "@/lib/generated/amenity-index";
import {
  AMENITY_COINCIDENCE_THRESHOLD_M,
  AMENITY_COLLISION_RADIUS_M,
  amenityDisplayKey,
  type AmenityDisplayPoint,
} from "@/lib/amenity-indexing";
import {
  AMENITY_LAYER_BY_TYPE,
  type AmenityFilters,
  type AmenityLayer,
  type AmenityPlace,
  type SelectedAmenity,
} from "@/lib/amenity-layers";
import { getAmenityPlace, publishAmenityLayersWaitingForIndex } from "@/lib/amenity-data";
import { distanceM, type GeoFilter } from "@/lib/geo-filter";
import type { AmenityType } from "@/types";

export type AmenityIndexModule = typeof import("@/lib/generated/amenity-index-full");

export type AmenityIndexStatus = "idle" | "loading" | "ready" | "error";

export type AmenityIndexSnapshot = {
  readonly status: AmenityIndexStatus;
  readonly version: number;
  readonly error: string | null;
};

export type AmenityGroupMember = {
  readonly type: AmenityType;
  readonly id: string;
  readonly key: string;
};

export type AmenityIndexLoader = () => Promise<AmenityIndexModule>;

type LogFailure = (detail: unknown) => void;

const logIndexFailure: LogFailure = (detail) => {
  if (typeof window !== "undefined") {
    console.error("Amenity detail index failed to load", detail);
  }
};

export type AmenityIndexStore = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => AmenityIndexSnapshot;
  getAmenityIndex: () => AmenityIndexModule | null;
  load: () => Promise<AmenityIndexModule>;
  retry: () => Promise<AmenityIndexModule>;
  getGroups: () => ReadonlyArray<ReadonlyArray<AmenityGroupMember>> | null;
  displayPoint: (type: AmenityType, place: AmenityPlace) => AmenityDisplayPoint;
  countVisiblePlaces: (
    amenity: AmenityLayer,
    filters: AmenityFilters,
    geoFilter: GeoFilter | null,
  ) => number | null;
  coLocatedAmenities: (
    type: AmenityType,
    id: string,
    shown: (amenity: AmenityLayer, place: AmenityPlace) => boolean,
  ) => SelectedAmenity[];
};

/**
 * Create an isolated index store. The app uses one singleton; tests use a
 * fresh store with a controllable importer to cover failure and retry.
 */
export function createAmenityIndexStore(
  loadDetail: AmenityIndexLoader,
  logFailure: LogFailure = logIndexFailure,
): AmenityIndexStore {
  let detail: AmenityIndexModule | null = null;
  let status: AmenityIndexStatus = "idle";
  let error: string | null = null;
  let version = 0;
  let inflight: Promise<AmenityIndexModule> | null = null;
  const listeners = new Set<() => void>();
  let snapshot: AmenityIndexSnapshot = { status, version, error };

  let groups: ReadonlyArray<ReadonlyArray<AmenityGroupMember>> | null = null;
  let groupByKey: ReadonlyMap<string, ReadonlyArray<AmenityGroupMember>> | null = null;
  let displayCoords: ReadonlyMap<string, AmenityDisplayPoint> | null = null;

  function publish() {
    version += 1;
    snapshot = { status, version, error };
    for (const listener of listeners) listener();
  }

  function ensureGroups(module: AmenityIndexModule) {
    if (groups) return;
    groups = module.AMENITY_COLLISION_GROUPS.map((members) =>
      members.map(([type, id]) => ({ type, id, key: amenityDisplayKey(type, id) })),
    );
    groupByKey = new Map(
      groups.flatMap((members) => members.map((member) => [member.key, members] as const)),
    );
  }

  function ensureDisplayCoords(module: AmenityIndexModule) {
    if (displayCoords) return;
    displayCoords = new Map(
      module.AMENITY_DISPLAY_COORDS.map(([key, lat, lng]) => [key, { lat, lng }] as const),
    );
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function getSnapshot(): AmenityIndexSnapshot {
    return snapshot;
  }

  function getAmenityIndex(): AmenityIndexModule | null {
    return detail;
  }

  function load(): Promise<AmenityIndexModule> {
    if (detail) return Promise.resolve(detail);
    if (inflight) return inflight;
    status = "loading";
    error = null;
    publish();
    const promise = loadDetail()
      .then((module) => {
        detail = module;
        ensureGroups(module);
        ensureDisplayCoords(module);
        status = "ready";
        error = null;
        publish();
        return module;
      })
      .catch((reason: unknown) => {
        status = "error";
        error =
          reason instanceof Error && reason.message
            ? reason.message
            : "could not load amenity index";
        logFailure(reason);
        publish();
        throw reason;
      })
      .finally(() => {
        inflight = null;
      });
    inflight = promise;
    return promise;
  }

  function retry(): Promise<AmenityIndexModule> {
    if (detail) return Promise.resolve(detail);
    status = "idle";
    error = null;
    publish();
    return load();
  }

  function getGroups(): ReadonlyArray<ReadonlyArray<AmenityGroupMember>> | null {
    return detail ? groups : null;
  }

  function displayPoint(type: AmenityType, place: AmenityPlace): AmenityDisplayPoint {
    if (!detail) return place;
    ensureDisplayCoords(detail);
    return displayCoords?.get(amenityDisplayKey(type, place.id)) ?? place;
  }

  /**
   * Exact count for a layer before its records have loaded.
   *
   * Without a radius the totals/chip counts are exact from the small summary.
   * With a radius, null means the detail chunk is loading or unavailable, so
   * the caller can show "…" or "—" instead of a number that might be wrong.
   */
  function countVisiblePlaces(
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
   * drawing. Members of a layer that has not loaded yet are skipped.
   */
  function coLocatedAmenities(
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
      return place && shown(amenity, place)
        ? [{ type: amenity.type, place } as SelectedAmenity]
        : [];
    });
  }

  return {
    subscribe,
    getSnapshot,
    getAmenityIndex,
    load,
    retry,
    getGroups,
    displayPoint,
    countVisiblePlaces,
    coLocatedAmenities,
  };
}

/**
 * Bridge a store's ready transition to the layers waiting on it. Using a
 * function declaration (not a const arrow) keeps this safe inside the
 * amenity-data <-> amenity-index module cycle: the callback only runs later.
 */
function watchAmenityIndexReady(target: AmenityIndexStore): () => void {
  let wasReady = target.getSnapshot().status === "ready";
  return target.subscribe(() => {
    const ready = target.getSnapshot().status === "ready";
    if (ready && !wasReady) publishAmenityLayersWaitingForIndex();
    wasReady = ready;
  });
}

let store = createAmenityIndexStore(
  () => import("@/lib/generated/amenity-index-full"),
);
let stopWatchingRecovery = watchAmenityIndexReady(store);

/** Test-only: replace the singleton store and rewire the recovery bridge. */
export function __swapAmenityIndexStoreForTests(next: AmenityIndexStore): void {
  stopWatchingRecovery();
  store = next;
  stopWatchingRecovery = watchAmenityIndexReady(next);
}

export function subscribeAmenityIndex(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function getAmenityIndexSnapshot(): AmenityIndexSnapshot {
  return store.getSnapshot();
}

export function getAmenityIndex(): AmenityIndexModule | null {
  return store.getAmenityIndex();
}

export function loadAmenityIndex(): Promise<AmenityIndexModule> {
  return store.load();
}

export function retryAmenityIndex(): Promise<AmenityIndexModule> {
  return store.retry();
}

export function getAmenityGroups(): ReadonlyArray<ReadonlyArray<AmenityGroupMember>> | null {
  return store.getGroups();
}

export function amenityDisplayPoint(
  type: AmenityType,
  place: AmenityPlace,
): AmenityDisplayPoint {
  return store.displayPoint(type, place);
}

export function countVisiblePlaces(
  amenity: AmenityLayer,
  filters: AmenityFilters,
  geoFilter: GeoFilter | null,
): number | null {
  return store.countVisiblePlaces(amenity, filters, geoFilter);
}

export function coLocatedAmenities(
  type: AmenityType,
  id: string,
  shown: (amenity: AmenityLayer, place: AmenityPlace) => boolean,
): SelectedAmenity[] {
  return store.coLocatedAmenities(type, id, shown);
}

export { AMENITY_COINCIDENCE_THRESHOLD_M, AMENITY_COLLISION_RADIUS_M };
