import { type Client, errors, type estypes } from "@elastic/elasticsearch";
import { z } from "zod";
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
} from "../corpus/corpus.ts";
import {
  assertDeleteIds,
  assertEmbeddingDims,
  assertListLimit,
  decodeCursor,
  encodeCursor,
} from "../corpus/corpus-rules.ts";
import {
  failedDocument,
  processingDocument,
  queuedDocument,
  readyDocument,
} from "../corpus/document-status.ts";
import { fuseHits, hybridCandidates } from "../corpus/rrf.ts";
import { ConfigError, NotFoundError, UpstreamError } from "../errors.ts";
import {
  type Document,
  documentFormatSchema,
  documentSchema,
  type FailureReason,
} from "../schemas/document.ts";
import { CHUNKS_INDEX_VERSION, chunksV1Mappings, chunksV1Settings } from "./mappings/chunks-v1.ts";
import { DOCUMENTS_INDEX_VERSION, documentsV1Mappings } from "./mappings/documents-v1.ts";

export type ElasticCorpusOptions = {
  client: Client;
  // Prefix for aliases and indices: "" in production, unique per integration test.
  namespace: string;
  dims: number;
  now?: () => Date;
};

type CorpusNames = {
  documentsAlias: string;
  chunksAlias: string;
  documentsIndex: string;
  chunksIndex: string;
};

function corpusNames(namespace: string): CorpusNames {
  return {
    documentsAlias: `${namespace}documents`,
    chunksAlias: `${namespace}chunks`,
    documentsIndex: `${namespace}${DOCUMENTS_INDEX_VERSION}`,
    chunksIndex: `${namespace}${CHUNKS_INDEX_VERSION}`,
  };
}

// The production adapter from ADR 0006. op_type, refresh, bulk and Chunk IDs stay in here.
export class ElasticCorpus implements CorpusStore, CorpusSearch {
  readonly #client: Client;
  readonly #names: CorpusNames;
  readonly #now: () => Date;
  readonly #namespace: string;
  readonly #dims: number;

  private constructor(options: ElasticCorpusOptions) {
    this.#client = options.client;
    this.#namespace = options.namespace;
    this.#dims = options.dims;
    this.#names = corpusNames(options.namespace);
    this.#now = options.now ?? (() => new Date());
  }

  // Bootstraps the indices if missing, and refuses to start if their vector dims disagree.
  static async open(options: ElasticCorpusOptions): Promise<ElasticCorpus> {
    await ensureCorpusIndices(options.client, options.namespace, options.dims);
    return new ElasticCorpus(options);
  }

  async registerDocument(
    doc: NewDocument,
  ): Promise<{ outcome: RegisterOutcome; document: Document }> {
    const document = queuedDocument(doc, this.#now());
    // Loops only on races: a Document deleted, failed or replaced between our read and write.
    for (;;) {
      try {
        // op_type create makes ES reject a second identical upload atomically (ADR 0003).
        await this.#client.index({
          index: this.#names.documentsAlias,
          id: doc.id,
          op_type: "create",
          document,
          refresh: "wait_for",
        });
        return { outcome: "accepted", document };
      } catch (error) {
        if (!isVersionConflict(error)) throw error;
      }

      const existing = await this.#client.get(
        { index: this.#names.documentsAlias, id: doc.id },
        { ignore: [404] },
      );
      if (!existing.found) continue;
      const current = parseDocument(existing._source);
      if (current.status !== "failed") return { outcome: "duplicate", document: current };
      if (existing._seq_no === undefined || existing._primary_term === undefined) {
        throw new UpstreamError("Elasticsearch returned a Document without a version");
      }

      try {
        // Conditional on the failed version, so two racing re-uploads replace it only once.
        await this.#client.index({
          index: this.#names.documentsAlias,
          id: doc.id,
          document,
          if_seq_no: existing._seq_no,
          if_primary_term: existing._primary_term,
          refresh: "wait_for",
        });
        return { outcome: "replaced_failed", document };
      } catch (error) {
        if (!isVersionConflict(error)) throw error;
      }
    }
  }

  async markProcessing(id: string): Promise<WriteResult> {
    return this.#transition(id, (current) => processingDocument(current, this.#now()));
  }

  async completeDocument(
    id: string,
    chunks: readonly ChunkInput[],
    stats: { pageCount?: number },
  ): Promise<WriteResult> {
    for (const input of chunks) assertEmbeddingDims(input.embedding, this.#dims);
    const document = await this.#findDocument(id);
    if (!document) return "gone";
    const now = this.#now();
    const timestamp = now.toISOString();

    if (chunks.length > 0) {
      const operations = chunks.flatMap((input, index) => [
        { index: { _index: this.#names.chunksAlias, _id: `${id}:${index}` } },
        {
          ...input,
          id: `${id}:${index}`,
          documentId: id,
          index,
          filename: document.filename,
          format: document.format,
          embeddingModel: document.embeddingModel,
          createdAt: timestamp,
        },
      ]);
      const response = await this.#client.bulk({ operations, refresh: "wait_for" });
      if (response.errors) throw new UpstreamError("Elasticsearch rejected some Chunks");
    }
    // A retry that produced fewer Chunks overwrote only the first ones; drop the tail.
    await this.#client.deleteByQuery({
      index: this.#names.chunksAlias,
      query: {
        bool: {
          filter: [{ term: { documentId: id } }, { range: { index: { gte: chunks.length } } }],
        },
      },
      refresh: true,
      conflicts: "proceed",
    });

    const result = await this.#transition(id, (current) =>
      readyDocument(current, chunks.length, stats.pageCount, now),
    );
    // Deleted while the job ran: take back what we wrote instead of leaving orphaned Chunks.
    if (result === "gone") await this.#deleteChunksOf(id);
    return result;
  }

  async failDocument(id: string, reason: FailureReason): Promise<WriteResult> {
    // Chunks first: a crash in between leaves the Document `processing`, which the startup
    // sweep (failAbandoned) turns into `failed`, so a failed Document never has Chunks.
    await this.#deleteChunksOf(id);
    return this.#transition(id, (current) => failedDocument(current, reason, this.#now()));
  }

  async failAbandoned(): Promise<string[]> {
    const failed: string[] = [];
    // Each pass fails what it found, so the next pass sees only the rest; at startup this is
    // at most a few Documents per worker slot.
    for (;;) {
      const response = await this.#client.search({
        index: this.#names.documentsAlias,
        size: 500,
        query: { term: { status: "processing" } },
        _source: false,
      });
      const ids = response.hits.hits.map((hit) => hit._id).filter((id) => id !== undefined);
      if (ids.length === 0) return failed.sort();
      for (const id of ids) {
        if ((await this.failDocument(id, "interrupted")) === "done") failed.push(id);
      }
    }
  }

  async deleteDocuments(
    ids: readonly string[],
  ): Promise<{ deleted: string[]; notFound: string[] }> {
    assertDeleteIds(ids);
    const unique = [...new Set(ids)];
    // Chunks first, then records (ADR 0003): a crash in between leaves a visible Document to
    // delete again, never Chunks without a Document.
    await this.#client.deleteByQuery({
      index: this.#names.chunksAlias,
      query: { terms: { documentId: unique } },
      refresh: true,
      conflicts: "proceed",
    });
    const response = await this.#client.bulk({
      operations: unique.map((id) => ({ delete: { _index: this.#names.documentsAlias, _id: id } })),
      refresh: "wait_for",
    });

    const deleted: string[] = [];
    const notFound: string[] = [];
    response.items.forEach((item, position) => {
      const id = unique[position];
      const status = item.delete?.status;
      if (id === undefined || status === undefined) return;
      if (status === 404) notFound.push(id);
      else if (status < 300) deleted.push(id);
      else throw new UpstreamError(`Elasticsearch failed to delete a Document (${status})`);
    });
    return { deleted, notFound };
  }

  async getDocument(id: string): Promise<Document> {
    const response = await this.#client.get(
      { index: this.#names.documentsAlias, id },
      { ignore: [404] },
    );
    if (!response.found) throw new NotFoundError(`Document ${id} not found`);
    return parseDocument(response._source);
  }

  async listDocuments(page: { limit: number; cursor?: string }): Promise<DocumentPage> {
    assertListLimit(page.limit);
    const after = page.cursor === undefined ? undefined : decodeCursor(page.cursor);
    const response = await this.#client.search({
      index: this.#names.documentsAlias,
      // One extra hit tells us whether another page exists without an empty trailing page.
      size: page.limit + 1,
      sort: [{ uploadedAt: "desc" }, { id: "asc" }],
      ...(after ? { search_after: [Date.parse(after.uploadedAt), after.id] } : {}),
    });
    const all = response.hits.hits.map((hit) => parseDocument(hit._source));
    const items = all.slice(0, page.limit);
    const last = items.at(-1);
    const nextCursor =
      all.length > page.limit && last
        ? encodeCursor({ uploadedAt: last.uploadedAt, id: last.id })
        : null;
    return { items, nextCursor };
  }

  async flush(): Promise<void> {
    // Whatever indices the aliases point at (v1 today, a later version after a reindex) go, and
    // the current mappings come back empty: cheaper and more thorough than delete_by_query.
    const aliases = await this.#client.indices.getAlias(
      { name: [this.#names.documentsAlias, this.#names.chunksAlias] },
      { ignore: [404] },
    );
    const indices = Object.keys(aliases);
    if (indices.length > 0) await this.#client.indices.delete({ index: indices });
    await ensureCorpusIndices(this.#client, this.#namespace, this.#dims);
  }

  async search(q: SearchQuery): Promise<SearchHit[]> {
    if (q.mode !== "lexical") assertEmbeddingDims(q.embedding, this.#dims);
    switch (q.mode) {
      case "lexical":
        return this.#lexical(q.text, q.filter, q.k);
      case "vector":
        return this.#vector(q.embedding, q.filter, q.k);
      case "hybrid": {
        // Fused in the app, not with ES retrievers, so it works on the basic license (ADR 0006).
        const size = hybridCandidates(q.k);
        const [lexical, vector] = await Promise.all([
          this.#lexical(q.text, q.filter, size),
          this.#vector(q.embedding, q.filter, size),
        ]);
        return fuseHits(lexical, vector, q.k);
      }
    }
  }

  async #lexical(
    text: string,
    filter: SearchFilter | undefined,
    size: number,
  ): Promise<SearchHit[]> {
    return this.#searchChunks({
      size,
      query: { bool: { must: [{ match: { text } }], filter: filterClauses(filter) } },
    });
  }

  async #vector(
    embedding: readonly number[],
    filter: SearchFilter | undefined,
    size: number,
  ): Promise<SearchHit[]> {
    const hits = await this.#searchChunks({
      size,
      knn: {
        field: "embedding",
        query_vector: [...embedding],
        // Filtering inside kNN, not after it, so a filter never starves the top k.
        filter: filterClauses(filter),
        k: size,
        // HNSW is approximate; a wider candidate pool keeps recall near exact for small k.
        num_candidates: Math.max(100, size * 10),
      },
    });
    // ES reports cosine as (1 + cosine) / 2; the grounding gate thresholds on cosine itself.
    return hits.map((hit) => ({ ...hit, similarity: 2 * hit.score - 1 }));
  }

  async #searchChunks(
    request: Pick<estypes.SearchRequest, "size" | "query" | "knn">,
  ): Promise<SearchHit[]> {
    const response = await this.#client.search({
      index: this.#names.chunksAlias,
      ...request,
      _source: { excludes: ["embedding"] },
    });
    return response.hits.hits.map((hit) => toHit(hit._source, hit._score ?? 0));
  }

  async #findDocument(id: string): Promise<Document | undefined> {
    try {
      return await this.getDocument(id);
    } catch (error) {
      if (error instanceof NotFoundError) return undefined;
      throw error;
    }
  }

  // Optimistic concurrency on the whole record: a Document deleted in between makes the write
  // conflict instead of recreating it, and a concurrent change is re-read and re-applied.
  async #transition(id: string, next: (current: Document) => Document): Promise<WriteResult> {
    for (;;) {
      const response = await this.#client.get(
        { index: this.#names.documentsAlias, id },
        { ignore: [404] },
      );
      if (!response.found) return "gone";
      const current = parseDocument(response._source);
      if (response._seq_no === undefined || response._primary_term === undefined) {
        throw new UpstreamError("Elasticsearch returned a Document without a version");
      }
      try {
        await this.#client.index({
          index: this.#names.documentsAlias,
          id,
          document: next(current),
          if_seq_no: response._seq_no,
          if_primary_term: response._primary_term,
          refresh: "wait_for",
        });
        return "done";
      } catch (error) {
        if (!isVersionConflict(error)) throw error;
      }
    }
  }

  async #deleteChunksOf(documentId: string): Promise<void> {
    await this.#client.deleteByQuery({
      index: this.#names.chunksAlias,
      query: { term: { documentId } },
      refresh: true,
      conflicts: "proceed",
    });
  }
}

function filterClauses(filter: SearchFilter | undefined): estypes.QueryDslQueryContainer[] {
  return [
    ...(filter?.documentIds ? [{ terms: { documentId: [...filter.documentIds] } }] : []),
    ...(filter?.formats ? [{ terms: { format: [...filter.formats] } }] : []),
  ];
}

const chunkSourceSchema = z.object({
  id: z.string(),
  documentId: z.string(),
  index: z.number().int().nonnegative(),
  text: z.string(),
  filename: z.string(),
  format: documentFormatSchema,
  pageStart: z.number().int().optional(),
  pageEnd: z.number().int().optional(),
  headingPath: z.array(z.string()).optional(),
});

function toHit(source: unknown, score: number): SearchHit {
  const result = chunkSourceSchema.safeParse(source);
  if (!result.success) throw new UpstreamError("Elasticsearch returned a malformed Chunk");
  const chunk = result.data;
  return {
    chunkId: chunk.id,
    documentId: chunk.documentId,
    index: chunk.index,
    text: chunk.text,
    score,
    citation: {
      filename: chunk.filename,
      format: chunk.format,
      ...(chunk.pageStart === undefined ? {} : { pageStart: chunk.pageStart }),
      ...(chunk.pageEnd === undefined ? {} : { pageEnd: chunk.pageEnd }),
      ...(chunk.headingPath === undefined ? {} : { headingPath: chunk.headingPath }),
    },
  };
}

function parseDocument(source: unknown): Document {
  const result = documentSchema.safeParse(source);
  if (!result.success) throw new UpstreamError("Elasticsearch returned a malformed Document");
  return result.data;
}

export async function ensureCorpusIndices(
  client: Client,
  namespace: string,
  dims: number,
): Promise<void> {
  const names = corpusNames(namespace);
  await createIfMissing(client, names.documentsAlias, names.documentsIndex, {
    mappings: documentsV1Mappings,
  });
  await createIfMissing(client, names.chunksAlias, names.chunksIndex, {
    settings: chunksV1Settings,
    mappings: chunksV1Mappings(dims),
  });

  const mapping = await client.indices.getMapping({ index: names.chunksAlias });
  const actualDims = Object.values(mapping)
    .map((entry) => entry.mappings.properties?.embedding)
    .map((field) => (field && "dims" in field ? field.dims : undefined))[0];
  if (actualDims !== dims) {
    throw new ConfigError(
      `EMBEDDING_DIMS is ${dims} but the ${names.chunksAlias} mapping has ${String(actualDims)}`,
    );
  }
}

async function createIfMissing(
  client: Client,
  alias: string,
  index: string,
  body: { mappings: unknown; settings?: unknown },
): Promise<void> {
  if (await client.indices.existsAlias({ name: alias })) return;
  try {
    await client.indices.create({
      index,
      aliases: { [alias]: {} },
      ...(body as Pick<Parameters<Client["indices"]["create"]>[0], "mappings" | "settings">),
    });
  } catch (error) {
    // Two processes bootstrapping at once: the loser sees the index the winner just created.
    if (isResourceAlreadyExists(error)) return;
    throw error;
  }
}

function isVersionConflict(error: unknown): boolean {
  return error instanceof errors.ResponseError && error.statusCode === 409;
}

function isResourceAlreadyExists(error: unknown): boolean {
  return (
    error instanceof errors.ResponseError &&
    error.body?.error?.type === "resource_already_exists_exception"
  );
}

// Test and reset helper: removes the indices behind the namespace's aliases.
export async function deleteCorpusIndices(client: Client, namespace: string): Promise<void> {
  const names = corpusNames(namespace);
  await client.indices.delete(
    { index: [names.documentsIndex, names.chunksIndex], ignore_unavailable: true },
    { ignore: [404] },
  );
}
