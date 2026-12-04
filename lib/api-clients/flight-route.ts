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
};

const DEFINITIVE_MISS: RouteLookupResult = { route: null, definitive: true };
const transientMiss = (): RouteLookupResult => ({ route: null, definitive: false });

/**
 * One shared limiter for every route upstream call, whether it was started by
 * a foreground request or a stale-while-revalidate refresh. Forty expired
 * callsigns otherwise fan out to forty adsbdb/hexdb requests at once, above
 * the per-flight enrichment cap.
 */
export const MAX_CONCURRENT_ROUTE_LOOKUPS = 8;

let activeRouteLookups = 0;
const waitingRouteLookups: Array<() => void> = [];

const acquireRouteLookup = (): Promise<void> =>
  new Promise((resolve) => {
    if (activeRouteLookups < MAX_CONCURRENT_ROUTE_LOOKUPS) {
      activeRouteLookups += 1;
      resolve();
      return;
    }
    waitingRouteLookups.push(resolve);
  });

const releaseRouteLookup = (): void => {
  const next = waitingRouteLookups.shift();
  if (next) {
    next();
    return;
  }
  activeRouteLookups = Math.max(0, activeRouteLookups - 1);
};

const withRouteLookupSlot = async <A>(run: () => Promise<A>): Promise<A> => {
  await acquireRouteLookup();
  try {
    return await run();
  } finally {
    releaseRouteLookup();
  }
};

/** 404 means "this callsign has no route"; anything else may be transient. */
const lookupFailure = (error: unknown): RouteLookupResult =>
  error instanceof ExternalApiError && error.status === 404
    ? DEFINITIVE_MISS
    : transientMiss();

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
): Promise<FlightRouteInfo | null> => {
  const callsign = rawCallsign.trim().toUpperCase();
  if (!callsign) return Promise.resolve(null);
  return cache
    .get<FlightRouteInfo | null>(
      `flight-route:${callsign}`,
      ROUTE_CACHE_TTL_MS,
      () =>
        withRouteLookupSlot(async () => {
          const fromAdsbdb = await fetchFromAdsbdb(callsign);
          if (fromAdsbdb.route) return fromAdsbdb.route;

          const fromHexdb = await fetchFromHexdb(callsign);
          if (fromHexdb.route) return fromHexdb.route;

          // A null is only worth six hours when both providers really said
          // there is no such route. If either failed transiently, throw so
          // the cache uses its short negative TTL and retries soon.
          if (fromAdsbdb.definitive && fromHexdb.definitive) return null;
          throw transientRouteError();
        }),
      { signal, staleWhileRevalidateMs: 60_000 },
    )
    .catch((error: unknown) => {
      if (
        error instanceof ExternalApiError &&
        error.service === "flight-route"
      ) {
        return null;
      }
      throw error;
    });
};
