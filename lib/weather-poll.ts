/** The server retries partial feeds after 30 s; match that rather than 5 min. */
export const PARTIAL_WEATHER_POLL_MS = 30_000;

export function weatherRefreshInterval(
  partial: boolean,
  fullIntervalMs: number,
): number {
  return partial ? PARTIAL_WEATHER_POLL_MS : fullIntervalMs;
}
