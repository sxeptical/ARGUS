"use client";

import { useEffect, useState } from "react";
import { signalTitle } from "@/lib/notifications";
import type { SignalRow } from "@/lib/signals";

const MAX_VISIBLE_TOASTS = 3;
const MAX_VISIBLE_MOBILE_TOASTS = 1;
const ROAD_TOAST_DURATION_MS = 15 * 1000;

function NotificationToast({
  toast,
  onDismiss,
  onExpire,
  onSelectSignal,
}: {
  toast: SignalRow;
  onDismiss: (id: string) => void;
  onExpire: (id: string) => void;
  onSelectSignal?: (signal: SignalRow) => void;
}) {
  // Rail and air quality toasts stay until dismissed or the signal clears.
  const autoDismiss = toast.category === "road";

  useEffect(() => {
    if (!autoDismiss) return;
    const timer = window.setTimeout(() => onExpire(toast.id), ROAD_TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [autoDismiss, onExpire, toast.id]);

  return (
    <div className="pointer-events-auto flex items-start justify-between gap-3 border border-danger/40 bg-surface-raised p-3 text-ink">
      {toast.location && onSelectSignal ? (
        <button
          type="button"
          onClick={() => onSelectSignal(toast)}
          className="group min-w-0 flex-1 text-left"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-danger">
            <span>{signalTitle(toast)}</span>
            <span
              aria-hidden="true"
              className="font-mono text-[9px] font-normal text-muted transition-colors duration-150 group-hover:text-ink"
            >
              Map ↗
            </span>
          </div>
          <div className="mt-1 break-words text-[11px] leading-relaxed text-muted transition-colors duration-150 group-hover:text-ink">
            {toast.text}
          </div>
        </button>
      ) : (
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-danger">
            {signalTitle(toast)}
          </div>
          <div className="mt-1 break-words text-[11px] leading-relaxed text-muted">
            {toast.text}
          </div>
        </div>
      )}
      <button
        type="button"
        className="action-button shrink-0"
        aria-label={`Dismiss ${signalTitle(toast)} notification`}
        onClick={() => onDismiss(toast.id)}
      >
        Dismiss
      </button>
    </div>
  );
}

export default function NotificationToasts({
  toasts,
  onDismiss,
  onDismissAll,
  onExpire,
  onSelectSignal,
}: {
  toasts: readonly SignalRow[];
  onDismiss: (id: string) => void;
  onDismissAll: () => void;
  onExpire: (id: string) => void;
  onSelectSignal?: (signal: SignalRow) => void;
}) {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia("(max-width: 639px)");
    const sync = () => setIsMobile(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const maxVisible = isMobile ? MAX_VISIBLE_MOBILE_TOASTS : MAX_VISIBLE_TOASTS;
  const hiddenCount = toasts.length - maxVisible;

  // Top-right so the stack can't cover UpdateAvailableToast at the bottom. On
  // phones, mount only 1 toast at a time so hidden road toasts don't expire
  // before the user ever sees them.
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-50 space-y-2 sm:left-auto sm:right-4 sm:top-16 sm:w-[360px]"
    >
      {toasts.slice(0, maxVisible).map((toast) => (
        <NotificationToast
          key={toast.id}
          toast={toast}
          onDismiss={onDismiss}
          onExpire={onExpire}
          onSelectSignal={onSelectSignal}
        />
      ))}
      {hiddenCount > 0 ? (
        <div className="pointer-events-auto flex items-center justify-between gap-3 border border-line-strong bg-surface-raised px-3 py-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
            +{hiddenCount} more
          </span>
          <button type="button" className="action-button shrink-0" onClick={onDismissAll}>
            Dismiss All
          </button>
        </div>
      ) : null}
    </div>
  );
}
