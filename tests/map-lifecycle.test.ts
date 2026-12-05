import { describe, expect, test } from "bun:test";
import { createMapLifecycleController } from "@/lib/map-lifecycle";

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
