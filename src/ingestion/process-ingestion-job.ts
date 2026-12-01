import { readFile } from "node:fs/promises";
import type { Logger } from "pino";
import type { Embedder } from "../shared/ai/embedder.ts";
import type { CorpusStore } from "../shared/corpus/corpus.ts";
import { type ChunkOptions, chunkDocument } from "./chunk-document.ts";
import { IngestionFailure } from "./ingestion-failure.ts";
import type { IngestionJobData } from "./ingestion-queue.ts";
import { parseDocument } from "./parse-document.ts";
import { deleteTempFile } from "./temp-files.ts";

export type ProcessDeps = {
  corpus: CorpusStore;
  embedder: Embedder;
  chunkOptions: ChunkOptions;
  logger?: Logger;
};

export type JobOutcome = "ready" | "failed" | "gone";

// One run of an Ingestion job. Returns how the Document ended, or throws to ask for a retry;
// on the last attempt every error ends the Document as failed instead.
export async function processIngestionJob(
  job: IngestionJobData,
  attempt: { finalAttempt: boolean },
  deps: ProcessDeps,
): Promise<JobOutcome> {
  const started = performance.now();
  let retrying = false;
  try {
    const outcome = await run(job, attempt, deps, () => {
      retrying = true;
    });
    deps.logger?.info(
      { documentId: job.documentId, outcome, durationMs: Math.round(performance.now() - started) },
      "ingestion job ended",
    );
    return outcome;
  } finally {
    // The temp file lives exactly as long as the job; a retry needs it again.
    if (!retrying) await deleteTempFile(job.tempPath);
  }
}

async function run(
  job: IngestionJobData,
  attempt: { finalAttempt: boolean },
  deps: ProcessDeps,
  markRetrying: () => void,
): Promise<JobOutcome> {
  const { corpus } = deps;
  if ((await corpus.markProcessing(job.documentId)) === "gone") return "gone";

  try {
    const parsed = await parseDocument(await readFile(job.tempPath), job.format);
    const drafts = await chunkDocument(parsed, deps.chunkOptions);
    const embeddings = await deps.embedder.embed(drafts.map((draft) => draft.text));
    const chunks = drafts.map((draft, i) => ({ ...draft, embedding: embeddings[i] ?? [] }));
    const stats = parsed.format === "pdf" ? { pageCount: parsed.pages.length } : {};
    deps.logger?.debug({ documentId: job.documentId, chunks: chunks.length }, "indexing chunks");
    return (await corpus.completeDocument(job.documentId, chunks, stats)) === "gone"
      ? "gone"
      : "ready";
  } catch (error) {
    if (error instanceof IngestionFailure) {
      return endFailed(await corpus.failDocument(job.documentId, error.reason));
    }
    // Only the code and error class are logged: messages may quote document text.
    deps.logger?.warn(
      { documentId: job.documentId, error: errorName(error), finalAttempt: attempt.finalAttempt },
      "ingestion attempt failed",
    );
    if (!attempt.finalAttempt) {
      markRetrying();
      throw error;
    }
    return endFailed(await corpus.failDocument(job.documentId, "retries_exhausted"));
  }
}

function endFailed(result: "done" | "gone"): JobOutcome {
  return result === "gone" ? "gone" : "failed";
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
