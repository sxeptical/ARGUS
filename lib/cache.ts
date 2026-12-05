/**
 * In-memory TTL cache with per-key producer deduplication, short negative
 * caching for failures, and oldest-entry eviction. State is per instance; the
 * server shares the `cache` singleton.
 */
import { ExternalApiError } from "@/lib/errors";
import { runAfterResponse } from "@/lib/after-response";

const MAX_ENTRIES = 500;
/** Failed producers are re-thrown for this long instead of retrying at once. */
const NEGATIVE_TTL_MS = 10_000;
/** Upper bound for a negative cache window, including upstream rate limits. */
const NEGATIVE_TTL_MAX_MS = 60_000;
/** Upper bound for serving a stale success while a refresh runs. */
export const MAX_STALE_WHILE_REVALIDATE_MS = 5 * 60 * 1000;

interface CacheEntry {
  readonly value?: unknown;
  readonly error?: unknown;
  readonly failed: boolean;
  readonly timestamp: number;
  readonly ttlMs: number;
  /** A background refresh failed; do not start another before this time. */
  readonly retryAt?: number;
  /** The failure to return while that cooldown is active. */
  readonly retryError?: unknown;
}

export interface CacheGetOptions<A> {
  /**
   * Aborts only this caller's wait, never the shared producer. Concurrent
   * callers keep the in-flight producer alive and can still populate the
   * cache, even if one request disconnects.
   */
  readonly signal?: AbortSignal;
  /** Override the negative-cache window for this key (capped at 60s). */
  readonly negativeTtlMs?: number;
  /** Choose a shorter TTL for partial results. */
  readonly ttlForValue?: (value: A) => number;
  /**
   * Serve the last success for this many milliseconds after its TTL while a
   * single background refresh runs. Capped at five minutes. Zero disables it.
   */
  readonly staleWhileRevalidateMs?: number;
}

/** Reject when `signal` aborts without cancelling the shared `promise`. */
const waitFor = <A>(promise: Promise<A>, signal?: AbortSignal): Promise<A> => {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<A>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
};

const negativeTtlFor = (error: unknown, override?: number): number => {
  const ttl =
    override ??
    (error instanceof ExternalApiError && error.status === 429
      ? NEGATIVE_TTL_MAX_MS
      : NEGATIVE_TTL_MS);
  return Math.min(ttl, NEGATIVE_TTL_MAX_MS);
};

export function createCache() {
  const entries = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<unknown>>();

  const store = (
    key: string,
    entry: Omit<CacheEntry, "timestamp">,
  ): void => {
    if (entries.size >= MAX_ENTRIES && !entries.has(key)) {
      let oldestKey = "";
      let oldest = Infinity;
      for (const [entryKey, cached] of entries) {
        if (cached.timestamp < oldest) {
          oldest = cached.timestamp;
          oldestKey = entryKey;
        }
      }
      entries.delete(oldestKey);
    }
    entries.set(key, { ...entry, timestamp: Date.now() });
  };

  /** Keep a stale success when its background refresh fails. */
  const deferStaleFailure = (
    key: string,
    error: unknown,
    negativeTtlMs?: number,
  ): boolean => {
    const entry = entries.get(key);
    if (!entry || entry.failed) return false;
    entries.set(key, {
      ...entry,
      retryAt: Date.now() + negativeTtlFor(error, negativeTtlMs),
      retryError: error,
    });
    return true;
  };

  return {
    /**
     * Return a fresh value, or run `producer` once and cache its result.
     * Failures are cached briefly so a down upstream is not retried by every
     * request; the original error object (and type) is re-thrown.
     */
    get<A>(
      key: string,
      ttlMs: number,
      producer: (context: { readonly background: boolean }) => Promise<A>,
      options: CacheGetOptions<A> = {},
    ): Promise<A> {
      const current = entries.get(key);
      // A negative entry uses its own short TTL; a success also honours the
      // caller's TTL cap (and `set` entries stay open-ended unless capped).
      const currentTtl = current?.failed
        ? current.ttlMs
        : Math.min(current?.ttlMs ?? 0, ttlMs);
      if (current && Date.now() - current.timestamp < currentTtl) {
        return current.failed
          ? Promise.reject(current.error)
          : Promise.resolve(current.value as A);
      }

      // Async wrapper so a producer that throws synchronously still rejects.
      const start = (mode: "foreground" | "background" = "foreground"): Promise<A> => {
        const run: Promise<A> = (async () =>
          producer({ background: mode === "background" }))()
          .then(
            (value) => {
              const entryTtl = options.ttlForValue
                ? options.ttlForValue(value)
                : ttlMs;
              store(key, { failed: false, value, ttlMs: entryTtl });
              return value;
            },
            (error: unknown) => {
              if (
                mode === "background" &&
                deferStaleFailure(key, error, options.negativeTtlMs)
              ) {
                throw error;
              }
              store(key, {
                failed: true,
                error,
                ttlMs: negativeTtlFor(error, options.negativeTtlMs),
              });
              throw error;
            },
          )
          .finally(() => {
            if (inFlight.get(key) === run) inFlight.delete(key);
          });
        inFlight.set(key, run);
        return run;
      };

      // Serve a recently expired success immediately and refresh it in the
      // background. The in-flight entry keeps concurrent callers to one
      // upstream request, and the bound prevents unbounded stale data.
      const staleMs = Math.min(
        Math.max(0, options.staleWhileRevalidateMs ?? 0),
        MAX_STALE_WHILE_REVALIDATE_MS,
      );
      if (current && !current.failed && staleMs > 0) {
        const age = Date.now() - current.timestamp;
        if (age >= currentTtl && age < currentTtl + staleMs) {
          if (
            !inFlight.has(key) &&
            (current.retryAt ?? 0) <= Date.now()
          ) {
            // The caller receives the stale value; the refresh must not turn
            // into an unhandled rejection when it fails, and it must outlive
            // the response on serverless platforms.
            runAfterResponse(start("background"));
          }
          return waitFor(
            Promise.resolve(current.value as A),
            options.signal,
          );
        }
      }

      // The stale window is over, but a failed background refresh may still
      // be cooling down. Reject with its error instead of hitting upstream
      // early; never extend the stale value past its bound.
      if (
        current &&
        !current.failed &&
        current.retryError !== undefined &&
        (current.retryAt ?? 0) > Date.now()
      ) {
        return Promise.reject(current.retryError);
      }

      const pending = inFlight.get(key) as Promise<A> | undefined;
      if (pending) return waitFor(pending, options.signal);

      return waitFor(start(), options.signal);
    },

    set(key: string, value: unknown): void {
      store(key, { failed: false, value, ttlMs: Number.POSITIVE_INFINITY });
    },

    /** Read a fresh value without running or caching a producer. */
    peek<A>(key: string, maxAgeMs: number): A | null {
      const entry = entries.get(key);
      if (!entry || entry.failed) return null;
      if (Date.now() - entry.timestamp >= maxAgeMs) return null;
      return entry.value as A;
    },

    clear(key?: string): void {
      if (key) {
        entries.delete(key);
        inFlight.delete(key);
      } else {
        entries.clear();
        inFlight.clear();
      }
    },
  };
}

export const cache = createCache();
