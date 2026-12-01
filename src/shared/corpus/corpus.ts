import type { Document, DocumentFormat, FailureReason } from "../schemas/document.ts";

// Ports from ADR 0006: each method is a whole domain step, so ES mechanics stay inside adapters.

export type NewDocument = Pick<
  Document,
  "id" | "filename" | "format" | "mimeType" | "sizeBytes" | "embeddingModel"
>;

export type RegisterOutcome = "accepted" | "replaced_failed" | "duplicate";

// "gone": the Document was deleted while the Ingestion job ran; adapters never recreate it.
export type WriteResult = "done" | "gone";

// A Chunk's index is its position in the array passed to completeDocument.
export type ChunkInput = {
  text: string;
  embedding: readonly number[];
  tokenCount: number;
  pageStart?: number;
  pageEnd?: number;
  headingPath?: readonly string[];
};

export type DocumentPage = { items: Document[]; nextCursor: string | null };

export interface CorpusStore {
  registerDocument(doc: NewDocument): Promise<{ outcome: RegisterOutcome; document: Document }>;
  markProcessing(id: string): Promise<WriteResult>;
  completeDocument(
    id: string,
    chunks: readonly ChunkInput[],
    stats: { pageCount?: number },
  ): Promise<WriteResult>;
  failDocument(id: string, reason: FailureReason): Promise<WriteResult>;
  // Marks every `processing` Document as failed with `interrupted`; returns their IDs.
  failAbandoned(): Promise<string[]>;
  deleteDocuments(ids: readonly string[]): Promise<{ deleted: string[]; notFound: string[] }>;
  // Throws NotFoundError.
  getDocument(id: string): Promise<Document>;
  listDocuments(page: { limit: number; cursor?: string }): Promise<DocumentPage>;
  flush(): Promise<void>;
}

export type SearchFilter = {
  documentIds?: readonly string[];
  formats?: readonly DocumentFormat[];
};

export type SearchQuery = { k: number; filter?: SearchFilter } & (
  | { mode: "lexical"; text: string }
  | { mode: "vector"; embedding: readonly number[] }
  | { mode: "hybrid"; text: string; embedding: readonly number[] }
);

export type Citation = {
  filename: string;
  format: DocumentFormat;
  pageStart?: number;
  pageEnd?: number;
  headingPath?: string[];
};

export type SearchHit = {
  chunkId: string;
  documentId: string;
  index: number;
  text: string;
  // The RRF score in hybrid mode, the adapter's native score otherwise. Only the order is contractual.
  score: number;
  // Cosine similarity from the vector leg, absent on lexical-only hits. Unlike the rank-based RRF
  // score it says how relevant the best hit is, so the grounding gate reads it (ADR 0008).
  similarity?: number;
  citation: Citation;
};

export interface CorpusSearch {
  search(q: SearchQuery): Promise<SearchHit[]>;
}
