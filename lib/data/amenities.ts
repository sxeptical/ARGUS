import {
  isAddressedPlace,
  isNullableNonNegativeInteger,
  isNullableString,
  isPhotoList,
} from "@/lib/bundle-validation";
import type { AmenitiesBundle, HawkerCentre, HawkerClosure, Mall } from "@/types";

const isMall = (value: unknown): value is Mall => {
  const mall = value as Partial<Mall>;
  return (
    isAddressedPlace(value) &&
    isNullableString(mall.openingHours) &&
    isNullableNonNegativeInteger(mall.stores) &&
    isNullableNonNegativeInteger(mall.fnb) &&
    isNullableString(mall.nearestMrt) &&
    isPhotoList(mall.photos)
  );
};

const isHawkerCentre = (value: unknown): value is HawkerCentre => {
  const hawker = value as Partial<HawkerCentre>;
  return (
    isAddressedPlace(value) &&
    isNullableNonNegativeInteger(hawker.stalls) &&
    (hawker.status === "open" || hawker.status === "planned") &&
    isNullableNonNegativeInteger(hawker.expectedYear) &&
    isPhotoList(hawker.photos)
  );
};

export function validateAmenitiesBundle(
  value: unknown,
): value is AmenitiesBundle {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<AmenitiesBundle>;
  return (
    Array.isArray(data.hawkers) &&
    Array.isArray(data.malls) &&
    data.hawkers.every(isHawkerCentre) &&
    data.malls.every(isMall)
  );
}

// Built by scripts/fetch-amenities.mjs; see that script for sources/licences.
// Fetched on demand by lib/amenity-data.ts, not imported into the JS graph.

/** Join the separately refreshed NEA closure periods onto their hawker rows. */
export function withHawkerClosures(
  bundle: AmenitiesBundle,
  closures: ReadonlyMap<string, HawkerClosure[]>,
): HawkerCentre[] {
  for (const id of closures.keys()) {
    if (!bundle.hawkers.some((hawker) => hawker.id === id))
      throw new Error(`Hawker closures reference unknown hawker centre ${id}`);
  }
  return bundle.hawkers.map((hawker) => ({
    ...hawker,
    closures: closures.get(hawker.id) ?? [],
  }));
}
