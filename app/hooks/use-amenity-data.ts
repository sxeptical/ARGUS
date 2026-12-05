"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  getAmenitySnapshot,
  loadAmenityPlaces,
  retryAmenityIndexFailures,
  retryAmenityPlaces,
  subscribeAmenities,
  type AmenitySnapshot,
} from "@/lib/amenity-data";
import type { AmenityType } from "@/types";

/**
 * Load every amenity layer that is currently visible. Loaded layers stay
 * cached when hidden again, so re-toggling is instant.
 */
export function useAmenityData(enabledTypes: ReadonlyArray<AmenityType>): AmenitySnapshot & {
  retry: (type: AmenityType) => void;
  retryIndexFailures: () => void;
} {
  const snapshot = useSyncExternalStore(subscribeAmenities, getAmenitySnapshot, getAmenitySnapshot);
  const enabledKey = enabledTypes.join(",");
  useEffect(() => {
    for (const type of enabledTypes) {
      if (snapshot.statuses[type] === "idle") void loadAmenityPlaces(type).catch(() => undefined);
    }
    // enabledKey collapses the array identity; statuses is read fresh per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabledKey, snapshot.version]);
  const retryIndexFailures = () => {
    void retryAmenityIndexFailures().catch(() => undefined);
  };

  return {
    ...snapshot,
    retry: (type) => {
      if (snapshot.errorCauses[type] === "index") {
        retryIndexFailures();
        return;
      }
      void retryAmenityPlaces(type).catch(() => undefined);
    },
    retryIndexFailures,
  };
}
