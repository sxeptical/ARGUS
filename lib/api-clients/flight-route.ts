/**
 * On-demand callsign -> origin/destination route lookup using adsbdb.com
 * (primary) and hexdb.io (fallback). Both are free and keyless; routes and
 * definitive misses are cached for 6 hours per callsign since schedules rarely
 * change mid-day, while transient failures use the short negative cache.
 */
import { cache } from "@/lib/cache";
import { ExternalApiError } from "@/lib/errors";
import {
  AdsbdbCallsignResponseSchema,
  HexdbRouteResponseSchema,
} from "@/types/schemas";
import type { FlightRouteEndpoint, FlightRouteInfo } from "@/types";
import { httpGetJson } from "./http";

const ADSBDB_BASE_URL = "https://api.adsbdb.com/v0";
const HEXDB_BASE_URL = "https://hexdb.io/api/v1";
const ROUTE_TIMEOUT_MS = 4_500;
const ROUTE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const cleanString = (value?: string | null): string | null => {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
};

const toEndpoint = (raw?: {
  iata_code?: string | null;
  icao_code?: string | null;
  name?: string | null;
  municipality?: string | null;
  country_name?: string | null;
} | null): FlightRouteEndpoint | null => {
  if (!raw) return null;
  const endpoint: FlightRouteEndpoint = {
    iata: cleanString(raw.iata_code),
    icao: cleanString(raw.icao_code),
    name: cleanString(raw.name),
    city: cleanString(raw.municipality),
    country: cleanString(raw.country_name),
  };
  return endpoint.iata || endpoint.icao || endpoint.name ? endpoint : null;
};

type RouteLookupResult = {
  readonly route: FlightRouteInfo | null;
  /** True only when the provider says the callsign has no route. */
  readonly definitive: boolean;
  /** The original failure, when this result is transient. */
  readonly error?: unknown;
};

const DEFINITIVE_MISS: RouteLookupResult = { route: null, definitive: true };
const transientMiss = (error: unknown): RouteLookupResult => ({
  route: null,
  definitive: false,
  error,
});

export type FlightRoutePriority = "user" | "enrichment" | "background";

/**
 * One shared limiter for every route upstream call: user clicks, enrichment,
 * and stale-while-revalidate refreshes. Total capacity is 16, background
 * refreshes are capped at 8, and one slot is permanently reserved for user
 * clicks (non-user work can occupy at most 15).
 */
export const MAX_CONCURRENT_ROUTE_LOOKUPS = 16;
export const MAX_BACKGROUND_ROUTE_LOOKUPS = 8;
const MAX_NON_USER_ROUTE_LOOKUPS = MAX_CONCURRENT_ROUTE_LOOKUPS - 1;
const PRIORITY_RANK: Readonly<Record<FlightRoutePriority, number>> = {
  user: 0,
  enrichment: 1,
  background: 2,
};

interface QueuedRouteLookup {
  readonly id: string;
  priority: FlightRoutePriority;
  readonly sequence: number;
  readonly resolve: (priority: FlightRoutePriority) => void;
}

let activeRouteLookups = 0;
let activeBackgroundLookups = 0;
let activeUserLookups = 0;
let activeEnrichmentLookups = 0;
let lookupSequence = 0;
const queuedRouteLookups: QueuedRouteLookup[] = [];

export interface RouteLookupStats {
  readonly active: number;
  readonly user: number;
  readonly enrichment: number;
  readonly background: number;
  readonly queued: number;
}

/** Read-only diagnostics for the shared limiter. */
export const getRouteLookupStats = (): RouteLookupStats => ({
  active: activeRouteLookups,
  user: activeUserLookups,
  enrichment: activeEnrichmentLookups,
  background: activeBackgroundLookups,
  queued: queuedRouteLookups.length,
});

/**
 * Test-only: forget all in-flight/queued limiter state so one test cannot
 * leak slots into the next. Call only while no lookup is running; queued
 * acquires are dropped rather than resolved.
 */
export function __resetRouteLookupLimiterForTests(): void {
  activeRouteLookups = 0;
  activeUserLookups = 0;
  activeEnrichmentLookups = 0;
  activeBackgroundLookups = 0;
  lookupSequence = 0;
  queuedRouteLookups.length = 0;
}

const canStartRouteLookup = (priority: FlightRoutePriority): boolean => {
  if (priority === "user") {
    return activeRouteLookups < MAX_CONCURRENT_ROUTE_LOOKUPS;
  }
  if (activeRouteLookups >= MAX_NON_USER_ROUTE_LOOKUPS) return false;
  return (
    priority !== "background" ||
    activeBackgroundLookups < MAX_BACKGROUND_ROUTE_LOOKUPS
  );
};

const sortRouteQueue = (): void => {
  queuedRouteLookups.sort(
    (a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      a.sequence - b.sequence,
  );
};

const activateRouteLookup = (priority: FlightRoutePriority): void => {
  activeRouteLookups += 1;
  if (priority === "user") activeUserLookups += 1;
  else if (priority === "enrichment") activeEnrichmentLookups += 1;
  else activeBackgroundLookups += 1;
};

const deactivateRouteLookup = (priority: FlightRoutePriority): void => {
  activeRouteLookups = Math.max(0, activeRouteLookups - 1);
  if (priority === "user") {
    activeUserLookups = Math.max(0, activeUserLookups - 1);
  } else if (priority === "enrichment") {
    activeEnrichmentLookups = Math.max(0, activeEnrichmentLookups - 1);
  } else {
    activeBackgroundLookups = Math.max(0, activeBackgroundLookups - 1);
  }
};

const drainRouteQueue = (): void => {
  let index = 0;
  while (index < queuedRouteLookups.length) {
    const entry = queuedRouteLookups[index];
    if (!canStartRouteLookup(entry.priority)) {
      index += 1;
      continue;
    }
    queuedRouteLookups.splice(index, 1);
    activateRouteLookup(entry.priority);
    entry.resolve(entry.priority);
    // Restart at the head: newly opened capacity still respects priority.
    index = 0;
  }
};

const acquireRouteLookup = (
  id: string,
  priority: FlightRoutePriority,
): Promise<FlightRoutePriority> =>
  new Promise((resolve) => {
    queuedRouteLookups.push({
      id,
      priority,
      sequence: lookupSequence,
      resolve,
    });
    lookupSequence += 1;
    sortRouteQueue();
    drainRouteQueue();
  });

const promoteQueuedRouteLookup = (id: string): void => {
  let promoted = false;
  for (const entry of queuedRouteLookups) {
    if (entry.id !== id || entry.priority === "user") continue;
    entry.priority = "user";
    promoted = true;
  }
  if (!promoted) return;
  sortRouteQueue();
  drainRouteQueue();
};

const releaseRouteLookup = (priority: FlightRoutePriority): void => {
  deactivateRouteLookup(priority);
  drainRouteQueue();
};

const withRouteLookupSlot = async <A>(
  id: string,
  priority: FlightRoutePriority,
  run: () => Promise<A>,
): Promise<A> => {
  const activePriority = await acquireRouteLookup(id, priority);
  try {
    return await run();
  } finally {
    // Promotion may have changed the priority while this waited in the queue.
    releaseRouteLookup(activePriority);
  }
};

/** 404 means "this callsign has no route"; anything else may be transient. */
const lookupFailure = (error: unknown): RouteLookupResult =>
  error instanceof ExternalApiError && error.status === 404
    ? DEFINITIVE_MISS
    : transientMiss(error);

const fetchFromAdsbdb = async (
  callsign: string,
): Promise<RouteLookupResult> => {
  try {
    const payload = await httpGetJson(
      "adsbdb",
      `${ADSBDB_BASE_URL}/callsign/${encodeURIComponent(callsign)}`,
      { Accept: "application/json" },
      AdsbdbCallsignResponseSchema,
      ROUTE_TIMEOUT_MS,
    );
    if (typeof payload.response === "string") return DEFINITIVE_MISS;
    const route = payload.response.flightroute;
    if (!route) return DEFINITIVE_MISS;
    const origin = toEndpoint(route.origin);
    const destination = toEndpoint(route.destination);
    if (!origin && !destination) return DEFINITIVE_MISS;
    return {
      definitive: true,
      route: {
        callsign,
        iataFlight: cleanString(route.callsign_iata),
        airline: cleanString(route.airline?.name),
        origin,
        destination,
      },
    };
  } catch (error) {
    // adsbdb is the primary only: a bad payload or timeout should still let
    // the hexdb fallback answer, but that failure must not be remembered as
    // a definitive "no route".
    return lookupFailure(error);
  }
};

const fetchFromHexdb = async (
  callsign: string,
): Promise<RouteLookupResult> => {
  try {
    const payload = await httpGetJson(
      "hexdb",
      `${HEXDB_BASE_URL}/route/iata/${encodeURIComponent(callsign)}`,
      { Accept: "application/json" },
      HexdbRouteResponseSchema,
      ROUTE_TIMEOUT_MS,
    );
    const rawRoute = cleanString(payload.route);
    if (!rawRoute) return DEFINITIVE_MISS;
    const parts = rawRoute
      .split("-")
      .map((part) => part.trim().toUpperCase())
      .filter(Boolean);
    if (parts.length < 2) return DEFINITIVE_MISS;
    return {
      definitive: true,
      route: {
        callsign,
        iataFlight: null,
        airline: null,
        origin: { iata: parts[0], icao: null, name: null, city: null, country: null },
        destination: {
          iata: parts[parts.length - 1],
          icao: null,
          name: null,
          city: null,
          country: null,
        },
      },
    };
  } catch (error) {
    return lookupFailure(error);
  }
};

const transientRouteError = (): ExternalApiError =>
  new ExternalApiError({
    service: "flight-route",
    status: 502,
    message: "Flight route lookup temporarily unavailable",
  });

export const getFlightRoute = (
  rawCallsign: string,
  signal?: AbortSignal,
  priority: FlightRoutePriority = "user",
): Promise<FlightRouteInfo | null> => {
  const callsign = rawCallsign.trim().toUpperCase();
  if (!callsign) return Promise.resolve(null);

  // A user may ask for a callsign whose stale refresh is still queued. Raise
  // it before joining the shared cache entry.
  if (priority === "user") promoteQueuedRouteLookup(callsign);

  const result = cache.get<FlightRouteInfo | null>(
    `flight-route:${callsign}`,
    ROUTE_CACHE_TTL_MS,
    ({ background }) =>
      withRouteLookupSlot(
        callsign,
        background ? "background" : priority,
        async () => {
          const fromAdsbdb = await fetchFromAdsbdb(callsign);
          if (fromAdsbdb.route) return fromAdsbdb.route;

          const fromHexdb = await fetchFromHexdb(callsign);
          if (fromHexdb.route) return fromHexdb.route;

          // A null is only worth six hours when both providers really said
          // there is no such route. If either failed transiently, throw so
          // the cache uses its short negative TTL and retries soon.
          if (fromAdsbdb.definitive && fromHexdb.definitive) return null;
          throw (
            fromAdsbdb.error ??
            fromHexdb.error ??
            transientRouteError()
          );
        },
      ),
    { signal, staleWhileRevalidateMs: 60_000 },
  );

  // Enrichment and background work treat an unavailable route as "unknown".
  // The user-facing endpoint surfaces the provider error instead, so `handle`
  // can keep transient failures out of the public CDN cache.
  return priority === "user" ? result : result.catch(() => null);
};
