/**
 * Runtime data-version helpers.
 *
 * JSON bundles live at stable paths but are fetched with `?v=<content hash>`.
 * A tab opened before a deploy still asks for its old hash and a static host
 * ignores the query, so the response body is checked against the hash compiled
 * into this build. A mismatch is surfaced to the user; it is never reloaded
 * automatically, because that could discard typed feedback or an open dialog.
 */
import { DATA_HASHES } from "@/lib/generated/data-hashes";

export type DataAsset = keyof typeof DATA_HASHES;

export const DATA_CHANGED_MESSAGE =
  "Map data changed on the server. Reload to update.";

let dataStale = false;
const staleListeners = new Set<() => void>();

/** Called by a failed hash check; hides the update toast's competing prompt. */
export function markDataStale(): void {
  if (dataStale) return;
  dataStale = true;
  if (typeof document !== "undefined") {
    document.documentElement.dataset.dataStale = "true";
  }
  for (const listener of staleListeners) listener();
}

export function subscribeDataStale(listener: () => void): () => void {
  staleListeners.add(listener);
  return () => staleListeners.delete(listener);
}

export function getDataStaleSnapshot(): boolean {
  return dataStale;
}

export function isDataChangedMessage(message: string | null | undefined): boolean {
  return message?.includes(DATA_CHANGED_MESSAGE) ?? false;
}

export function versionedUrl(path: string, asset: DataAsset): string {
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}v=${DATA_HASHES[asset]}`;
}

export async function contentHash(text: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
}

export async function verifyDataHash(text: string, asset: DataAsset): Promise<void> {
  const actual = await contentHash(text);
  if (actual === null || actual === DATA_HASHES[asset]) return;
  markDataStale();
  throw new Error(DATA_CHANGED_MESSAGE);
}
