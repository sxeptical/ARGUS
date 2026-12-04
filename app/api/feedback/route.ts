import { BadRequestError, ForbiddenError } from "@/lib/errors";
import {
  FEEDBACK_BODY_MAX_BYTES,
  FEEDBACK_COUNTRY,
  FeedbackSubmissionSchema,
} from "@/lib/feedback";
import { saveFeedback } from "@/lib/feedback-store";
import { handle } from "@/lib/route-utils";
import { visitorCountry } from "@/lib/visitor-country";

export async function GET(request: Request) {
  return handle(
    request,
    "feedback-eligibility",
    { maxRequests: 120, serviceLabel: "Feedback" },
    () => ({ eligible: visitorCountry(request) === FEEDBACK_COUNTRY }),
  );
}

const tooLong = (): BadRequestError =>
  new BadRequestError({ message: "Feedback is too long" });

/**
 * Read the request body up to `maxBytes`. The declared length is rejected
 * before touching the stream, and the stream is cancelled as soon as it
 * crosses the cap so an oversized body is never fully buffered.
 */
async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLong();

  const body = request.body;
  if (!body) return "";

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        // Don't await cancellation: a stuck transport must not hold the
        // response open. The reader lock is released below either way.
        void reader.cancel().catch(() => undefined);
        throw tooLong();
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    if (error instanceof BadRequestError) throw error;
    throw new BadRequestError({
      message: "Feedback body could not be read",
    });
  } finally {
    reader.releaseLock();
  }
  return text + decoder.decode();
}

async function readSubmission(request: Request) {
  const raw = await readBodyWithLimit(request, FEEDBACK_BODY_MAX_BYTES);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new BadRequestError({ message: "Feedback must be JSON" });
  }
  const parsed = FeedbackSubmissionSchema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestError({
      message: "Feedback needs a rating from 1 to 5 and a comment of at most 2000 characters",
    });
  }
  return parsed.data;
}

export async function POST(request: Request) {
  return handle(
    request,
    "feedback",
    { maxRequests: 60, serviceLabel: "Feedback" },
    async (signal) => {
      // The form is hidden elsewhere, but the endpoint enforces it too.
      const country = visitorCountry(request);
      if (country !== FEEDBACK_COUNTRY) {
        throw new ForbiddenError({
          message: "Feedback is only open to visitors in Singapore",
        });
      }
      const submission = await readSubmission(request);
      await saveFeedback({ ...submission, country }, signal);
      return { ok: true };
    },
  );
}
