"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useFocusTrap } from "@/app/hooks/use-focus-trap";
import { FEEDBACK_MESSAGE_MAX_LENGTH } from "@/lib/feedback-prompt";

export type FeedbackView = "intro" | "form";

const RATINGS = [1, 2, 3, 4, 5] as const;

export default function FeedbackDialog({
  view,
  onShowForm,
  onClose,
  onSubmitted,
}: {
  view: FeedbackView;
  onShowForm: () => void;
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  // The dashboard re-renders on every live poll; read the latest onClose
  // through a ref so the Esc listener is set up once per open.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useFocusTrap(panelRef, true);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCloseRef.current();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (rating === null || status === "sending") return;
    setStatus("sending");
    setError(null);
    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating, message }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as
          | { error?: unknown }
          | null;
        throw new Error(
          typeof payload?.error === "string" ? payload.error : "Could not send feedback",
        );
      }
      onSubmitted();
      setStatus("sent");
    } catch (cause) {
      setStatus("idle");
      setError(cause instanceof Error ? cause.message : "Could not send feedback");
    }
  };

  if (status === "sent") {
    return (
      <div
        className="fixed inset-0 z-50 flex items-start justify-center bg-scrim p-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] backdrop-blur-[2px] sm:items-center sm:p-4"
        onClick={onClose}
        role="presentation"
      >
        <div
          ref={panelRef}
          tabIndex={-1}
          className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-md flex-col overflow-hidden rounded-xl border border-line-strong bg-surface p-5 text-xs shadow-2xl shadow-elevation outline-none"
          role="dialog"
          aria-modal="true"
          aria-labelledby="feedback-thanks-title"
          onClick={(event) => event.stopPropagation()}
        >
          <p id="feedback-thanks-title" role="status" className="leading-relaxed text-ink">
            Thanks for your feedback, this will help improve the app further!
          </p>
          <button type="button" className="action-button mt-4 w-full" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-scrim p-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-md flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl shadow-elevation outline-none"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-3 border-b border-line px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
              Feedback
            </div>
            <h2 id="feedback-dialog-title" className="font-mono text-base font-medium text-ink">
              {view === "intro" ? "Heya!" : "How is ARGUS working for you?"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded border border-line px-3 py-2 font-mono text-[10px] uppercase tracking-[0.1em] text-muted hover:border-line-strong hover:text-ink sm:px-2 sm:py-1"
            aria-label="Close feedback"
          >
            <span className="sm:hidden">Close</span>
            <span className="hidden sm:inline">Esc</span>
          </button>
        </div>

        {view === "intro" ? (
          <div className="space-y-3 p-4 text-xs">
            <p className="leading-relaxed text-ink">
              I need your help with some feedback. Play around with the app and
              let me know what you think!
            </p>
            <p className="leading-relaxed text-muted">
              When you are ready, open the Feedback button{" "}
              <span className="sm:hidden">at the bottom of the page.</span>
              <span className="hidden sm:inline">at the top of the screen.</span>
            </p>
            <div className="flex gap-2">
              <button type="button" className="action-button flex-1" onClick={onShowForm}>
                Give feedback now
              </button>
              <button
                type="button"
                className="action-button action-button-primary flex-1"
                onClick={onClose}
              >
                Will do
              </button>
            </div>
          </div>
        ) : (
          <form className="space-y-4 overflow-y-auto p-4 text-xs" onSubmit={submit}>
            <fieldset>
              <legend className="data-label mb-2">Rating</legend>
              <div className="grid grid-cols-5 gap-2">
                {RATINGS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={rating === value}
                    aria-label={`${value} out of 5`}
                    onClick={() => setRating(value)}
                    className={`min-h-10 rounded-sm border font-mono text-sm transition-colors duration-150 ${
                      rating === value
                        ? "border-success bg-success-soft text-success"
                        : "border-line bg-paper text-muted hover:border-line-strong hover:text-ink"
                    }`}
                  >
                    {value}
                  </button>
                ))}
              </div>
              <div className="mt-1.5 flex justify-between text-[10px] text-faint">
                <span>Poor</span>
                <span>Great</span>
              </div>
            </fieldset>

            <label className="block">
              <span className="data-label mb-2 block">Comments (optional)</span>
              <textarea
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                maxLength={FEEDBACK_MESSAGE_MAX_LENGTH}
                rows={4}
                placeholder="What is useful, missing or broken?"
                className="field-control resize-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
            </label>

            {error ? (
              <p role="alert" className="leading-relaxed text-danger">
                {error}
              </p>
            ) : null}

            <div className="flex gap-2">
              <button type="button" className="action-button flex-1" onClick={onClose}>
                Not now
              </button>
              <button
                type="submit"
                className="action-button action-button-primary flex-1"
                disabled={rating === null || status === "sending"}
              >
                {status === "sending" ? "Sending…" : "Send feedback"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
