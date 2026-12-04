/**
 * On-demand loader for the static amenity bundles.
 *
 * The dashboard starts with only flights, MRT, bus stops and cameras visible;
 * no amenity layer is on by default. Each layer's records are fetched the
 * first time the layer is shown (including a persisted preference or a view
 * link), then cached for the rest of the session. Counts and collision display
 * positions do not depend on these records: lib/generated/amenity-index.ts
 * carries the small index the UI needs before a layer loads.
 */
import { AMENITY_INDEX_ORDER } from "@/lib/amenity-indexing";
import { loadAmenityIndex, retryAmenityIndex } from "@/lib/amenity-index";
import { validateAmenitiesBundle, withHawkerClosures } from "@/lib/data/amenities";
import { validateCommunityClubsBundle } from "@/lib/data/community-clubs";
import { validateGymsBundle } from "@/lib/data/gyms";
import { parseHawkerClosures, validateHawkerClosuresBundle } from "@/lib/data/hawker-closures";
import { validateHealthcareBundle } from "@/lib/data/healthcare";
import { validateHeritageBundle } from "@/lib/data/heritage";
import { validateHotelsBundle } from "@/lib/data/hotels";
import { validateLibrariesBundle } from "@/lib/data/libraries";
import { validatePharmaciesBundle } from "@/lib/data/pharmacies";
import { validateSchoolsBundle } from "@/lib/data/schools";
import { validateSupermarketsBundle } from "@/lib/data/supermarkets";
import { verifyDataHash, versionedUrl, type DataAsset } from "@/lib/data-version";
import type { AmenitiesBundle, AmenityType } from "@/types";

/** The fields every amenity layer shares; layer-specific records extend it. */
export type AmenityPlace = {
  id: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  photos?: import("@/types").PlacePhoto[];
};

export type AmenityLoadStatus = "idle" | "loading" | "ready" | "error";

export type AmenityErrorCause = "index" | "own";

type AmenityState = {
  status: AmenityLoadStatus;
  places: ReadonlyArray<AmenityPlace> | null;
  byId: ReadonlyMap<string, AmenityPlace> | null;
  error: string | null;
  /** Why the layer is in error, so an index failure can recover it separately. */
  cause: AmenityErrorCause | null;
  /** Records already fetched before the shared index failed. */
  pendingPlaces: ReadonlyArray<AmenityPlace> | null;
};

export type AmenitySnapshot = {
  /** Bumped whenever any layer's state changes. */
  readonly version: number;
  readonly statuses: Readonly<Record<AmenityType, AmenityLoadStatus>>;
  readonly errors: Readonly<Partial<Record<AmenityType, string>>>;
  readonly errorCauses: Readonly<Partial<Record<AmenityType, AmenityErrorCause>>>;
};

const INDEX_FAILURE_MESSAGE = "Amenity positions could not load.";

const AMENITY_SOURCES = {
  mall: [{ path: "/amenities.json", asset: "amenities" }],
  hawker: [
    { path: "/amenities.json", asset: "amenities" },
    { path: "/hawker-closures.json", asset: "hawkerClosures" },
  ],
  gym: [{ path: "/gyms.json", asset: "gyms" }],
  "community-club": [{ path: "/community-clubs.json", asset: "communityClubs" }],
  pharmacy: [{ path: "/pharmacies.json", asset: "pharmacies" }],
  hotel: [{ path: "/hotels.json", asset: "hotels" }],
  heritage: [{ path: "/heritage.json", asset: "heritage" }],
  library: [{ path: "/libraries.json", asset: "libraries" }],
  supermarket: [{ path: "/supermarkets.json", asset: "supermarkets" }],
  school: [{ path: "/schools.json", asset: "schools" }],
  healthcare: [{ path: "/healthcare.json", asset: "healthcare" }],
} as const satisfies Record<AmenityType, ReadonlyArray<{ path: string; asset: DataAsset }>>;

const jsonCache = new Map<string, Promise<unknown>>();

function fetchJson(source: { readonly path: string; readonly asset: DataAsset }): Promise<unknown> {
  const url = versionedUrl(source.path, source.asset);
  const cached = jsonCache.get(url);
  if (cached) return cached;
  const promise = fetch(url)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    })
    .then(async (text) => {
      await verifyDataHash(text, source.asset);
      return JSON.parse(text) as unknown;
    })
    .catch((error: unknown) => {
      jsonCache.delete(url);
      throw error;
    });
  jsonCache.set(url, promise);
  return promise;
}

function makeState(places: ReadonlyArray<AmenityPlace>): AmenityState {
  return {
    status: "ready",
    places,
    byId: new Map(places.map((place) => [place.id, place])),
    error: null,
    cause: null,
    pendingPlaces: null,
  };
}

const states = Object.fromEntries(
  AMENITY_INDEX_ORDER.map((type) => [
    type,
    {
      status: "idle",
      places: null,
      byId: null,
      error: null,
      cause: null,
      pendingPlaces: null,
    },
  ]),
) as Record<AmenityType, AmenityState>;
const inflight = new Map<AmenityType, Promise<ReadonlyArray<AmenityPlace>>>();
const listeners = new Set<() => void>();

let version = 0;
let snapshot: AmenitySnapshot = buildSnapshot();

function buildSnapshot(): AmenitySnapshot {
  const statuses = {} as Record<AmenityType, AmenityLoadStatus>;
  const errors: Partial<Record<AmenityType, string>> = {};
  const errorCauses: Partial<Record<AmenityType, AmenityErrorCause>> = {};
  for (const type of AMENITY_INDEX_ORDER) {
    statuses[type] = states[type].status;
    if (states[type].error) errors[type] = states[type].error!;
    if (states[type].cause) errorCauses[type] = states[type].cause!;
  }
  return { version, statuses, errors, errorCauses };
}

function publish() {
  version += 1;
  snapshot = buildSnapshot();
  for (const listener of listeners) listener();
}

export function subscribeAmenities(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAmenitySnapshot(): AmenitySnapshot {
  return snapshot;
}

/** Full records for a layer, or null until it has loaded. */
export function getAmenityPlaces(type: AmenityType): ReadonlyArray<AmenityPlace> | null {
  return states[type].places;
}

export function getAmenityPlace(type: AmenityType, id: string): AmenityPlace | null {
  return states[type].byId?.get(id) ?? null;
}

export function getAmenityByIdMap(type: AmenityType): ReadonlyMap<string, AmenityPlace> | null {
  return states[type].byId;
}

function errorMessage(error: unknown, type: AmenityType): string {
  const detail = error instanceof Error && error.message ? `: ${error.message}` : "";
  return `Could not load ${type} places${detail}`;
}

function logLayerFailure(type: AmenityType, error: unknown) {
  if (typeof window !== "undefined") {
    console.error(`Amenity layer ${type} failed to load`, error);
  }
}

/** Fetch and cache one layer's records. A rejected promise is retried later. */
export function loadAmenityPlaces(
  type: AmenityType,
  loadIndex: () => Promise<unknown> = loadAmenityIndex,
): Promise<ReadonlyArray<AmenityPlace>> {
  const current = states[type];
  if (current.status === "ready" && current.places) return Promise.resolve(current.places);
  const running = inflight.get(type);
  if (running) return running;

  // The records were already fetched before the shared index failed. Retry
  // only the index and publish them; do not refetch the layer's bundle.
  if (current.status === "error" && current.cause === "index" && current.pendingPlaces) {
    const pending = current.pendingPlaces;
    const indexPromise = loadIndex();
    indexPromise.catch(() => undefined);
    states[type] = { ...current, status: "loading", error: null };
    publish();
    const promise = indexPromise
      .then(() => {
        states[type] = makeState(pending);
        publish();
        return pending;
      })
      .catch((error: unknown) => {
        states[type] = {
          ...current,
          status: "error",
          cause: "index",
          error: INDEX_FAILURE_MESSAGE,
          pendingPlaces: pending,
        };
        publish();
        throw error;
      })
      .finally(() => {
        inflight.delete(type);
      });
    inflight.set(type, promise);
    return promise;
  }

  const sources = AMENITY_SOURCES[type];
  const urls = sources.map((source) => versionedUrl(source.path, source.asset));
  // Marker positions and co-located groups come from this detail chunk. Start
  // it alongside the records and wait for both, so a layer never publishes
  // places that would be drawn at unshifted coordinates.
  const indexPromise = loadIndex();
  // If the record fetch fails first, this rejection is still handled here;
  // the combined promise below reports it if the index is what failed.
  indexPromise.catch(() => undefined);
  states[type] = { ...current, status: "loading", error: null, cause: null, pendingPlaces: null };
  publish();

  const promise = (async () => {
    try {
      if (type === "mall") {
        const bundle = await fetchJson(sources[0]!);
        if (!validateAmenitiesBundle(bundle)) throw new Error("invalid bundle");
        return bundle.malls as ReadonlyArray<AmenityPlace>;
      }
      if (type === "hawker") {
        const [bundle, closures] = await Promise.all([fetchJson(sources[0]!), fetchJson(sources[1]!)]);
        if (!validateAmenitiesBundle(bundle)) throw new Error("invalid bundle");
        if (!validateHawkerClosuresBundle(closures)) throw new Error("invalid closures");
        const parsed = parseHawkerClosures(closures);
        return withHawkerClosures(bundle as AmenitiesBundle, parsed) as ReadonlyArray<AmenityPlace>;
      }
      const raw = await fetchJson(sources[0]!);
      const read = (() => {
        switch (type) {
          case "gym":
            return validateGymsBundle(raw) ? raw : null;
          case "community-club":
            return validateCommunityClubsBundle(raw) ? raw : null;
          case "pharmacy":
            return validatePharmaciesBundle(raw) ? raw : null;
          case "hotel":
            return validateHotelsBundle(raw) ? raw : null;
          case "heritage":
            return validateHeritageBundle(raw) ? raw : null;
          case "library":
            return validateLibrariesBundle(raw) ? raw : null;
          case "supermarket":
            return validateSupermarketsBundle(raw) ? raw : null;
          case "school":
            return validateSchoolsBundle(raw) ? raw : null;
          case "healthcare":
            return validateHealthcareBundle(raw) ? raw : null;
        }
      })();
      if (!read) throw new Error("invalid bundle");
      return read as ReadonlyArray<AmenityPlace>;
    } catch (error) {
      for (const url of urls) jsonCache.delete(url);
      logLayerFailure(type, error);
      states[type] = {
        status: "error",
        places: current.places,
        byId: current.byId,
        error: errorMessage(error, type),
        cause: "own",
        pendingPlaces: null,
      };
      publish();
      throw error;
    }
  })().then(async (places) => {
    try {
      await indexPromise;
    } catch (error) {
      states[type] = {
        status: "error",
        places: current.places,
        byId: current.byId,
        error: INDEX_FAILURE_MESSAGE,
        cause: "index",
        pendingPlaces: places,
      };
      publish();
      throw error;
    }
    states[type] = makeState(places);
    publish();
    return places;
  }).finally(() => {
    inflight.delete(type);
  });

  inflight.set(type, promise);
  return promise;
}

/** Fetch again after a failure; loaded layers stay loaded. */
export function retryAmenityPlaces(type: AmenityType): Promise<ReadonlyArray<AmenityPlace>> {
  const current = states[type];
  if (current.status === "ready" && current.places) return Promise.resolve(current.places);
  if (current.cause === "index" && current.pendingPlaces) {
    // The index retry path publishes the already-fetched records.
    return loadAmenityPlaces(type);
  }
  states[type] = {
    ...current,
    status: "idle",
    error: null,
    cause: null,
    pendingPlaces: null,
  };
  publish();
  return loadAmenityPlaces(type);
}

let indexRecoveryInflight: Promise<void> | null = null;

/**
 * Retry the shared index once and publish every layer that failed only
 * because of it. Layers with their own load errors keep their error and
 * Retry; hidden layers are staged too, but their records are not fetched
 * again and their map source stays hidden.
 */
export function retryAmenityIndexFailures(
  retryIndex: () => Promise<unknown> = retryAmenityIndex,
): Promise<void> {
  if (indexRecoveryInflight) return indexRecoveryInflight;
  indexRecoveryInflight = (async () => {
    try {
      await retryIndex();
    } catch {
      return;
    }
    for (const type of AMENITY_INDEX_ORDER) {
      const state = states[type];
      if (state.status !== "error" || state.cause !== "index" || !state.pendingPlaces) {
        continue;
      }
      states[type] = makeState(state.pendingPlaces);
      publish();
    }
  })().finally(() => {
    indexRecoveryInflight = null;
  });
  return indexRecoveryInflight;
}
