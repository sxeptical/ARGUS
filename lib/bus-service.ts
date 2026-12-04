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
