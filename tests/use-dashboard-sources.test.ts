import { describe, expect, test } from "bun:test";
import {
  sourceSwrOptions,
  toSourceState,
} from "@/app/hooks/use-dashboard-sources";

// SWR 2.5.1 merges user options over its defaults with a plain spread, so an
// explicit `onSuccess: undefined` replaces SWR's default no-op. After a
// successful fetch SWR calls `getConfig().onSuccess(...)` unguarded, the throw
// is recorded as the source's error, and toSourceState marks it "stale".
// Model that merge + call here (the parts SWR itself performs) to pin the
// contract without rendering hooks.
const SWR_DEFAULTS = {
  onSuccess: () => {},
  onError: () => {},
  onLoadingSlow: () => {},
  onDiscarded: () => {},
};

type SwrOptions<T> = ReturnType<typeof sourceSwrOptions<T>>;

function mergedConfig<T>(options: SwrOptions<T>) {
  return { ...SWR_DEFAULTS, ...options };
}

const SOURCE = {
  key: "cameras",
  label: "Traffic Cameras",
  url: "/api/cameras",
  refreshMs: 60_000,
};

/** Run one successful fetch through SWR's merge + onSuccess call, then map
 * the (data, error) pair to a source state the way the dashboard does. */
function simulateSuccessfulFetch<T>(options: SwrOptions<T>, data: T) {
  const config = mergedConfig(options);
  let error: Error | undefined;
  try {
    (config.onSuccess as (d: T, key: string, c: unknown) => void)(
      data,
      SOURCE.url,
      config,
    );
  } catch (caught) {
    error = caught instanceof Error ? caught : new Error(String(caught));
  }
  return { state: toSourceState(SOURCE, { data, error }), error };
}

describe("sourceSwrOptions", () => {
  test("a source without onSuccess ends ok with no error after a successful fetch", () => {
    const options = sourceSwrOptions<string[]>(SOURCE);
    const { state, error } = simulateSuccessfulFetch(options, ["cam-1"]);
    expect(error).toBeUndefined();
    expect(state).toEqual({
      key: "cameras",
      label: "Traffic Cameras",
      status: "ok",
    });
  });

  test("no option key is present with value undefined when onSuccess is omitted", () => {
    const options = sourceSwrOptions<string[]>(SOURCE);
    expect(Object.hasOwn(options, "onSuccess")).toBe(false);
    for (const [key, value] of Object.entries(options)) {
      expect([key, value]).not.toEqual([key, undefined]);
      expect(value).not.toBeUndefined();
    }
  });

  test("a provided onSuccess is passed through and invoked with the fetched data", () => {
    const seen: string[][] = [];
    const options = sourceSwrOptions<string[]>(SOURCE, false, undefined, (data) => {
      seen.push(data);
    });
    expect(Object.hasOwn(options, "onSuccess")).toBe(true);
    const { state, error } = simulateSuccessfulFetch(options, ["cam-1"]);
    expect(error).toBeUndefined();
    expect(state.status).toBe("ok");
    expect(seen).toEqual([["cam-1"]]);
  });

  test("refresh cadence and retry options are preserved", () => {
    expect(sourceSwrOptions(SOURCE).refreshInterval).toBe(60_000);
    expect(sourceSwrOptions(SOURCE, true, 30_000).refreshInterval).toBe(30_000);
    expect(sourceSwrOptions(SOURCE, true).refreshWhenHidden).toBe(true);
    expect(sourceSwrOptions(null).refreshInterval).toBe(0);
    const options = sourceSwrOptions(SOURCE);
    expect(options.revalidateOnFocus).toBe(true);
    expect(options.dedupingInterval).toBe(5_000);
    expect(options.errorRetryCount).toBe(3);
    expect(options.errorRetryInterval).toBe(5_000);
  });
});
