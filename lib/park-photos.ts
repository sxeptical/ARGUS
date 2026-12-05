/**
 * Lazy loader for park photo credits. The bundle is small (~70 KB) but is
 * only needed by a park hover popup or focus dialog, so it rides along with
 * the parks layer instead of the initial JavaScript graph.
 */
import { isPhotoList } from "@/lib/bundle-validation";
import { verifyDataHash, versionedUrl } from "@/lib/data-version";
import type { PlacePhoto } from "@/types";

export type ParkPhotosStatus = "idle" | "loading" | "ready" | "error";

export type ParkPhotosSnapshot = {
  readonly status: ParkPhotosStatus;
  readonly photos: ReadonlyMap<string, PlacePhoto[]> | null;
  readonly error: string | null;
};

export function validateParkPhotos(value: unknown): value is Record<string, PlacePhoto[]> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every(isPhotoList);
}

let snapshot: ParkPhotosSnapshot = { status: "idle", photos: null, error: null };
let inflight: Promise<ReadonlyMap<string, PlacePhoto[]>> | null = null;
const listeners = new Set<() => void>();

function publish(next: ParkPhotosSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function subscribeParkPhotos(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getParkPhotosSnapshot(): ParkPhotosSnapshot {
  return snapshot;
}

export function loadParkPhotos(): Promise<ReadonlyMap<string, PlacePhoto[]>> {
  if (snapshot.status === "ready" && snapshot.photos) return Promise.resolve(snapshot.photos);
  if (inflight) return inflight;
  publish({ status: "loading", photos: snapshot.photos, error: null });
  inflight = fetch(versionedUrl("/park-photos.json", "parkPhotos"))
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    })
    .then(async (text) => {
      await verifyDataHash(text, "parkPhotos");
      const raw = JSON.parse(text) as unknown;
      if (!validateParkPhotos(raw)) throw new Error("Invalid park photo bundle");
      const photos = new Map(Object.entries(raw)) as ReadonlyMap<string, PlacePhoto[]>;
      publish({ status: "ready", photos, error: null });
      return photos;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error && error.message ? error.message : "Could not load park photos";
      publish({ status: "error", photos: snapshot.photos, error: message });
      throw error;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function retryParkPhotos(): Promise<ReadonlyMap<string, PlacePhoto[]>> {
  if (snapshot.status === "ready" && snapshot.photos) return Promise.resolve(snapshot.photos);
  publish({ status: "idle", photos: snapshot.photos, error: null });
  return loadParkPhotos();
}

const NO_PHOTOS: PlacePhoto[] = [];

/** Current photos for a park; empty until the bundle has loaded. */
export const photosForPark = (name: string): PlacePhoto[] => snapshot.photos?.get(name) ?? NO_PHOTOS;
