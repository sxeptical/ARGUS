"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  getParkPhotosSnapshot,
  loadParkPhotos,
  retryParkPhotos,
  subscribeParkPhotos,
} from "@/lib/park-photos";

/** Load park photos when a park needs them; returns the current snapshot. */
export function useParkPhotos(enabled = true) {
  const snapshot = useSyncExternalStore(
    subscribeParkPhotos,
    getParkPhotosSnapshot,
    getParkPhotosSnapshot,
  );
  useEffect(() => {
    if (enabled && snapshot.status === "idle") void loadParkPhotos().catch(() => undefined);
  }, [enabled, snapshot.status]);
  return {
    ...snapshot,
    retry: () => {
      void retryParkPhotos().catch(() => undefined);
    },
  };
}
