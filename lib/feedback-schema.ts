import { z } from "zod";
import { FEEDBACK_MESSAGE_MAX_LENGTH } from "@/lib/feedback-prompt";

export const FeedbackSubmissionSchema = z.object({
  rating: z.number().int().min(1).max(5),
  message: z
    .string()
    .trim()
    .max(FEEDBACK_MESSAGE_MAX_LENGTH)
    .optional()
    // An empty comment is stored as "no comment", not as an empty string.
    .transform((value) => value || null),
});

export type FeedbackSubmission = z.infer<typeof FeedbackSubmissionSchema>;
