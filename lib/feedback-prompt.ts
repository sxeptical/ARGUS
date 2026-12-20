/**
 * Feedback constants and prompt rules shared with the client. Kept free of
 * zod so the feedback widget does not pull the validation library into the
 * first-load bundle; the submission schema lives in lib/feedback-schema.ts.
 */
export const FEEDBACK_COUNTRY = "SG";
export const FEEDBACK_MESSAGE_MAX_LENGTH = 2000;
/** Upper bound on the POST body; a full-length message fits well inside it. */
export const FEEDBACK_BODY_MAX_BYTES = 16 * 1024;

export const FEEDBACK_PROMPT_KEY = "argus.feedback.prompt.v1";

/** Away for longer than this counts as coming back to the site. */
export const FEEDBACK_AWAY_MS = 30 * 60 * 1000;

/** After sending feedback the form stays tucked away for this long. */
export const FEEDBACK_SUBMITTED_QUIET_MS = 30 * 24 * 60 * 60 * 1000;

export type FeedbackPromptState = {
  /** Last time the dashboard was on screen (epoch ms). */
  readonly lastSeenAt: number | null;
  /** Last time this browser sent feedback (epoch ms). */
  readonly submittedAt: number | null;
};

export const EMPTY_FEEDBACK_PROMPT_STATE: FeedbackPromptState = {
  lastSeenAt: null,
  submittedAt: null,
};

const timestamp = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

export function parseFeedbackPromptState(stored: unknown): FeedbackPromptState {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    return EMPTY_FEEDBACK_PROMPT_STATE;
  }
  const record = stored as Record<string, unknown>;
  return {
    lastSeenAt: timestamp(record.lastSeenAt),
    submittedAt: timestamp(record.submittedAt),
  };
}

/**
 * The form opens by itself on a first visit and whenever the visitor comes
 * back after being away, but not again soon after they have sent feedback.
 */
export function shouldPromptFeedback(
  state: FeedbackPromptState,
  now: number,
): boolean {
  if (
    state.submittedAt !== null &&
    now - state.submittedAt < FEEDBACK_SUBMITTED_QUIET_MS
  ) {
    return false;
  }
  return state.lastSeenAt === null || now - state.lastSeenAt > FEEDBACK_AWAY_MS;
}
