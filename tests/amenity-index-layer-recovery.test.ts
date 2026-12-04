import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  getAmenityPlaces,
  getAmenitySnapshot,
  loadAmenityPlaces,
  retryAmenityIndexFailures,
  retryAmenityPlaces,
} from "@/lib/amenity-data";
import * as detail from "@/lib/generated/amenity-index-full";
import type { AmenityType } from "@/types";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const bundleFiles: Partial<Record<AmenityType, string>> = {
  hotel: "/hotels.json",
  heritage: "/heritage.json",
  supermarket: "/supermarkets.json",
  school: "/schools.json",
  library: "/libraries.json",
  "community-club": "/community-clubs.json",
};

const bundles = Object.fromEntries(
  Object.entries(bundleFiles).map(([type, path]) => [type, readFileSync(`public${path}`, "utf8")]),
) as Partial<Record<AmenityType, string>>;

const pathOf = (input: RequestInfo | URL) =>
  typeof input === "string" ? new URL(input, "http://local").pathname : "";

function mockFetch(overrides: Partial<Record<string, Response>> = {}) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = pathOf(input);
    if (overrides[path]) return overrides[path]!;
    const type = (Object.keys(bundleFiles) as AmenityType[]).find(
      (key) => bundleFiles[key] === path,
    );
    if (!type) return new Response("nope", { status: 404 });
    return new Response(bundles[type]!, { status: 200 });
  }) as unknown as typeof fetch;
}

const failingIndex = async () => {
  throw new Error("index chunk failed");
};

describe("amenity layer recovery after the shared index fails", () => {
  test("one failed layer recovers with one index retry without refetching its records", async () => {
    mockFetch();
    let fetches = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetches += 1;
      return original(input);
    }) as typeof fetch;

    await expect(loadAmenityPlaces("hotel", failingIndex)).rejects.toThrow(
      "index chunk failed",
    );
    expect(getAmenitySnapshot().statuses.hotel).toBe("error");
    expect(getAmenitySnapshot().errorCauses.hotel).toBe("index");
    expect(getAmenityPlaces("hotel")).toBeNull();
    expect(fetches).toBe(1);

    await retryAmenityIndexFailures(async () => detail);

    expect(getAmenitySnapshot().statuses.hotel).toBe("ready");
    expect(getAmenityPlaces("hotel")).toHaveLength(468);
    expect(fetches).toBe(1);
  });

  test("several index-failed layers all recover on one retry", async () => {
    mockFetch();
    await expect(loadAmenityPlaces("heritage", failingIndex)).rejects.toThrow();
    await expect(loadAmenityPlaces("library", failingIndex)).rejects.toThrow();

    expect(getAmenitySnapshot().errorCauses.heritage).toBe("index");
    expect(getAmenitySnapshot().errorCauses.library).toBe("index");

    await retryAmenityIndexFailures(async () => detail);

    expect(getAmenitySnapshot().statuses.heritage).toBe("ready");
    expect(getAmenitySnapshot().statuses.library).toBe("ready");
    expect(getAmenityPlaces("heritage")).toHaveLength(249);
    expect(getAmenityPlaces("library")).toHaveLength(28);
  });

  test("a layer with its own data failure keeps its own error", async () => {
    mockFetch({
      "/supermarkets.json": new Response("nope", { status: 500 }),
    });

    await expect(loadAmenityPlaces("supermarket", failingIndex)).rejects.toThrow();
    await expect(loadAmenityPlaces("school", failingIndex)).rejects.toThrow();

    expect(getAmenitySnapshot().statuses.supermarket).toBe("error");
    expect(getAmenitySnapshot().errorCauses.supermarket).toBe("own");
    expect(getAmenitySnapshot().statuses.school).toBe("error");
    expect(getAmenitySnapshot().errorCauses.school).toBe("index");

    await retryAmenityIndexFailures(async () => detail);

    expect(getAmenitySnapshot().statuses.school).toBe("ready");
    expect(getAmenitySnapshot().errorCauses.school).toBeUndefined();
    expect(getAmenitySnapshot().statuses.supermarket).toBe("error");
    expect(getAmenitySnapshot().errorCauses.supermarket).toBe("own");
    expect(getAmenityPlaces("supermarket")).toBeNull();

    mockFetch();
    const places = await retryAmenityPlaces("supermarket");
    expect(places).toHaveLength(553);
    expect(getAmenitySnapshot().statuses.supermarket).toBe("ready");
  });

  test("pressing retry repeatedly shares one index attempt", async () => {
    mockFetch();
    await expect(loadAmenityPlaces("community-club", failingIndex)).rejects.toThrow();

    let calls = 0;
    let release!: (module: typeof detail) => void;
    const gate = new Promise<typeof detail>((resolve) => {
      release = resolve;
    });
    const retry = () => {
      calls += 1;
      return gate;
    };

    const first = retryAmenityIndexFailures(retry);
    const second = retryAmenityIndexFailures(retry);
    expect(calls).toBe(1);

    release(detail);
    await Promise.all([first, second]);

    expect(calls).toBe(1);
    expect(getAmenitySnapshot().statuses["community-club"]).toBe("ready");
  });
});
