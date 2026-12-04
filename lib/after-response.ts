import { after } from "next/server";

/**
 * Extend the request lifetime for work that should finish after the response
 * (stale-while-revalidate, in-flight route lookups). Next's `after` needs a
 * request scope; direct cache use in tests or scripts has none, so keep the
 * promise running in-process instead of throwing. On serverless platforms
 * `after` is what stops the background work from being frozen post-response.
 */
export const runAfterResponse = (work: Promise<unknown>): void => {
  const settled = work.catch(() => undefined);
  try {
    after(settled);
  } catch {
    // No request scope (tests, build-time tools): the promise still runs.
  }
};
