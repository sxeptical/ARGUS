import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  AMENITY_LAYER_BY_TYPE,
  AMENITY_LAYERS,
  type AmenityPlace,
  type AmenityFilters,
} from "@/lib/amenity-layers";
import { countVisiblePlaces, loadAmenityIndex } from "@/lib/amenity-index";
import {
  AMENITY_COINCIDENCE_THRESHOLD_M,
  AMENITY_COLLISION_RADIUS_M,
  AMENITY_INDEX_ORDER,
  buildChoices,
  groupCoLocated,
  ringOffsets,
  type SubFilterSpec,
} from "@/lib/amenity-indexing";
import {
  AMENITY_FILTER_CHOICES,
  AMENITY_TOTAL_COUNTS,
} from "@/lib/generated/amenity-index";
import {
  AMENITY_COLLISION_GROUPS,
  AMENITY_COUNT_ROWS,
  AMENITY_DISPLAY_COORDS,
} from "@/lib/generated/amenity-index-full";
import { isSearchResultShown } from "@/lib/map-search";
import { DEFAULT_SENSOR_VISIBILITY } from "@/lib/layers";
import { withinRadius, type GeoFilter } from "@/lib/geo-filter";
import type { AmenityType } from "@/types";

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const amenities = readJson("public/amenities.json");
const places: Record<AmenityType, ReadonlyArray<Record<string, unknown>>> = {
  mall: amenities.malls,
  hawker: amenities.hawkers,
  gym: readJson("public/gyms.json"),
  "community-club": readJson("public/community-clubs.json"),
  pharmacy: readJson("public/pharmacies.json"),
  hotel: readJson("public/hotels.json"),
  heritage: readJson("public/heritage.json"),
  library: readJson("public/libraries.json"),
  supermarket: readJson("public/supermarkets.json"),
  school: readJson("public/schools.json"),
  healthcare: readJson("public/healthcare.json"),
};

const asAmenityPlaces = (type: AmenityType): ReadonlyArray<AmenityPlace> =>
  places[type] as unknown as ReadonlyArray<AmenityPlace>;

const geoFilters: ReadonlyArray<GeoFilter | null> = [
  null,
  { center: [103.82, 1.357], radiusM: 1_000 },
  { center: [103.82, 1.357], radiusM: 5_000 },
];

describe("generated amenity index", () => {
  beforeAll(async () => {
    await loadAmenityIndex();
  });

  test("totals and per-place rows match the committed bundles", () => {
    for (const type of AMENITY_INDEX_ORDER) {
      expect(AMENITY_TOTAL_COUNTS[type]).toBe(places[type].length);
      expect(AMENITY_COUNT_ROWS[type]).toHaveLength(places[type].length);
      const amenity = AMENITY_LAYER_BY_TYPE.get(type)!;
      const expected = places[type].map((place): [number, number, number] => [
        place.lat as number,
        place.lng as number,
        amenity.filter
          ? amenity.filter.options.indexOf(amenity.filter.of(place as unknown as AmenityPlace))
          : -1,
      ]);
      expect(AMENITY_COUNT_ROWS[type]).toEqual(expected);
    }
  });

  test("filter chip order and counts match buildChoices on the full data", () => {
    for (const amenity of AMENITY_LAYERS) {
      if (!amenity.filter) continue;
      const spec = amenity.filter as SubFilterSpec<AmenityPlace>;
      const expected = buildChoices(spec, asAmenityPlaces(amenity.type));
      expect(AMENITY_FILTER_CHOICES[amenity.type] as unknown).toEqual(expected);
      expect(amenity.filter.choices as unknown).toEqual(expected);
    }
  });

  test("collision groups and display offsets match the full-data algorithm", () => {
    const expectedGroups = groupCoLocated(
      AMENITY_INDEX_ORDER.map((type) => ({
        type,
        places: places[type].map((place) => ({
          id: place.id as string,
          lat: place.lat as number,
          lng: place.lng as number,
        })),
      })),
      AMENITY_COINCIDENCE_THRESHOLD_M,
    );
    expect(AMENITY_COLLISION_GROUPS as unknown).toEqual(
      expectedGroups.map((group) => group.map((member) => [member.type, member.id])),
    );
    const expectedOffsets = [...ringOffsets(expectedGroups, AMENITY_COLLISION_RADIUS_M)];
    expect(
      [...AMENITY_DISPLAY_COORDS].map(([key, lat, lng]) => [key, { lat, lng }]),
    ).toEqual(expectedOffsets);
  });

  test("counts match visiblePlaces + withinRadius for every filter state", () => {
    const selections: AmenityFilters[] = [{}];
    for (const amenity of AMENITY_LAYERS) {
      const options = amenity.filter?.choices.map((choice) => choice.value) ?? [];
      if (options.length === 0) continue;
      selections.push({ [amenity.type]: { [options[0]]: false } });
      selections.push({
        [amenity.type]: Object.fromEntries(options.map((value) => [value, false])),
      });
    }

    for (const amenity of AMENITY_LAYERS) {
      for (const filters of selections) {
        for (const geoFilter of geoFilters) {
          const expected = withinRadius(
            [...asAmenityPlaces(amenity.type)].filter((place) => {
              const selection = filters[amenity.type];
              return (
                !amenity.filter ||
                !selection ||
                selection[amenity.filter.of(place)] !== false
              );
            }),
            geoFilter,
            (place) => [place.lng, place.lat],
          ).length;
          expect(countVisiblePlaces(amenity, filters, geoFilter)).toBe(expected);
        }
      }
    }
  });

  test("hidden layers stay unsearchable, as before the lazy split", () => {
    const result = {
      id: "any",
      type: "mall" as const,
      name: "Any Mall",
      lat: 1.3,
      lng: 103.8,
      zoom: 16,
      keywords: [],
    };
    const hidden = { ...DEFAULT_SENSOR_VISIBILITY, malls: false };
    expect(isSearchResultShown(result, hidden, {})).toBe(false);
    const shown = { ...DEFAULT_SENSOR_VISIBILITY, malls: true };
    expect(isSearchResultShown(result, shown, {})).toBe(true);
  });

  test("every registry type has a generated row table", () => {
    for (const amenity of AMENITY_LAYERS) {
      expect(AMENITY_LAYER_BY_TYPE.get(amenity.type)).toBe(amenity);
      expect(AMENITY_COUNT_ROWS[amenity.type]).toBeDefined();
    }
  });
});
