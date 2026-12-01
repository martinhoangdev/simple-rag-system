import { NotFoundError } from "../errors.ts";
import type { Document, DocumentFormat, FailureReason } from "../schemas/document.ts";
import type {
  ChunkInput,
  CorpusSearch,
  CorpusStore,
  DocumentPage,
  NewDocument,
  RegisterOutcome,
  SearchFilter,
  SearchHit,
  SearchQuery,
  WriteResult,
} from "./corpus.ts";
import {
  assertDeleteIds,
  assertEmbeddingDims,
  assertListLimit,
  decodeCursor,
  encodeCursor,
} from "./corpus-rules.ts";
import {
  failedDocument,
  processingDocument,
  queuedDocument,
  readyDocument,
} from "./document-status.ts";
import { fuseHits, hybridCandidates } from "./rrf.ts";

export type InMemoryCorpusOptions = {
  dims: number;
  now?: () => Date;
};

// The fake from ADR 0006: lets unit tests run the ingestion flow without Docker.
// It must pass the same contract suite as ElasticCorpus.
export class InMemoryCorpus implements CorpusStore, CorpusSearch {
  readonly #now: () => Date;
  readonly #dims: number;
  readonly #documents = new Map<string, Document>();
  readonly #chunks = new Map<string, StoredChunk>();

  constructor(options: InMemoryCorpusOptions) {
    this.#now = options.now ?? (() => new Date());
    this.#dims = options.dims;
  }

  async registerDocument(
    doc: NewDocument,
  ): Promise<{ outcome: RegisterOutcome; document: Document }> {
    const existing = this.#documents.get(doc.id);
    if (existing && existing.status !== "failed") {
      return { outcome: "duplicate", document: structuredClone(existing) };
    }

    const document = queuedDocument(doc, this.#now());
    this.#documents.set(doc.id, document);
    const outcome = existing ? "replaced_failed" : "accepted";
    return { outcome, document: structuredClone(document) };
  }

  async markProcessing(id: string): Promise<WriteResult> {
    const existing = this.#documents.get(id);
    if (!existing) return "gone";
    this.#documents.set(id, processingDocument(existing, this.#now()));
    return "done";
  }

  async completeDocument(
    id: string,
    chunks: readonly ChunkInput[],
    stats: { pageCount?: number },
  ): Promise<WriteResult> {
    for (const input of chunks) assertEmbeddingDims(input.embedding, this.#dims);
    const existing = this.#documents.get(id);
    if (!existing) return "gone";
    const now = this.#now();
    const timestamp = now.toISOString();

    this.#deleteChunksOf(id);
    chunks.forEach((input, index) => {
      const stored: StoredChunk = {
        ...structuredClone(input),
        id: `${id}:${index}`,
        documentId: id,
        index,
        filename: existing.filename,
        format: existing.format,
        embeddingModel: existing.embeddingModel,
        createdAt: timestamp,
      };
      this.#chunks.set(stored.id, stored);
    });

    this.#documents.set(id, readyDocument(existing, chunks.length, stats.pageCount, now));
    return "done";
  }

  async failDocument(id: string, reason: FailureReason): Promise<WriteResult> {
    const existing = this.#documents.get(id);
    if (!existing) return "gone";
    this.#deleteChunksOf(id);
    this.#documents.set(id, failedDocument(existing, reason, this.#now()));
    return "done";
  }

  async failAbandoned(): Promise<string[]> {
    const abandoned = [...this.#documents.values()]
      .filter((document) => document.status === "processing")
      .map((document) => document.id);
    for (const id of abandoned) await this.failDocument(id, "interrupted");
    return abandoned.sort();
  }

  async deleteDocuments(
    ids: readonly string[],
  ): Promise<{ deleted: string[]; notFound: string[] }> {
    assertDeleteIds(ids);
    const deleted: string[] = [];
    const notFound: string[] = [];
    for (const id of new Set(ids)) {
      this.#deleteChunksOf(id);
      if (this.#documents.delete(id)) deleted.push(id);
      else notFound.push(id);
    }
    return { deleted, notFound };
  }

  async getDocument(id: string): Promise<Document> {
    const document = this.#documents.get(id);
    if (!document) throw new NotFoundError(`Document ${id} not found`);
    return structuredClone(document);
  }

  async listDocuments(page: { limit: number; cursor?: string }): Promise<DocumentPage> {
    assertListLimit(page.limit);
    const after = page.cursor === undefined ? undefined : decodeCursor(page.cursor);
    const sorted = [...this.#documents.values()].sort(
      (a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || a.id.localeCompare(b.id),
    );
    const remaining = after
      ? sorted.filter(
          (d) =>
            d.uploadedAt < after.uploadedAt ||
            (d.uploadedAt === after.uploadedAt && d.id > after.id),
        )
      : sorted;
    const items = remaining.slice(0, page.limit).map((document) => structuredClone(document));
    const last = items.at(-1);
    const nextCursor =
      remaining.length > page.limit && last
        ? encodeCursor({ uploadedAt: last.uploadedAt, id: last.id })
        : null;
    return { items, nextCursor };
  }

  async flush(): Promise<void> {
    this.#documents.clear();
    this.#chunks.clear();
  }

  async search(q: SearchQuery): Promise<SearchHit[]> {
    if (q.mode !== "lexical") assertEmbeddingDims(q.embedding, this.#dims);
    const matches = filterPredicate(q.filter);
    switch (q.mode) {
      case "lexical":
        return this.#rank(matches, lexicalScorer(q.text), q.k);
      case "vector":
        return this.#vector(matches, q.embedding, q.k);
      case "hybrid": {
        const size = hybridCandidates(q.k);
        return fuseHits(
          this.#rank(matches, lexicalScorer(q.text), size),
          this.#vector(matches, q.embedding, size),
          q.k,
        );
      }
    }
  }

  #vector(
    matches: (stored: StoredChunk) => boolean,
    embedding: readonly number[],
    size: number,
  ): SearchHit[] {
    return this.#rank(matches, (stored) => cosineScore(embedding, stored.embedding), size).map(
      (hit) => ({ ...hit, similarity: 2 * hit.score - 1 }),
    );
  }

  #rank(
    matches: (stored: StoredChunk) => boolean,
    score: (stored: StoredChunk) => number,
    size: number,
  ): SearchHit[] {
    return [...this.#chunks.values()]
      .filter(matches)
      .map((stored) => ({ stored, score: score(stored) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || a.stored.id.localeCompare(b.stored.id))
      .slice(0, size)
      .map(({ stored, score }) => toHit(stored, score));
  }

  #deleteChunksOf(documentId: string): void {
    for (const [chunkId, stored] of this.#chunks) {
      if (stored.documentId === documentId) this.#chunks.delete(chunkId);
    }
  }
}

// Stands in for BM25 with the icu_folding analyzer: diacritics and case are folded, and a Chunk
// matching more distinct query terms, more densely, ranks higher. Only the order is contractual.
function terms(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((term) => term.length > 0);
}

function filterPredicate(filter: SearchFilter | undefined): (stored: StoredChunk) => boolean {
  const documentIds = filter?.documentIds && new Set(filter.documentIds);
  const formats = filter?.formats && new Set(filter.formats);
  return (stored) =>
    (!documentIds || documentIds.has(stored.documentId)) &&
    (!formats || formats.has(stored.format));
}

function lexicalScorer(text: string): (stored: StoredChunk) => number {
  const queryTerms = new Set(terms(text));
  return (stored) => {
    const chunkTerms = terms(stored.text);
    const matched = new Set(chunkTerms.filter((term) => queryTerms.has(term))).size;
    return matched === 0 ? 0 : matched + matched / chunkTerms.length;
  };
}

// The same (1 + cosine) / 2 that ES reports for `cosine` similarity, so scores stay in (0, 1].
function cosineScore(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  a.forEach((value, i) => {
    const other = b[i] ?? 0;
    dot += value * other;
    normA += value * value;
    normB += other * other;
  });
  if (normA === 0 || normB === 0) return 0;
  return (1 + dot / Math.sqrt(normA * normB)) / 2;
}

function toHit(stored: StoredChunk, score: number): SearchHit {
  return {
    chunkId: stored.id,
    documentId: stored.documentId,
    index: stored.index,
    text: stored.text,
    score,
    citation: {
      filename: stored.filename,
      format: stored.format,
      ...(stored.pageStart === undefined ? {} : { pageStart: stored.pageStart }),
      ...(stored.pageEnd === undefined ? {} : { pageEnd: stored.pageEnd }),
      ...(stored.headingPath === undefined ? {} : { headingPath: [...stored.headingPath] }),
    },
  };
}

type StoredChunk = ChunkInput & {
  id: string;
  documentId: string;
  index: number;
  filename: string;
  format: DocumentFormat;
  embeddingModel: string;
  createdAt: string;
};
