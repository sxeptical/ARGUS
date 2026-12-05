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
