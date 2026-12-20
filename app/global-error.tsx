"use client";

import { useEffect } from "react";
import { THEME_STORAGE_KEY, parseTheme } from "@/lib/theme";
import { readStoredJson } from "@/lib/local-history";
import "./globals.css";

export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error("Global error", error.digest ?? "", error);
    const stored = parseTheme(readStoredJson(THEME_STORAGE_KEY));
    if (stored) document.documentElement.dataset.theme = stored;
  }, [error]);
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="bg-paper text-ink">
        <div className="grid min-h-dvh place-items-center px-4">
          <div className="w-full max-w-md border border-line bg-surface p-6 sm:p-8">
            <div className="mb-5 flex items-center gap-2 text-danger">
              <span className="status-dot" aria-hidden="true" />
              <span className="data-label text-danger">Critical error</span>
            </div>
            <h1 className="mb-2 text-xl font-semibold">ARGUS unavailable</h1>
            <p className="mb-6 text-sm leading-relaxed text-muted">
              The signal monitor encountered an unrecoverable error.
            </p>
            <button
              type="button"
              onClick={() => retry()}
              className="action-button action-button-primary"
            >
              Try again
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
