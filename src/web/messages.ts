import type { UnanswerableReason } from "../shared/schemas/answer.ts";
import type { FailureReason } from "../shared/schemas/document.ts";
import type { UploadRejectionCode, UploadResult } from "../shared/schemas/upload.ts";

// Typed as a Record over the backend's code union, so a new code fails tsc until it has a
// message (docs/specs/web-ui.md, decision 12).
export const REJECTION_MESSAGES: Record<UploadRejectionCode, string> = {
  unsupported_format: "Unsupported format. Upload PDF, Markdown or plain text.",
  mime_mismatch: "The file type does not match its extension.",
  file_too_large: "File is larger than 20 MB.",
  empty_file: "The file is empty.",
};

export const OUTCOME_MESSAGES: Record<Exclude<UploadResult["outcome"], "rejected">, string> = {
  accepted: "Accepted, indexing.",
  duplicate: "Already uploaded, nothing changed.",
  replaced_failed: "Replaced the failed earlier upload, indexing again.",
};

export const FAILURE_MESSAGES: Record<FailureReason, string> = {
  no_text_layer: "The PDF has no text layer (a scan?).",
  invalid_encoding: "The text is not valid UTF-8.",
  parse_error: "The file could not be read.",
  empty_document: "The file contains no text.",
  retries_exhausted: "Indexing kept failing.",
  interrupted: "Indexing was interrupted.",
};

// Shown instead of the backend's English fallback (docs/specs/ask-view.md, decision 17).
export const UNANSWERABLE_MESSAGES: Record<UnanswerableReason, string> = {
  empty_corpus: "There are no ready documents to search. Upload documents first.",
  no_relevant_chunks: "Nothing in your documents matches this question.",
  unsupported_by_sources: "The passages found do not support an answer to this question.",
};
