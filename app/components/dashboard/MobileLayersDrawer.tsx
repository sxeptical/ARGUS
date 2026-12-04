"use client";

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { LazyFeature } from "@/app/components/lazy-feature";
import { loadMobileLayersDrawerPanel } from "@/app/lazy-features";
import type { SensorRow } from "@/app/hooks/use-dashboard-state";
import type { SensorKey } from "@/lib/layers";

export function MobileLayersDrawer({
  sensorRows,
  sensorVisibility,
  setSensorVisibility,
  visibleSensorCount,
  alwaysShow = false,
}: {
  sensorRows: ReadonlyArray<SensorRow>;
  sensorVisibility: Record<SensorKey, boolean>;
  setSensorVisibility: Dispatch<SetStateAction<Record<SensorKey, boolean>>>;
  visibleSensorCount: number;
  alwaysShow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, close]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Open map layers menu (${visibleSensorCount} active)`}
        aria-expanded={open}
        aria-controls="mobile-layers-drawer"
        className={`absolute left-[3.25rem] top-2 z-10 inline-flex h-10 items-center justify-center gap-1.5 border border-line bg-overlay px-2.5 text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink active:bg-surface-hover sm:left-12 sm:top-11 sm:h-9 ${alwaysShow ? "" : "xl:hidden"}`}
      >
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-3.5 w-3.5 shrink-0"
          aria-hidden="true"
        >
          <path d="M8 2 1.5 5.5 8 9l6.5-3.5L8 2Z" />
          <path d="M1.5 8.5 8 12l6.5-3.5" />
          <path d="M1.5 11.5 8 15l6.5-3.5" />
        </svg>
        <span className="font-mono text-[10px] leading-none text-ink">
          {visibleSensorCount}
        </span>
      </button>

      {open ? (
        <>
          <div
            aria-hidden="true"
            onClick={close}
            className={`fixed inset-0 z-40 bg-overlay transition-opacity duration-200 ease-out ${alwaysShow ? "" : "xl:hidden"}`}
          />
          <LazyFeature
            load={loadMobileLayersDrawerPanel}
            render={(MobileLayersDrawerPanel) => (
              <MobileLayersDrawerPanel
                sensorRows={sensorRows}
                sensorVisibility={sensorVisibility}
                setSensorVisibility={setSensorVisibility}
                visibleSensorCount={visibleSensorCount}
                alwaysShow={alwaysShow}
                open={open}
                panelRef={drawerRef}
                restoreFocusRef={triggerRef}
                onClose={close}
              />
            )}
            fallback={(retry) => (
              <div
                role="status"
                className="fixed left-3 top-3 z-50 border border-warning/50 bg-overlay px-3 py-2 text-xs text-warning"
              >
                Layers could not load.{" "}
                <button type="button" onClick={retry} className="underline underline-offset-2">
                  Retry
                </button>
              </div>
            )}
          />
        </>
      ) : null}
    </>
  );
}
