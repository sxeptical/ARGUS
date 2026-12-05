import { mergePointLists } from "@/lib/local-history";

/** Service numbers are labels, not identifiers: "12e" and "12E" are the same bus. */

export function normalizeServiceNo(serviceNo: string): string {
  return serviceNo.trim().toUpperCase();
}

export function sameServiceNo(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return a != null && b != null && normalizeServiceNo(a) === normalizeServiceNo(b);
}

/** History is keyed by stop and service; normalising keeps polls from splitting. */
export function busHistoryKey(stopCode: string, serviceNo: string): string {
  return `${stopCode}:${normalizeServiceNo(serviceNo)}`;
}

/**
 * Migrate saved history keys written before service normalisation ("stop:12e")
 * and merge them into the canonical bucket, keeping the newest point per
 * timestamp. Unknown key shapes are left alone.
 */
export function normalizeBusHistoryKeys<T extends { timestamp: string }>(
  store: Readonly<Record<string, ReadonlyArray<T>>>,
): Record<string, ReadonlyArray<T>> {
  const normalized: Record<string, ReadonlyArray<T>> = {};
  for (const [key, points] of Object.entries(store)) {
    const separator = key.indexOf(":");
    const nextKey =
      separator > 0
        ? busHistoryKey(key.slice(0, separator), key.slice(separator + 1))
        : key;
    const existing = normalized[nextKey];
    normalized[nextKey] = existing ? mergePointLists(existing, points) : points;
  }
  return normalized;
}
