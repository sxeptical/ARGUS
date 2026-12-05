import { isAddressedPlace } from "@/lib/bundle-validation";
import type { Pharmacy } from "@/types";

export function validatePharmaciesBundle(value: unknown): value is Pharmacy[] {
  return Array.isArray(value) && value.every(isAddressedPlace);
}

// Built by scripts/fetch-pharmacies.mjs; see that script for sources/licences.
