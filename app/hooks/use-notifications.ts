"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readStoredJson, writeStoredJson } from "@/lib/local-history";
import {
  buildBrowserNotifications,
  diffSignals,
  mergeActiveSignals,
  selectNotifiable,
  showBrowserNotification,
  type NotificationPrefs,
  type SeenSignals,
  type SignalsLoaded,
} from "@/lib/notifications";
import type { SignalRow } from "@/lib/signals";
import {
  LEGACY_SEEN_SIGNALS_KEY,
  parseSeenSignals,
  SEEN_SIGNALS_KEY,
  SEEN_SIGNALS_VERSION,
} from "@/lib/ui-preferences";

/**
 * Turns polled signals into toasts, the bell's alert list and, while the tab is
 * hidden, browser notifications. `signals` must cover the whole feed so that
 * moving the radius filter can't make existing signals look new; `scopedSignals`
 * is the filtered subset that is allowed to alert. `unknownIds` are signals
 * whose part of a feed failed, kept until their data says they cleared.
 */
export function useNotifications({
  signals,
  scopedSignals,
  loaded,
  unknownIds,
  prefs,
}: {
  signals: readonly SignalRow[];
  scopedSignals: readonly SignalRow[];
  loaded: SignalsLoaded;
  unknownIds: ReadonlySet<string>;
  prefs: NotificationPrefs;
}) {
  const [toasts, setToasts] = useState<readonly SignalRow[]>([]);
  // Outlives its toast, so an alert missed while away is still in the bell.
  const [alerts, setAlerts] = useState<readonly SignalRow[]>([]);
  const [unreadIds, setUnreadIds] = useState<ReadonlySet<string>>(new Set());
  const seenRef = useRef<SeenSignals | null>(null);
  const { rail, road, weather, storm } = loaded;

  useEffect(() => {
    if (!rail && !road && !weather && !storm) return;
    const timer = window.setTimeout(() => {
      const previous =
        seenRef.current ??
        parseSeenSignals(readStoredJson(SEEN_SIGNALS_KEY)) ??
        // Old tabs keep writing the v1 key; read it only for migration. Its
        // road ids are dropped, so the first road poll is a silent baseline.
        parseSeenSignals(readStoredJson(LEGACY_SEEN_SIGNALS_KEY)) ??
        {};
      const { fresh, seen } = diffSignals(
        previous,
        signals,
        { rail, road, weather, storm },
        unknownIds,
      );
      seenRef.current = seen;
      if (JSON.stringify(seen) !== JSON.stringify(previous)) {
        writeStoredJson(SEEN_SIGNALS_KEY, {
          version: SEEN_SIGNALS_VERSION,
          ...seen,
        });
      }

      const notifiable = selectNotifiable(
        fresh,
        prefs,
        new Set(scopedSignals.map((signal) => signal.id)),
      );
      // `signals` is also the source for refreshing retained rows, so a rail
      // reword or higher PSI updates existing toasts instead of waiting for
      // the signal to clear.
      setToasts((current) => mergeActiveSignals(current, notifiable, signals, unknownIds));
      setAlerts((current) => mergeActiveSignals(current, notifiable, signals, unknownIds));
      if (notifiable.length > 0) {
        setUnreadIds((current) => new Set([...current, ...notifiable.map((signal) => signal.id)]));
      }
      // A visible tab already shows the toast.
      if (prefs.browser && document.hidden) {
        buildBrowserNotifications(notifiable).forEach(showBrowserNotification);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [signals, scopedSignals, rail, road, weather, storm, unknownIds, prefs]);

  // Timing out only removes the toast; the alert stays unread in the bell.
  const expireToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);
  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
    setUnreadIds((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }, []);
  // Every toast is also in the bell's list, so reviewing one clears the other.
  const markAlertsRead = useCallback(() => {
    setToasts([]);
    setUnreadIds(new Set());
  }, []);

  return {
    alerts,
    dismissToast,
    expireToast,
    markAlertsRead,
    toasts,
    unreadCount: alerts.filter((alert) => unreadIds.has(alert.id)).length,
  };
}
