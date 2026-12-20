/**
 * Visitor feedback: the submission contract shared by the form and the API
 * route, plus the rules for when the form opens by itself. Feedback is only
 * offered to visitors in Singapore (see `lib/visitor-country.ts`).
 */
export {
  FEEDBACK_AWAY_MS,
  FEEDBACK_BODY_MAX_BYTES,
  FEEDBACK_COUNTRY,
  FEEDBACK_MESSAGE_MAX_LENGTH,
  FEEDBACK_PROMPT_KEY,
  FEEDBACK_SUBMITTED_QUIET_MS,
  EMPTY_FEEDBACK_PROMPT_STATE,
  parseFeedbackPromptState,
  shouldPromptFeedback,
  type FeedbackPromptState,
} from "@/lib/feedback-prompt";
export { FeedbackSubmissionSchema, type FeedbackSubmission } from "@/lib/feedback-schema";
