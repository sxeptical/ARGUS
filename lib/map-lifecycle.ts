/**
 * Lifecycle bridge for the MapLibre effect in Map.tsx.
 *
 * The effect registers an `error` listener (and a load timeout) long before
 * it reaches the end of setup, where the real cleanup — which needs the
 * observer, media query and load listener created along the way — can be
 * registered. A synchronous style error in that window used to call a
 * placeholder cleanup, leaving the map, its worker and its listeners alive
 * until unmount. This controller remembers a disposal requested before
 * registration and runs it as soon as the real cleanup is registered, and
 * guarantees the cleanup runs exactly once whether disposal comes from
 * `failMap` or from the effect's unmount return.
 */
export type MapCleanup = (captureCamera: boolean) => void;

export function createMapLifecycleController() {
  let registered: MapCleanup | null = null;
  let pendingCaptureCamera: boolean | null = null;
  let disposed = false;
  let ran = false;

  const runOnce = (cleanup: MapCleanup, captureCamera: boolean) => {
    if (ran) return;
    ran = true;
    cleanup(captureCamera);
  };

  return {
    /**
     * Register the real cleanup. The first registration wins; if disposal
     * was already requested, it runs immediately with the requested flag.
     */
    registerCleanup(cleanup: MapCleanup) {
      if (registered) return;
      registered = cleanup;
      if (pendingCaptureCamera !== null) {
        const captureCamera = pendingCaptureCamera;
        pendingCaptureCamera = null;
        runOnce(registered, captureCamera);
      }
    },
    /**
     * Request disposal. Before registration the request is remembered
     * (the first one wins); afterwards the cleanup runs immediately.
     */
    dispose(captureCamera = false) {
      if (disposed) return;
      disposed = true;
      if (registered) {
        runOnce(registered, captureCamera);
      } else {
        pendingCaptureCamera = captureCamera;
      }
    },
    isDisposed: () => disposed,
  };
}

/**
 * Per-map "already honoured" tracking for search targets.
 *
 * Tracking used to be one shared set across every map instance. That stopped
 * a theme remount (`key={theme}` in page.tsx) from re-flying the camera to a
 * target the previous map had already honoured, but it also meant a target
 * consumed by the throwaway first map in a dev StrictMode
 * mount-unmount-remount cycle was never applied by the surviving map.
 *
 * Applied targets are now keyed by map instance, with one deliberate
 * carry-over: disposing a map that had loaded hands its applied set to the
 * next map that begins with inheritance — a fresh component instance, i.e.
 * a theme remount — so the camera does not jump back. A remount within the
 * same component instance (StrictMode's surviving map, begun without
 * inheritance) and any map disposed before load start fresh, so their
 * targets are applied by the map that actually stays on screen.
 */
export function createAppliedSearchTargetTracker<T extends object>() {
  const appliedByMap = new WeakMap<object, Set<T>>();
  let carried: Set<T> | null = null;

  return {
    /**
     * Start tracking a newly created map. With inheritance, targets applied
     * to the previously disposed loaded map stay applied; without it, any
     * carried targets are discarded.
     */
    begin(map: object, inheritCarried: boolean) {
      const applied = inheritCarried && carried ? carried : new Set<T>();
      carried = null;
      appliedByMap.set(map, applied);
    },
    /**
     * Claim a target for this map: true the first time this map honours it,
     * false on repeats (and for a null target).
     */
    claim(map: object, target: T | null): boolean {
      if (!target) return false;
      let applied = appliedByMap.get(map);
      if (!applied) {
        applied = new Set<T>();
        appliedByMap.set(map, applied);
      }
      if (applied.has(target)) return false;
      applied.add(target);
      return true;
    },
    /**
     * Forget a disposed map. Only a map that had loaded carries its applied
     * targets to the next inheriting map; a map disposed before load (a
     * throwaway or failed map) discards them.
     */
    dispose(map: object, loaded: boolean) {
      const applied = appliedByMap.get(map);
      appliedByMap.delete(map);
      carried = loaded && applied ? applied : null;
    },
  };
}
