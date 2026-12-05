import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  __swapAmenityIndexStoreForTests,
  createAmenityIndexStore,
  getAmenityIndexSnapshot,
  loadAmenityIndex,
} from "@/lib/amenity-index";
import {
  getAmenityPlaces,
  getAmenitySnapshot,
  loadAmenityPlaces,
  retryAmenityIndexFailures,
  retryAmenityPlaces,
} from "@/lib/amenity-data";
import * as detail from "@/lib/generated/amenity-index-full";

// These three layers are not used by any other test file, so their module
// state cannot leak into (or from) the other amenity loader tests.
const healthcareText = readFileSync("public/healthcare.json", "utf8");
const amenitiesText = readFileSync("public/amenities.json", "utf8");
const hawkerClosuresText = readFileSync("public/hawker-closures.json", "utf8");

const originalFetch = globalThis.fetch;

const pristineStore = () =>
  createAmenityIndexStore(() => import("@/lib/generated/amenity-index-full"));

afterEach(() => {
  globalThis.fetch = originalFetch;
  __swapAmenityIndexStoreForTests(pristineStore());
});

const pathOf = (input: RequestInfo | URL) => {
  const url =
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return new URL(url, "http://local").pathname;
};

type Handler = () => Response | Promise<Response>;

function mockFetch(routes: Record<string, Handler>, counts: Record<string, number>) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = pathOf(input);
    const handler = routes[path];
    if (!handler) return new Response("nope", { status: 404 });
    counts[path] = (counts[path] ?? 0) + 1;
    return handler();
  }) as unknown as typeof fetch;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function settleUntil(predicate: () => boolean) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
  expect(predicate()).toBe(true);
}

describe("amenity layers waiting for the detail index", () => {
  test("radius effect load publishes a parked layer without refetching records", async () => {
    let indexCalls = 0;
    __swapAmenityIndexStoreForTests(
      createAmenityIndexStore(() => {
        indexCalls += 1;
        if (indexCalls === 1) return Promise.reject(new Error("index chunk failed"));
        return Promise.resolve(detail);
      }),
    );
    const counts: Record<string, number> = {};
    mockFetch(
      { "/healthcare.json": () => new Response(healthcareText, { status: 200 }) },
      counts,
    );

    await expect(loadAmenityPlaces("healthcare")).rejects.toThrow("index chunk failed");
    expect(getAmenitySnapshot().statuses.healthcare).toBe("error");
    expect(getAmenitySnapshot().errorCauses.healthcare).toBe("index");
    expect(getAmenityPlaces("healthcare")).toBeNull();
    expect(counts["/healthcare.json"]).toBe(1);

    // What the radius effect in app/hooks/use-dashboard-state.ts calls.
    await loadAmenityIndex();

    expect(getAmenitySnapshot().statuses.healthcare).toBe("ready");
    expect(getAmenitySnapshot().errorCauses.healthcare).toBeUndefined();
    expect(getAmenityPlaces("healthcare")).toHaveLength(1460);
    expect(counts["/healthcare.json"]).toBe(1);
  });

  test("showing another layer publishes a parked layer but keeps an own error", async () => {
    let indexCalls = 0;
    __swapAmenityIndexStoreForTests(
      createAmenityIndexStore(() => {
        indexCalls += 1;
        if (indexCalls === 1) return Promise.reject(new Error("index chunk failed"));
        return Promise.resolve(detail);
      }),
    );
    const counts: Record<string, number> = {};
    mockFetch(
      {
        "/amenities.json": () => new Response(amenitiesText, { status: 200 }),
        "/hawker-closures.json": () => new Response("nope", { status: 500 }),
      },
      counts,
    );

    await expect(loadAmenityPlaces("mall")).rejects.toThrow("index chunk failed");
    expect(getAmenitySnapshot().statuses.mall).toBe("error");
    expect(getAmenitySnapshot().errorCauses.mall).toBe("index");
    expect(getAmenityPlaces("mall")).toBeNull();
    expect(counts["/amenities.json"]).toBe(1);

    // Showing hawker loads the same index again through the default loader
    // while its own closures bundle fails.
    await expect(loadAmenityPlaces("hawker")).rejects.toThrow("HTTP 500");

    expect(getAmenityIndexSnapshot().status).toBe("ready");
    expect(getAmenitySnapshot().statuses.mall).toBe("ready");
    expect(getAmenityPlaces("mall")).toHaveLength(230);
    expect(counts["/amenities.json"]).toBe(1);
    // A layer that failed on its own bundle keeps its error while the index
    // recovers (and it is not published at unshifted coordinates).
    expect(getAmenitySnapshot().statuses.hawker).toBe("error");
    expect(getAmenitySnapshot().errorCauses.hawker).toBe("own");
    expect(getAmenityPlaces("hawker")).toBeNull();
  });

  test("stale index rejection after Retry still publishes the fetched records", async () => {
    let indexCalls = 0;
    const oldIndex = deferred<typeof detail>();
    __swapAmenityIndexStoreForTests(
      createAmenityIndexStore(() => {
        indexCalls += 1;
        if (indexCalls === 1) return oldIndex.promise;
        return Promise.resolve(detail);
      }),
    );
    const closuresResponse = deferred<Response>();
    const counts: Record<string, number> = {};
    mockFetch(
      {
        "/amenities.json": () => new Response(amenitiesText, { status: 200 }),
        "/hawker-closures.json": () => closuresResponse.promise,
      },
      counts,
    );

    // Start the layer; its records wait on the delayed closures bundle. (The
    // previous test leaves hawker in its own error; retry resets it and loads.)
    const load = retryAmenityPlaces("hawker");
    load.catch(() => undefined);
    expect(getAmenitySnapshot().statuses.hawker).toBe("loading");
    expect(indexCalls).toBe(1);
    expect(counts["/hawker-closures.json"]).toBe(1);

    // The first index attempt fails while the records are still in flight.
    oldIndex.reject(new Error("stale index chunk"));
    await settleUntil(() => getAmenityIndexSnapshot().status === "error");
    expect(indexCalls).toBe(1);

    // Pressing Retry succeeds through the store and nothing is parked yet.
    await retryAmenityIndexFailures();
    expect(indexCalls).toBe(2);
    expect(getAmenityIndexSnapshot().status).toBe("ready");
    expect(getAmenitySnapshot().statuses.hawker).toBe("loading");
    expect(getAmenityPlaces("hawker")).toBeNull();

    // The records only arrive now, so the layer still awaits its stale index
    // promise; the layer must still be published because the index is ready.
    closuresResponse.resolve(new Response(hawkerClosuresText, { status: 200 }));
    await expect(load).rejects.toThrow("stale index chunk");

    expect(getAmenitySnapshot().statuses.hawker).toBe("ready");
    expect(getAmenitySnapshot().errorCauses.hawker).toBeUndefined();
    expect(getAmenityPlaces("hawker")).toHaveLength(129);
    expect(counts["/hawker-closures.json"]).toBe(1);
  });
});
