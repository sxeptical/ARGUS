"use client";

import { useEffect, useState, type ComponentType, type ReactNode } from "react";

type LoadedComponent<T extends ComponentType<never>> = { default: T };

/**
 * Render a component from a dynamically imported chunk.
 *
 * `load` must be a stable module-level function so the effect does not retry
 * on every render. A failed import leaves the component unmounted and shows
 * the fallback; `retry()` starts a fresh request, so opening the same feature
 * again after a blocked chunk works.
 */
export function LazyFeature<T extends ComponentType<never>>({
  load,
  render,
  fallback,
}: {
  load: () => Promise<LoadedComponent<T>>;
  render: (Component: T) => ReactNode;
  fallback?: (retry: () => void) => ReactNode;
}) {
  const [Component, setComponent] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void load()
      .then((module) => {
        if (!cancelled) setComponent(() => module.default);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, load]);

  if (Component) return <>{render(Component)}</>;
  if (failed) {
    return (
      <>
        {fallback?.(() => {
          setFailed(false);
          setAttempt((value) => value + 1);
        }) ?? null}
      </>
    );
  }
  return null;
}

/** Start downloading a feature chunk without rendering it (used after map load). */
export function preloadFeature(load: () => Promise<unknown>): void {
  void load().catch(() => undefined);
}
