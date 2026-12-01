import { z } from "zod";

// Most Document IDs one bulk delete takes. Shared so the web client caps its selection to match.
export const MAX_DELETE_IDS = 100;

export const documentFormatSchema = z.enum(["pdf", "md", "txt"]);
export type DocumentFormat = z.infer<typeof documentFormatSchema>;

// Codes only: parser text never reaches a Document because it can carry personal data.
export const failureReasonSchema = z.enum([
  "no_text_layer",
  "invalid_encoding",
  "parse_error",
  "empty_document",
  "retries_exhausted",
  "interrupted",
]);
export type FailureReason = z.infer<typeof failureReasonSchema>;

const documentBaseSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{64}$/, "sha256 hex"),
  filename: z.string().min(1),
  format: documentFormatSchema,
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  embeddingModel: z.string().min(1),
  uploadedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

// Status decides which fields exist, so a `ready` Document without chunkCount cannot be expressed.
export const documentSchema = z.discriminatedUnion("status", [
  documentBaseSchema.extend({ status: z.enum(["queued", "processing"]) }),
  documentBaseSchema.extend({
    status: z.literal("ready"),
    chunkCount: z.number().int().nonnegative(),
    pageCount: z.number().int().positive().optional(),
    indexedAt: z.iso.datetime(),
  }),
  documentBaseSchema.extend({ status: z.literal("failed"), failureReason: failureReasonSchema }),
]);
export type Document = z.infer<typeof documentSchema>;
export type DocumentStatus = Document["status"];
