import { z } from "zod";

// Browser-safe: the BFF validates requests with these, the web client parses responses.

export const MAX_QUESTION_CHARS = 2000;
// The Scope picker's cap, which the BFF enforces too (docs/specs/ask-view.md, decision 12).
export const MAX_QUESTION_DOCUMENT_IDS = 10;

export const answerRequestSchema = z.object({
  question: z.string().trim().min(1).max(MAX_QUESTION_CHARS),
  documentIds: z.array(z.string().min(1)).min(1).max(MAX_QUESTION_DOCUMENT_IDS).optional(),
});
export type AnswerRequest = z.infer<typeof answerRequestSchema>;

export const unanswerableReasonSchema = z.enum([
  "empty_corpus",
  "no_relevant_chunks",
  "unsupported_by_sources",
]);
export type UnanswerableReason = z.infer<typeof unanswerableReasonSchema>;

export const sourceSchema = z.object({
  n: z.number().int().positive(),
  chunkId: z.string(),
  documentId: z.string(),
  filename: z.string(),
  pageStart: z.number().int().optional(),
  pageEnd: z.number().int().optional(),
  headingPath: z.array(z.string()).optional(),
  excerpt: z.string(),
});
export type Source = z.infer<typeof sourceSchema>;

export const answerResponseSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("answered"), answer: z.string(), sources: z.array(sourceSchema) }),
  z.object({
    outcome: z.literal("unanswerable"),
    reason: unanswerableReasonSchema,
    // English fallback; the client renders localized text from `reason`.
    message: z.string(),
  }),
]);
export type AnswerResponse = z.infer<typeof answerResponseSchema>;
