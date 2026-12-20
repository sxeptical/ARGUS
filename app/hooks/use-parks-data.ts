"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  getParksSnapshot,
  loadParksData,
  retryParksData,
  subscribeParks,
  type ParksSnapshot,
} from "@/lib/data/parks";

/** Load the parks bundle while `enabled`, and re-render as it arrives. */
export function useParksData(enabled: boolean): ParksSnapshot & { retry: () => void } {
  const snapshot = useSyncExternalStore(subscribeParks, getParksSnapshot, getParksSnapshot);
  useEffect(() => {
    if (!enabled) return;
    if (snapshot.status === "idle") void loadParksData().catch(() => undefined);
  }, [enabled, snapshot.status]);
  return {
    ...snapshot,
    retry: () => {
      void retryParksData().catch(() => undefined);
    },
  };
}
