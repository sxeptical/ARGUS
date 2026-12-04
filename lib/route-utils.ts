/**
 * Route handler helper. Rate limiting precedes validation so malformed requests
 * also consume budget; allowed requests invoke the producer lazily.
 */
import { extractClientIp, rateLimiter } from "@/lib/rate-limit";
import {
  BadRequestError,
  ExternalApiError,
  ForbiddenError,
  SchemaParseError,
  TimeoutError,
} from "@/lib/errors";

// 5-digit LTA bus stop code, as accepted by the LTA BusArrival endpoint.
export const BUS_STOP_ID_RE = /^\d{5}$/;

// LTA bus service numbers: digits with optional trailing letter(s), e.g. 12, 12e, NR1.
export const BUS_SERVICE_NO_RE = /^[A-Za-z0-9]{1,8}$/;

export interface SharedCachePolicy<A = unknown> {
  /** CDN freshness window in seconds (`s-maxage`). */
  readonly sMaxAgeSeconds: number;
  /** How long a CDN may serve stale while revalidating in the background. */
  readonly staleWhileRevalidateSeconds: number;
  /** Return false to keep a particular response out of the shared cache. */
  readonly cacheable?: (value: A) => boolean;
}

/**
 * CDN policies for GET feeds whose body is identical for every user. The
 * in-memory cache has its own TTL and stale window, so worst-case data age is:
 * memory TTL + memory stale window + `sMaxAgeSeconds` + CDN stale window.
 *
 * CDNs key by the full path and query string, so per-stop (bus arrivals) and
 * per-service (bus routes) responses never share an entry. A deployment must
 * not strip query parameters from the cache key.
 */
export const SHARED_FEED_CACHE = {
  /** 15 s feeds: flights, bus arrivals. */
  live: { sMaxAgeSeconds: 3, staleWhileRevalidateSeconds: 2 },
  /** 60 s feeds: cameras, incidents, carparks, taxis, train alerts. */
  minute: { sMaxAgeSeconds: 5, staleWhileRevalidateSeconds: 5 },
  /** 2 min feeds: weather alerts, wind. */
  short: { sMaxAgeSeconds: 5, staleWhileRevalidateSeconds: 5 },
  /** 5 min feeds: traffic, travel times, EV chargers, weather, heat stress. */
  standard: { sMaxAgeSeconds: 10, staleWhileRevalidateSeconds: 10 },
  /** 10–15 min feeds: train crowds, news. */
  slow: { sMaxAgeSeconds: 15, staleWhileRevalidateSeconds: 15 },
  /** Day-scale catalogues: bus stops/routes, flight routes. */
  catalogue: { sMaxAgeSeconds: 30, staleWhileRevalidateSeconds: 30 },
} as const satisfies Record<string, SharedCachePolicy>;

type RouteOptions<A> = {
  readonly maxRequests?: number;
  readonly serviceLabel: string;
  readonly sharedCache?: SharedCachePolicy<A>;
};

/** Overall per-request budget; `produce` receives an AbortSignal at this deadline. */
export const ROUTE_DEADLINE_MS = 20_000;

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

const sharedCacheControl = <A>(policy: SharedCachePolicy<A>): string => {
  const sMaxAge = Math.max(0, Math.floor(policy.sMaxAgeSeconds));
  const stale = Math.max(0, Math.floor(policy.staleWhileRevalidateSeconds));
  return `public, max-age=0, s-maxage=${sMaxAge}, stale-while-revalidate=${stale}`;
};

const jsonResponse = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response =>
  Response.json(body, {
    status,
    headers: { ...NO_STORE_HEADERS, ...headers },
  });

export function requiredQueryParam(
  request: Request,
  name: string,
  pattern: RegExp,
  requirement: string,
): string {
  const value = new URL(request.url).searchParams.get(name)?.trim() ?? "";
  if (!value) {
    throw new BadRequestError({
      message: `Query param ${name} is required`,
    });
  }
  if (!pattern.test(value)) {
    throw new BadRequestError({
      message: `Query param ${name} ${requirement}`,
    });
  }
  return value;
}

export function optionalQueryParam(
  request: Request,
  name: string,
  pattern: RegExp,
  requirement: string,
): string | undefined {
  const value = new URL(request.url).searchParams.get(name)?.trim() || undefined;
  if (value !== undefined && !pattern.test(value)) {
    throw new BadRequestError({
      message: `Query param ${name} ${requirement}`,
    });
  }
  return value;
}

const errorToResponse = (
  error: unknown,
  scope: string,
  serviceLabel: string,
): Response => {
  if (error instanceof BadRequestError) {
    return jsonResponse({ error: error.message }, 400);
  }
  if (error instanceof ForbiddenError) {
    return jsonResponse({ error: error.message }, 403);
  }
  if (error instanceof TimeoutError) {
    return jsonResponse({ error: `${serviceLabel} timed out` }, 504);
  }
  if (error instanceof SchemaParseError) {
    return jsonResponse(
      { error: `${serviceLabel} returned an unexpected response` },
      502,
    );
  }
  if (error instanceof ExternalApiError) {
    // Missing server-side API keys are a deployment misconfiguration, not a
    // transient upstream outage. Surface as 500 so ops can distinguish
    // "not configured" from "temporarily unavailable".
    if (
      error.status === 401 &&
      /missing|placeholder|API_KEY/i.test(error.message)
    ) {
      console.error(`[${serviceLabel}] misconfigured: ${error.message}`);
      return jsonResponse({ error: `${serviceLabel} is not configured` }, 500);
    }
    if (error.status === 429) {
      return jsonResponse(
        { error: `${serviceLabel} is temporarily rate limited` },
        429,
        { "Retry-After": "60" },
      );
    }
    if (error.status === 404) {
      return jsonResponse(
        { error: error.message || `${serviceLabel} not found` },
        404,
      );
    }
    return jsonResponse(
      { error: `${serviceLabel} is temporarily unavailable` },
      error.status >= 500 ? 502 : 503,
    );
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    // The client disconnected; no one receives this response. Avoid logging
    // it as an unhandled server error.
    return jsonResponse({ error: "Request aborted" }, 499);
  }
  console.error(`[${scope}] unhandled error`, error);
  return jsonResponse({ error: "Internal server error" }, 500);
};

export async function handle<A>(
  request: Request,
  scope: string,
  options: RouteOptions<A>,
  produce: (signal: AbortSignal) => A | Promise<A>,
): Promise<Response> {
  const deadlineError = new TimeoutError({
    service: options.serviceLabel,
    message: `${options.serviceLabel} timed out`,
  });
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(deadlineError),
    ROUTE_DEADLINE_MS,
  );
  const signal = AbortSignal.any([request.signal, deadline.signal]);

  const decision = rateLimiter.check(extractClientIp(request), {
    scope,
    maxRequests: options.maxRequests,
  });

  if (!decision.allowed) {
    clearTimeout(timer);
    const retryAfterSeconds = Math.max(1, Math.ceil(decision.resetMs / 1000));
    return jsonResponse(
      { error: "Too many requests" },
      429,
      {
        "Retry-After": String(retryAfterSeconds),
        "X-RateLimit-Remaining": String(decision.remaining),
        // Conventional Unix timestamp in seconds (not milliseconds).
        "X-RateLimit-Reset": String(
          Math.ceil((Date.now() + decision.resetMs) / 1000),
        ),
      },
    );
  }

  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    const abort = () => {
      if (deadline.signal.aborted) {
        reject(deadlineError);
      } else {
        reject(
          request.signal.reason ??
            new DOMException("Request aborted", "AbortError"),
        );
      }
    };
    onAbort = abort;
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });

  try {
    const value = await Promise.race([produce(signal), abortPromise]);
    const policy = options.sharedCache;
    const cacheable = policy && (policy.cacheable?.(value) ?? true);
    return jsonResponse(
      value,
      200,
      cacheable && policy
        ? { "Cache-Control": sharedCacheControl(policy) }
        : {},
    );
  } catch (error) {
    return errorToResponse(error, scope, options.serviceLabel);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
