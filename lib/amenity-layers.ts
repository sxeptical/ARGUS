/**
 * Amenity registry: everything the dashboard needs to know about each static
 * point amenity (malls, gyms, schools, ...) in one place. The map, the layer
 * counts, map search, the sub-filter chips and the focus dialog all loop over
 * this list, so none of them names an individual amenity.
 *
 * The registry itself is metadata only. Full place records are fetched per
 * layer by lib/amenity-data.ts the first time a layer is shown; counts, chip
 * order and collision display positions come from the generated index so
 * they are available (and identical) before that fetch.
 *
 * To add an amenity:
 * 1. Add its record type to AmenityPlaces in types/index.ts and its layer to
 *    LAYERS in lib/layers.ts.
 * 2. Add its entry below (TypeScript flags a missing one) and to
 *    scripts/generate-amenity-indexes.ts.
 * 3. Give it a body in FocusDialog's AmenityFocus.
 */
import {
  getAmenityPlace,
  getAmenityPlaces,
  type AmenityPlace,
} from "@/lib/amenity-data";
import {
  AMENITY_COINCIDENCE_THRESHOLD_M,
  AMENITY_COLLISION_RADIUS_M,
  buildChoices,
  type AmenityDisplayPoint,
  type IndexedLayerOption,
} from "@/lib/amenity-indexing";
import {
  AMENITY_COLLISION_GROUPS,
  AMENITY_COUNT_ROWS,
  AMENITY_DISPLAY_COORDS as AMENITY_DISPLAY_COORD_ROWS,
  AMENITY_FILTER_CHOICES,
} from "@/lib/generated/amenity-index";
import { describeHawkerCentre, describeMall } from "@/lib/amenities";
import { COMMUNITY_CLUB_KIND_LABEL, describeCommunityClub } from "@/lib/community-clubs";
import { describeGym, GYM_CATEGORY_LABEL } from "@/lib/gyms";
import { describeHealthcare, HEALTHCARE_KIND_LABEL } from "@/lib/healthcare";
import { describeHeritage, HERITAGE_KIND_LABEL } from "@/lib/heritage";
import { describeHotel } from "@/lib/hotels";
import type { SensorKey } from "@/lib/layers";
import { describeLibrary } from "@/lib/libraries";
import type { PopupLine } from "@/lib/mobility";
import { describePharmacy } from "@/lib/pharmacies";
import { describeSchool, SCHOOL_LEVEL_LABEL } from "@/lib/schools";
import { describeSupermarket } from "@/lib/supermarkets";
import { parseLayerOptionSelection } from "@/lib/ui-preferences";
import { distanceM, type GeoFilter } from "@/lib/geo-filter";
import {
  GYM_BRANDS,
  HEALTHCARE_KINDS,
  HERITAGE_KINDS,
  SCHOOL_LEVELS,
  SUPERMARKET_BRANDS,
  type AmenityPlaces,
  type AmenityType,
  type MapSearchResult,
} from "@/types";

export type { AmenityPlace };

/** A sub-filter under a layer row, e.g. gym operator brands. */
type SubFilterDefinition<T> = {
  /** Short plural name shown before the summary: "Brands", "Types", "Levels". */
  readonly label: string;
  /** The option a place belongs to. */
  readonly of: (place: T) => string;
  /** Every option the bundle can carry, in display order. */
  readonly options: ReadonlyArray<string>;
  readonly optionLabel?: Readonly<Record<string, string>>;
  /** Show the options with the most places first instead of in `options` order. */
  readonly byCount?: boolean;
  /** Options held at the start / end regardless of count. */
  readonly first?: string;
  readonly last?: string;
};

type AmenityDefinition<T> = {
  /** The layer registry key that toggles it. */
  readonly layer: SensorKey;
  /** Marker colour on the map; mirrors the layer's `--signal-*` CSS token. */
  readonly color: string;
  /** Upper-case title of the hover popup. */
  readonly popupTitle: (place: T) => string;
  readonly describe: (place: T) => PopupLine[];
  /** Extra search terms; the address is always searchable. */
  readonly keywords: (place: T) => string[];
  /** Places drawn in the muted colour (hawker centres under construction). */
  readonly muted?: (place: T) => boolean;
  /** Dense layers only appear from `points` zoom and label from `labels`. */
  readonly minZoom?: { readonly points: number; readonly labels: number };
  readonly filter?: SubFilterDefinition<T>;
};

/**
 * In map draw order (later entries are drawn on top), which is why
 * healthcare, the densest layer, comes last.
 */
const DEFINITIONS = {
  mall: {
    layer: "malls",
    color: "#e879c6",
    popupTitle: () => "MALL",
    describe: describeMall,
    keywords: () => ["mall", "shopping"],
  },
  hawker: {
    layer: "hawkers",
    color: "#f0b060",
    popupTitle: () => "HAWKER CENTRE",
    describe: (hawker) => describeHawkerCentre(hawker),
    keywords: () => ["hawker", "food centre"],
    muted: (hawker) => hawker.status === "planned",
  },
  gym: {
    layer: "gyms",
    color: "#c084fc",
    popupTitle: () => "GYM",
    describe: describeGym,
    keywords: (gym) => ["gym", "fitness", GYM_CATEGORY_LABEL[gym.category], gym.brand, ...(gym.aliases ?? [])],
    // ActiveSG (the public option) is pinned first, then the biggest chains.
    filter: { label: "Brands", of: (gym) => gym.brand, options: GYM_BRANDS, byCount: true, first: "ActiveSG" },
  },
  "community-club": {
    layer: "communityClubs",
    color: "#4fc3e5",
    popupTitle: (club) => (club.kind === "passionwave" ? "PASSIONWAVE" : "COMMUNITY CLUB"),
    describe: describeCommunityClub,
    keywords: (club) => ["community club", "PA", COMMUNITY_CLUB_KIND_LABEL[club.kind]],
  },
  pharmacy: {
    layer: "pharmacies",
    color: "#f0715f",
    popupTitle: () => "PHARMACY",
    describe: describePharmacy,
    keywords: () => ["pharmacy", "chemist"],
  },
  hotel: {
    layer: "hotels",
    color: "#5f9fe8",
    popupTitle: () => "HOTEL",
    describe: describeHotel,
    keywords: (hotel) => ["hotel", "stay", ...(hotel.rooms !== null ? [String(hotel.rooms)] : [])],
  },
  heritage: {
    layer: "heritage",
    color: "#d9c84f",
    popupTitle: () => "HERITAGE",
    describe: describeHeritage,
    keywords: (site) => ["heritage", HERITAGE_KIND_LABEL[site.kind]],
    filter: { label: "Types", of: (site) => site.kind, options: HERITAGE_KINDS, optionLabel: HERITAGE_KIND_LABEL },
  },
  library: {
    layer: "libraries",
    color: "#5fd6a8",
    popupTitle: () => "LIBRARY",
    describe: describeLibrary,
    keywords: (library) => ["library", "NLB", ...(library.branch ? [library.branch] : [])],
  },
  supermarket: {
    layer: "supermarkets",
    color: "#d95fb0",
    popupTitle: () => "SUPERMARKET",
    describe: describeSupermarket,
    keywords: (market) => ["supermarket", "grocery", market.brand],
    // "Other" is the unbranded remainder, not a brand, so it stays last.
    filter: { label: "Brands", of: (market) => market.brand, options: SUPERMARKET_BRANDS, byCount: true, last: "Other" },
  },
  school: {
    layer: "schools",
    color: "#a678ff",
    popupTitle: () => "SCHOOL",
    describe: describeSchool,
    keywords: (school) => ["school", SCHOOL_LEVEL_LABEL[school.level]],
    filter: { label: "Levels", of: (school) => school.level, options: SCHOOL_LEVELS, optionLabel: SCHOOL_LEVEL_LABEL },
  },
  healthcare: {
    layer: "healthcare",
    color: "#d9553f",
    popupTitle: () => "HEALTHCARE",
    describe: describeHealthcare,
    keywords: (site) => ["healthcare", "clinic", HEALTHCARE_KIND_LABEL[site.kind]],
    // 1,400+ points: draw from city zoom, label at street level.
    minZoom: { points: 11, labels: 15 },
    filter: { label: "Types", of: (site) => site.kind, options: HEALTHCARE_KINDS, optionLabel: HEALTHCARE_KIND_LABEL },
  },
} satisfies { [K in AmenityType]: AmenityDefinition<AmenityPlaces[K]> };

/** The layer keys backed by this registry, e.g. "gyms" | "malls". */
export type AmenityLayerKey = (typeof DEFINITIONS)[AmenityType]["layer"];

/** One chip in a sub-filter. Counts come from the full bundle. */
export type LayerOption = IndexedLayerOption;

/** Which options of one sub-filter are on; an absent option reads as on. */
export type OptionSelection = Readonly<Record<string, boolean>>;

export type AmenityFilters = Readonly<Partial<Record<AmenityType, OptionSelection>>>;

/** A registry entry with the record type erased, for code that loops over all amenities. */
export type AmenityLayer = Omit<AmenityDefinition<AmenityPlace>, "layer" | "filter"> & {
  readonly type: AmenityType;
  readonly layer: AmenityLayerKey;
  readonly filter?: SubFilterDefinition<AmenityPlace> & {
    /** Options that have at least one place, with counts, in chip order. */
    readonly choices: ReadonlyArray<LayerOption>;
  };
};

export const AMENITY_LAYERS: ReadonlyArray<AmenityLayer> = (
  Object.entries(DEFINITIONS) as Array<[AmenityType, AmenityDefinition<AmenityPlace> & { layer: AmenityLayerKey }]>
).map(([type, definition]) => ({
  ...definition,
  type,
  filter: definition.filter
    ? {
        ...definition.filter,
        choices: (AMENITY_FILTER_CHOICES[type] ?? []) as ReadonlyArray<LayerOption>,
      }
    : undefined,
}));

export const AMENITY_LAYER_BY_TYPE: ReadonlyMap<AmenityType, AmenityLayer> = new Map(
  AMENITY_LAYERS.map((amenity) => [amenity.type, amenity]),
);

export function passesSubFilter(amenity: AmenityLayer, filters: AmenityFilters, place: AmenityPlace): boolean {
  const selection = filters[amenity.type];
  return !amenity.filter || !selection || selection[amenity.filter.of(place)] !== false;
}

export function visiblePlaces(
  amenity: AmenityLayer,
  filters: AmenityFilters,
  places: ReadonlyArray<AmenityPlace> | null = getAmenityPlaces(amenity.type),
): ReadonlyArray<AmenityPlace> {
  if (!places) return [];
  if (!amenity.filter || !filters[amenity.type]) return places;
  return places.filter((place) => passesSubFilter(amenity, filters, place));
}

/**
 * Exact count for a layer before its records have loaded: walks the generated
 * coordinate/option table with the same radius and chip rules as
 * `withinRadius(visiblePlaces(...))`. Returns null when the layer has no
 * generated table yet.
 */
export function countVisiblePlaces(
  amenity: AmenityLayer,
  filters: AmenityFilters,
  geoFilter: GeoFilter | null,
): number {
  const rows = AMENITY_COUNT_ROWS[amenity.type];
  if (!rows) return 0;
  const selection = filters[amenity.type];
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

/** Points this close (centre to centre) are treated as one on-map collision. */
export { AMENITY_COINCIDENCE_THRESHOLD_M, AMENITY_COLLISION_RADIUS_M };

/** Display offsets are keyed per amenity type, since ids are only unique within a type. */
export function amenityDisplayKey(type: string, id: string): string {
  return `${type}:${id}`;
}

export type { AmenityDisplayPoint };

export const AMENITY_GROUPS: ReadonlyArray<
  ReadonlyArray<{ readonly type: AmenityType; readonly id: string; readonly key: string }>
> = AMENITY_COLLISION_GROUPS.map((members) =>
  members.map(([type, id]) => ({ type, id, key: amenityDisplayKey(type, id) })),
);

/** Each grouped place's display key to its whole group (itself included). */
const AMENITY_GROUP_BY_KEY = new Map(
  AMENITY_GROUPS.flatMap((members) => members.map((member) => [member.key, members] as const)),
);

/**
 * Display positions for the whole registry, generated at build time. Every
 * render and source update reads this map, so toggling layers or filters
 * cannot shift a marker: collisions are derived from all layers regardless of
 * visibility. Only display positions move; place records, search results,
 * popups, focus dialogs and radius filtering keep their true coordinates.
 */
export const AMENITY_DISPLAY_COORDS: ReadonlyMap<string, AmenityDisplayPoint> = new Map(
  AMENITY_DISPLAY_COORD_ROWS.map(([key, lat, lng]) => [key, { lat, lng }] as const),
);

/** The point to draw for a place; its true coordinates when nothing collides. */
export function amenityDisplayPoint(type: AmenityType, place: AmenityPlace): AmenityDisplayPoint {
  return AMENITY_DISPLAY_COORDS.get(amenityDisplayKey(type, place.id)) ?? place;
}

export type SelectedAmenity = { [K in AmenityType]: { type: K; place: AmenityPlaces[K] } }[AmenityType];

export function findAmenity(type: AmenityType, id: string): SelectedAmenity | null {
  const place = getAmenityPlace(type, id);
  return place ? ({ type, place } as SelectedAmenity) : null;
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
  const group = AMENITY_GROUP_BY_KEY.get(amenityDisplayKey(type, id)) ?? [];
  return group.flatMap((member) => {
    if (member.type === type && member.id === id) return [];
    const amenity = AMENITY_LAYER_BY_TYPE.get(member.type)!;
    const place = getAmenityPlace(member.type, member.id);
    return place && shown(amenity, place) ? [{ type: amenity.type, place } as SelectedAmenity] : [];
  });
}

/**
 * Search entries for every amenity layer that has loaded. Hidden layers have
 * no entries (and are filtered out by isSearchResultShown anyway), so this
 * matches the old static list for everything the map is drawing.
 */
export function buildAmenitySearchResults(): MapSearchResult[] {
  return AMENITY_LAYERS.flatMap((amenity) =>
    (getAmenityPlaces(amenity.type) ?? []).map((place) => ({
      id: place.id,
      type: amenity.type,
      name: place.name,
      lat: place.lat,
      lng: place.lng,
      zoom: 16,
      keywords: [...amenity.keywords(place), ...(place.address ? [place.address] : [])],
      detail: place.address ?? undefined,
    })),
  );
}

/**
 * Hydrate persisted sub-filter selections: per amenity, keep known options
 * and fall back to all-on for anything missing or unusable. A selection that
 * only enables options with no places would hide every chip, so it also falls
 * back to all-on.
 */
export function parseAmenityFilters(stored: unknown): AmenityFilters | undefined {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return undefined;
  const filters: Partial<Record<AmenityType, OptionSelection>> = {};
  for (const { type, filter } of AMENITY_LAYERS) {
    if (!filter) continue;
    const allOn = Object.fromEntries(filter.options.map((option) => [option, true]));
    const selection = parseLayerOptionSelection((stored as Record<string, unknown>)[type], allOn);
    if (!selection) continue;
    filters[type] = filter.choices.some((choice) => selection[choice.value])
      ? selection
      : allOn;
  }
  return filters;
}

// Re-exported so tests and generators share one implementation of chip order.
export { buildChoices };
