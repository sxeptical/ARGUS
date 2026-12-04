"use client";

import { useEffect, useState } from "react";
import { LazyFeature } from "@/app/components/lazy-feature";
import { loadFeedbackDialog } from "@/app/lazy-features";
import {
  FEEDBACK_PROMPT_KEY,
  parseFeedbackPromptState,
  shouldPromptFeedback,
  type FeedbackPromptState,
} from "@/lib/feedback-prompt";
import { readStoredJson, writeStoredJson } from "@/lib/local-history";
import type { FeedbackView } from "@/app/components/FeedbackDialog";


async function fetchEligibility(): Promise<boolean> {
  try {
    const response = await fetch("/api/feedback", { cache: "no-store" });
    if (!response.ok) return false;
    const payload = (await response.json()) as { eligible?: unknown };
    return payload.eligible === true;
  } catch {
    return false;
  }
}

const readPromptState = (): FeedbackPromptState =>
  parseFeedbackPromptState(readStoredJson(FEEDBACK_PROMPT_KEY));

const updatePromptState = (patch: Partial<FeedbackPromptState>) =>
  writeStoredJson(FEEDBACK_PROMPT_KEY, { ...readPromptState(), ...patch });

/** Never pop up over another dialog (e.g. focus mode). */
const anotherDialogIsOpen = () =>
  document.querySelector('[aria-modal="true"]') !== null;

/**
 * Feedback form for visitors in Singapore (the server decides who is
 * eligible). It opens by itself on a first visit and when the visitor comes
 * back after a while. A first-time visitor has nothing to rate yet, so they
 * only get a short invitation to try the app; returning visitors get the form.
 */
export default function FeedbackWidget() {
  const [eligible, setEligible] = useState(false);
  const [view, setView] = useState<FeedbackView | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchEligibility().then((isEligible) => {
      if (cancelled || !isEligible) return;
      setEligible(true);
      const state = readPromptState();
      if (shouldPromptFeedback(state, Date.now()) && !anotherDialogIsOpen()) {
        setView(state.lastSeenAt === null ? "intro" : "form");
      }
      updatePromptState({ lastSeenAt: Date.now() });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!eligible) return;

    const markSeen = () => updatePromptState({ lastSeenAt: Date.now() });
    const handleVisibilityChange = () => {
      // Coming back to a tab left in the background counts as a return visit.
      if (
        !document.hidden &&
        shouldPromptFeedback(readPromptState(), Date.now()) &&
        !anotherDialogIsOpen()
      ) {
        setView("form");
      }
      markSeen();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", markSeen);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", markSeen);
    };
  }, [eligible]);

  if (!eligible) return null;

  if (view) {
    return (
      <LazyFeature
        load={loadFeedbackDialog}
        render={(FeedbackDialog) => (
          <FeedbackDialog
            view={view}
            onShowForm={() => setView("form")}
            onClose={() => setView(null)}
            onSubmitted={() => updatePromptState({ submittedAt: Date.now() })}
          />
        )}
        fallback={(retry) => (
          <div
            role="status"
            className="fixed bottom-3 left-1/2 z-50 -translate-x-1/2 border border-warning/50 bg-overlay px-3 py-2 text-xs text-warning"
          >
            Feedback could not load.{" "}
            <button type="button" onClick={retry} className="underline underline-offset-2">
              Retry
            </button>
          </div>
        )}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => setView("form")}
      // On phones this sits cleanly in the footer instead of taking a sticky row
      // above the header; wider screens float it over the gap in the header.
      className="inline-flex min-h-8 items-center gap-2 rounded-sm border border-line bg-surface px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-muted transition-colors duration-150 hover:border-line-strong hover:bg-surface-hover hover:text-ink sm:fixed sm:left-1/2 sm:top-[env(safe-area-inset-top)] sm:z-40 sm:min-h-0 sm:-translate-x-1/2 sm:rounded-none sm:rounded-b sm:border-t-0 sm:border-line-strong sm:bg-surface-raised sm:shadow-lg sm:shadow-elevation/80"
    >
      <span className="status-dot text-success" aria-hidden />
      Feedback
    </button>
  );
}
