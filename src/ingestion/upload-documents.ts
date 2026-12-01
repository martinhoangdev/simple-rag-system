import { createHash } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { CorpusStore } from "../shared/corpus/corpus.ts";
import { ValidationError } from "../shared/errors.ts";
import {
  isUploadFileCountAllowed,
  MAX_UPLOAD_FILES,
  type UploadResponse,
  type UploadResult,
  validateUploadFile,
} from "../shared/schemas/upload.ts";
import type { IngestionJobData, IngestionQueue } from "./ingestion-queue.ts";
import { deleteTempFile, writeTempFile } from "./temp-files.ts";

export type UploadFile = { filename: string; mimeType: string; bytes: Uint8Array };

export type UploadDeps = {
  corpus: CorpusStore;
  queue: IngestionQueue;
  embeddingModel: string;
  tempDir: string;
};

// Registers each acceptable file as a Document and enqueues its Ingestion job. Files are handled
// one by one so a batch with the same bytes twice yields accepted, then duplicate.
export async function uploadDocuments(
  files: readonly UploadFile[],
  deps: UploadDeps,
): Promise<UploadResponse> {
  if (!isUploadFileCountAllowed(files.length)) {
    throw new ValidationError(`Upload takes 1 to ${MAX_UPLOAD_FILES} files`);
  }
  const results: UploadResult[] = [];
  for (const file of files) results.push(await uploadOne(file, deps));
  return { results };
}

async function uploadOne(file: UploadFile, deps: UploadDeps): Promise<UploadResult> {
  const check = validateUploadFile({
    filename: file.filename,
    mimeType: file.mimeType,
    sizeBytes: file.bytes.byteLength,
  });
  if (!check.ok)
    return { filename: file.filename, outcome: "rejected", error: { code: check.code } };

  const documentId = createHash("sha256").update(file.bytes).digest("hex");
  const tempPath = await writeTempFile(deps.tempDir, file.bytes);
  try {
    const { outcome, document } = await deps.corpus.registerDocument({
      id: documentId,
      filename: file.filename,
      format: check.format,
      mimeType: file.mimeType,
      sizeBytes: file.bytes.byteLength,
      embeddingModel: deps.embeddingModel,
    });

    const job = {
      documentId,
      tempPath,
      filename: file.filename,
      mimeType: file.mimeType,
      format: check.format,
    };
    // A duplicate still enqueues while queued: that heals a Document whose job was never added.
    const needsJob = outcome !== "duplicate" || document.status === "queued";
    const added =
      needsJob && (await enqueue(deps.queue, job, outcome === "replaced_failed")) === "added";
    if (!added) await deleteTempFile(tempPath);

    return { filename: file.filename, outcome, documentId };
  } catch (error) {
    await deleteTempFile(tempPath);
    throw error;
  }
}

const REPLACE_ATTEMPTS = 50;
const REPLACE_DELAY_MS = 100;

// Replacing a failed Document must also replace its job: the queue keeps a failed job's ID for
// days and ignores a new job under it. The Document turns failed a moment before its job leaves
// the active state, so a quick re-upload waits for that job to settle (at most about 5 s).
async function enqueue(
  queue: IngestionQueue,
  job: IngestionJobData,
  replacing: boolean,
): Promise<"added" | "exists"> {
  for (let attempt = 1; ; attempt++) {
    if (replacing) {
      const removed = await queue.remove(job.documentId);
      if (removed) await deleteTempFile(removed.tempPath);
    }
    const result = await queue.enqueue(job);
    if (result === "added" || !replacing || attempt >= REPLACE_ATTEMPTS) return result;
    await setTimeout(REPLACE_DELAY_MS);
  }
}
