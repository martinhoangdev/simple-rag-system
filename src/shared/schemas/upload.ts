import { z } from "zod";
import type { DocumentFormat } from "./document.ts";

// Upload limits from ADR 0005. Constants, not env, so the server and the React client share them.

export const MAX_UPLOAD_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 10;

// Extension decides the format; the MIME type must agree with it. Markdown is often sent as
// text/plain because browsers and OSes lack a markdown type, so that is accepted for .md.
export const UPLOAD_FORMATS: Readonly<
  Record<DocumentFormat, { extensions: readonly string[]; mimeTypes: readonly string[] }>
> = {
  pdf: { extensions: [".pdf"], mimeTypes: ["application/pdf"] },
  md: { extensions: [".md"], mimeTypes: ["text/markdown", "text/x-markdown", "text/plain"] },
  txt: { extensions: [".txt"], mimeTypes: ["text/plain"] },
};

export const uploadRejectionCodeSchema = z.enum([
  "unsupported_format",
  "mime_mismatch",
  "file_too_large",
  "empty_file",
]);
export type UploadRejectionCode = z.infer<typeof uploadRejectionCodeSchema>;

export type UploadFileMeta = { filename: string; mimeType: string; sizeBytes: number };

export type UploadFileCheck =
  | { ok: true; format: DocumentFormat }
  | { ok: false; code: UploadRejectionCode };

export function validateUploadFile(file: UploadFileMeta): UploadFileCheck {
  const format = formatOf(file.filename);
  if (!format) return { ok: false, code: "unsupported_format" };
  if (!UPLOAD_FORMATS[format].mimeTypes.includes(essenceOf(file.mimeType))) {
    return { ok: false, code: "mime_mismatch" };
  }
  if (file.sizeBytes > MAX_UPLOAD_FILE_BYTES) return { ok: false, code: "file_too_large" };
  if (file.sizeBytes === 0) return { ok: false, code: "empty_file" };
  return { ok: true, format };
}

// A predicate, not a throw: this module runs in the browser too, where AppError does not belong.
export function isUploadFileCountAllowed(count: number): boolean {
  return count >= 1 && count <= MAX_UPLOAD_FILES;
}

function formatOf(filename: string): DocumentFormat | undefined {
  const lower = filename.toLowerCase();
  const formats = Object.keys(UPLOAD_FORMATS) as DocumentFormat[];
  return formats.find((format) =>
    UPLOAD_FORMATS[format].extensions.some((extension) => lower.endsWith(extension)),
  );
}

// "Text/Plain; charset=utf-8" -> "text/plain"
function essenceOf(mimeType: string): string {
  return (mimeType.split(";")[0] ?? "").trim().toLowerCase();
}

export const uploadResultSchema = z.discriminatedUnion("outcome", [
  z.object({
    filename: z.string(),
    outcome: z.enum(["accepted", "duplicate", "replaced_failed"]),
    documentId: z.string(),
  }),
  z.object({
    filename: z.string(),
    outcome: z.literal("rejected"),
    error: z.object({ code: uploadRejectionCodeSchema }),
  }),
]);
export type UploadResult = z.infer<typeof uploadResultSchema>;

export const uploadResponseSchema = z.object({ results: z.array(uploadResultSchema) });
export type UploadResponse = z.infer<typeof uploadResponseSchema>;
