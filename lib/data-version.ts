/**
 * Runtime data-version helpers.
 *
 * JSON bundles live at stable paths but are fetched with `?v=<content hash>`.
 * A tab opened before a deploy still asks for its old hash and a static host
 * ignores the query, so the response body is checked against the hash compiled
 * into this build. A mismatch means the tab's generated index no longer
 * matches the data; reload once so it picks up the new build.
 */
import { DATA_HASHES } from "@/lib/generated/data-hashes";

export type DataAsset = keyof typeof DATA_HASHES;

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

  const marker = `argus.data-version.${DATA_HASHES[asset]}`;
  if (typeof window !== "undefined" && typeof sessionStorage !== "undefined") {
    try {
      if (sessionStorage.getItem(marker) !== "1") {
        sessionStorage.setItem(marker, "1");
        window.location.reload();
      }
    } catch {
      // Storage unavailable: fall through to the visible error banner.
    }
  }
  throw new Error("Map data changed on the server. Reload to update.");
}
