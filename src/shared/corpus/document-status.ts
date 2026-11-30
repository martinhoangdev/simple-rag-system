import type { Document, FailureReason } from "../schemas/document.ts";
import type { NewDocument } from "./corpus.ts";

// Status transitions both adapters apply. Each builds the whole next record, so fields of an
// earlier status (chunkCount, failureReason, ...) never survive into the next one.

type DocumentBase = Omit<Extract<Document, { status: "queued" | "processing" }>, "status">;

function baseOf(document: Document): DocumentBase {
  const { id, filename, format, mimeType, sizeBytes, embeddingModel, uploadedAt, updatedAt } =
    document;
  return { id, filename, format, mimeType, sizeBytes, embeddingModel, uploadedAt, updatedAt };
}

export function queuedDocument(doc: NewDocument, now: Date): Document {
  const timestamp = now.toISOString();
  const { id, filename, format, mimeType, sizeBytes, embeddingModel } = doc;
  return {
    id,
    filename,
    format,
    mimeType,
    sizeBytes,
    embeddingModel,
    status: "queued",
    uploadedAt: timestamp,
    updatedAt: timestamp,
  };
}

export function processingDocument(document: Document, now: Date): Document {
  return { ...baseOf(document), status: "processing", updatedAt: now.toISOString() };
}

export function readyDocument(
  document: Document,
  chunkCount: number,
  pageCount: number | undefined,
  now: Date,
): Document {
  const timestamp = now.toISOString();
  return {
    ...baseOf(document),
    status: "ready",
    chunkCount,
    ...(pageCount === undefined ? {} : { pageCount }),
    indexedAt: timestamp,
    updatedAt: timestamp,
  };
}

export function failedDocument(document: Document, reason: FailureReason, now: Date): Document {
  return {
    ...baseOf(document),
    status: "failed",
    failureReason: reason,
    updatedAt: now.toISOString(),
  };
}
