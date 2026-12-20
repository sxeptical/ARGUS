"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  getForecastGeometrySnapshot,
  loadForecastAreaGeometry,
  retryForecastAreaGeometry,
  subscribeForecastGeometry,
} from "@/lib/data/forecast-areas-geometry";

/** Load the forecast-area polygons once the weather panel needs them. */
export function useForecastGeometry() {
  const snapshot = useSyncExternalStore(
    subscribeForecastGeometry,
    getForecastGeometrySnapshot,
    getForecastGeometrySnapshot,
  );
  useEffect(() => {
    if (snapshot.status === "idle") void loadForecastAreaGeometry().catch(() => undefined);
  }, [snapshot.status]);
  return {
    ...snapshot,
    retry: () => {
      void retryForecastAreaGeometry().catch(() => undefined);
    },
  };
}
