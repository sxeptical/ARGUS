import { describe, expect, test } from "bun:test";
import {
  createAppliedSearchTargetTracker,
  createMapLifecycleController,
} from "@/lib/map-lifecycle";

describe("map lifecycle controller", () => {
  test("runs cleanup requested before registration once registered, keeping the requested capture flag", () => {
    const lifecycle = createMapLifecycleController();
    const calls: boolean[] = [];

    // failMap fires synchronously during setup, before the effect body has
    // reached the point where it registers the real cleanup.
    lifecycle.dispose(false);
    expect(lifecycle.isDisposed()).toBe(true);
    expect(calls).toEqual([]);

    lifecycle.registerCleanup((captureCamera) => {
      calls.push(captureCamera);
    });
    expect(calls).toEqual([false]);

    // The effect's unmount cleanup runs afterwards and must not re-run it.
    lifecycle.dispose(true);
    expect(calls).toEqual([false]);
  });

  test("runs cleanup exactly once when disposal happens after registration", () => {
    const lifecycle = createMapLifecycleController();
    const calls: boolean[] = [];
    lifecycle.registerCleanup((captureCamera) => {
      calls.push(captureCamera);
    });

    expect(lifecycle.isDisposed()).toBe(false);
    lifecycle.dispose(true);
    lifecycle.dispose(true);
    lifecycle.dispose(false);
    expect(calls).toEqual([true]);
    expect(lifecycle.isDisposed()).toBe(true);
  });

  test("the first disposal requested before registration wins", () => {
    const lifecycle = createMapLifecycleController();
    const calls: boolean[] = [];
    lifecycle.dispose(false);
    lifecycle.dispose(true);

    lifecycle.registerCleanup((captureCamera) => {
      calls.push(captureCamera);
    });
    expect(calls).toEqual([false]);
  });

  test("a synchronous style error before registration still releases the fake map and its listeners", () => {
    // Minimal fake of the Map.tsx effect ordering: an error listener is
    // registered early, the real cleanup only at the end of setup.
    const listeners = new Set<string>(["error", "click", "moveend"]);
    let removeCalls = 0;
    const fakeMap = {
      on: (name: string) => listeners.add(name),
      off: (name: string) => listeners.delete(name),
      remove: () => {
        removeCalls += 1;
      },
    };

    const lifecycle = createMapLifecycleController();
    const failMap = () => lifecycle.dispose(false);
    fakeMap.on("error");
    // Synchronous error emit during the rest of setup.
    failMap();

    lifecycle.registerCleanup(() => {
      for (const name of ["error", "click", "moveend"]) fakeMap.off(name);
      fakeMap.remove();
    });
    // Effect unmount cleanup.
    lifecycle.dispose(true);

    expect(removeCalls).toBe(1);
    expect(listeners.size).toBe(0);
  });
});

type SearchTarget = { lat: number; lng: number; zoom: number };
const searchTarget = (): SearchTarget => ({ lat: 1.35, lng: 103.82, zoom: 15 });

describe("applied search target tracker", () => {
  test("claims a target once per map instance and never claims null", () => {
    const tracker = createAppliedSearchTargetTracker<SearchTarget>();
    const map = {};
    const target = searchTarget();
    tracker.begin(map, true);

    expect(tracker.claim(map, null)).toBe(false);
    expect(tracker.claim(map, target)).toBe(true);
    expect(tracker.claim(map, target)).toBe(false);
    // A new target object is a new search, even with the same coordinates.
    expect(tracker.claim(map, searchTarget())).toBe(true);
  });

  test("a throwaway map disposed before load does not consume the target for the surviving map", () => {
    const tracker = createAppliedSearchTargetTracker<SearchTarget>();
    const throwaway = {};
    const surviving = {};
    const target = searchTarget();

    tracker.begin(throwaway, true);
    expect(tracker.claim(throwaway, target)).toBe(true);
    tracker.dispose(throwaway, false);

    tracker.begin(surviving, false);
    expect(tracker.claim(surviving, target)).toBe(true);
    expect(tracker.claim(surviving, target)).toBe(false);
  });

  test("a same-instance remount re-applies a target consumed by its throwaway predecessor", () => {
    const tracker = createAppliedSearchTargetTracker<SearchTarget>();
    const throwaway = {};
    const surviving = {};
    const target = searchTarget();

    tracker.begin(throwaway, true);
    expect(tracker.claim(throwaway, target)).toBe(true);
    tracker.dispose(throwaway, true);

    // Same component instance (dev StrictMode): begin without inheritance.
    tracker.begin(surviving, false);
    expect(tracker.claim(surviving, target)).toBe(true);
  });

  test("a theme remount inherits applied targets and does not re-fly the camera", () => {
    const tracker = createAppliedSearchTargetTracker<SearchTarget>();
    const dark = {};
    const light = {};
    const target = searchTarget();

    tracker.begin(dark, true);
    expect(tracker.claim(dark, target)).toBe(true);
    tracker.dispose(dark, true);

    // Fresh component instance (key={theme}): begin with inheritance.
    tracker.begin(light, true);
    expect(tracker.claim(light, target)).toBe(false);
  });

  test("only targets applied to the disposed loaded map are inherited by the next map", () => {
    const tracker = createAppliedSearchTargetTracker<SearchTarget>();
    const first = {};
    const second = {};
    const applied = searchTarget();
    const notYetApplied = searchTarget();

    tracker.begin(first, true);
    expect(tracker.claim(first, applied)).toBe(true);
    tracker.dispose(first, true);

    tracker.begin(second, true);
    expect(tracker.claim(second, applied)).toBe(false);
    expect(tracker.claim(second, notYetApplied)).toBe(true);
  });

  test("a theme remount whose throwaway map dies before load keeps the carried target for the surviving map", () => {
    const tracker = createAppliedSearchTargetTracker<SearchTarget>();
    const dark = {};
    const lightThrowaway = {};
    const lightSurvivor = {};
    const target = searchTarget();

    tracker.begin(dark, true);
    expect(tracker.claim(dark, target)).toBe(true);
    tracker.dispose(dark, true);

    // Fresh component instance (key={theme}): the first light map inherits
    // the dark map's applied targets, but dev StrictMode throws it away
    // before it loads, so it applies nothing new.
    tracker.begin(lightThrowaway, true);
    tracker.dispose(lightThrowaway, false);

    // Same component instance, second map: begun without inheritance, yet
    // it must still see the target the dark map already honoured.
    tracker.begin(lightSurvivor, false);
    expect(tracker.claim(lightSurvivor, target)).toBe(false);
    expect(tracker.claim(lightSurvivor, searchTarget())).toBe(true);
  });

  test("rapid double theme toggles before load keep the carried target for the final map", () => {
    const tracker = createAppliedSearchTargetTracker<SearchTarget>();
    const dark = {};
    const lightThrowaway = {};
    const darkAgainThrowaway = {};
    const finalMap = {};
    const target = searchTarget();

    tracker.begin(dark, true);
    expect(tracker.claim(dark, target)).toBe(true);
    tracker.dispose(dark, true);

    // Toggle to light and back before either new map loads; both first maps
    // are throwaways that apply nothing.
    tracker.begin(lightThrowaway, true);
    tracker.dispose(lightThrowaway, false);
    tracker.begin(darkAgainThrowaway, true);
    tracker.dispose(darkAgainThrowaway, false);

    tracker.begin(finalMap, false);
    expect(tracker.claim(finalMap, target)).toBe(false);
  });

  test("disposing before load discards applied targets instead of carrying them", () => {
    const tracker = createAppliedSearchTargetTracker<SearchTarget>();
    const failed = {};
    const next = {};
    const target = searchTarget();

    tracker.begin(failed, true);
    expect(tracker.claim(failed, target)).toBe(true);
    tracker.dispose(failed, false);

    tracker.begin(next, true);
    expect(tracker.claim(next, target)).toBe(true);
  });
});
