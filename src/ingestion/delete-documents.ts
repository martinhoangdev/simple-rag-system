import type { CorpusStore } from "../shared/corpus/corpus.ts";
import { assertDeleteIds } from "../shared/corpus/corpus-rules.ts";
import { NotFoundError } from "../shared/errors.ts";
import type { IngestionQueue } from "./ingestion-queue.ts";
import { deleteAllTempFiles, deleteTempFile } from "./temp-files.ts";

export type DeleteDeps = { corpus: CorpusStore; queue: IngestionQueue };

// ADR 0003 order: job, then Chunks, then the record, so a stop halfway leaves a visible Document
// rather than orphaned Chunks. A running job is not removable; it finds its Document gone.
export async function deleteDocuments(
  ids: readonly string[],
  deps: DeleteDeps,
): Promise<{ deleted: string[]; notFound: string[] }> {
  assertDeleteIds(ids);
  for (const id of new Set(ids)) {
    const removed = await deps.queue.remove(id);
    if (removed) await deleteTempFile(removed.tempPath);
  }
  return deps.corpus.deleteDocuments(ids);
}

export async function deleteDocument(id: string, deps: DeleteDeps): Promise<void> {
  const { notFound } = await deleteDocuments([id], deps);
  if (notFound.length > 0) throw new NotFoundError(`Document ${id} not found`);
}

// Flush: the queue first, so no waiting job starts on a Document about to vanish.
export async function flushCorpus(deps: DeleteDeps & { tempDir: string }): Promise<void> {
  await deps.queue.obliterate();
  await deleteAllTempFiles(deps.tempDir);
  await deps.corpus.flush();
}
