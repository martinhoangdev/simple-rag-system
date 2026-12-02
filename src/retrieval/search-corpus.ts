import type { Embedder } from "../shared/ai/embedder.ts";
import type { CorpusSearch, CorpusStore, SearchHit } from "../shared/corpus/corpus.ts";
import { NotFoundError, UnknownDocumentsError } from "../shared/errors.ts";
import { SearchTrace } from "./search-trace.ts";

export type SearchDeps = {
  corpus: CorpusStore & CorpusSearch;
  embedder: Embedder;
  minSimilarity: number;
};

export type SearchInput = { text: string; documentIds?: readonly string[]; k: number };

export type NoneReason = "empty_corpus" | "no_relevant_chunks";

export type SearchResult =
  | { outcome: "found"; hits: SearchHit[] }
  | { outcome: "none"; reason: NoneReason };

// The one home of the relevance gate: answerQuestion and the MCP `search` tool both call this.
export async function searchCorpus(
  input: SearchInput,
  deps: SearchDeps,
  trace: SearchTrace = new SearchTrace(),
): Promise<SearchResult> {
  if (input.documentIds) await assertDocumentsExist(input.documentIds, deps.corpus);
  const [embedding = []] = await trace.time("embed", () => deps.embedder.embed([input.text]));
  const hits = await trace.time("search", () =>
    deps.corpus.search({
      mode: "hybrid",
      text: input.text,
      embedding,
      k: input.k,
      ...(input.documentIds ? { filter: { documentIds: input.documentIds } } : {}),
    }),
  );
  trace.hits = hits.length;
  // kNN always returns the nearest Chunks when any exist, so no hits means no Chunks to search.
  if (hits.length === 0) return { outcome: "none", reason: "empty_corpus" };
  // Gate on cosine, not on the rank-based RRF score, which is high even for noise (ADR 0008).
  const best = Math.max(...hits.map((hit) => hit.similarity ?? Number.NEGATIVE_INFINITY));
  trace.bestSimilarity = best;
  if (best < deps.minSimilarity) return { outcome: "none", reason: "no_relevant_chunks" };
  return { outcome: "found", hits };
}

// Documents that are not ready pass: they have no Chunks, so they add nothing to the search.
async function assertDocumentsExist(ids: readonly string[], corpus: CorpusStore): Promise<void> {
  const unique = [...new Set(ids)];
  const found = await Promise.all(
    unique.map((id) =>
      corpus.getDocument(id).then(
        () => true,
        (error: unknown) => {
          if (error instanceof NotFoundError) return false;
          throw error;
        },
      ),
    ),
  );
  const unknown = unique.filter((_, i) => !found[i]);
  if (unknown.length > 0) throw new UnknownDocumentsError(unknown);
}
