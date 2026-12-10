# Backend ingestion (MVP)

Upload PDF, Markdown and plain-text files, turn each into indexed **Chunks** in Elasticsearch, and let clients list, delete and flush **Documents**. Terms are defined in [`GLOSSARY.md`](../../GLOSSARY.md); the reasons behind the choices are in [`docs/adr/`](../adr/).

## Scope

In scope: upload, parse, chunk, embed and index; list, get, delete, bulk delete; flush.

Out of scope: the React UI, retrieval and answer generation, the eval harness, OCR, auth, roles and tenancy. There is one **Corpus** with no owner field.

## Infrastructure

| Service | Setup |
|---|---|
| Elasticsearch | 9.x, exact version pinned in `compose.yaml`; custom image that installs `analysis-icu`; security on, credentials from `.env` |
| Redis | 8.x, exact version pinned; AOF persistence on a named volume; password from `.env`; bound to localhost |
| Kibana | behind `--profile kibana` |

Index bootstrap: on API startup, and via `pnpm es:setup`, the app idempotently creates `documents-v1` and `chunks-v1` with aliases `documents` and `chunks` if missing. Mappings are `dynamic: "strict"` and versioned in `src/shared/elastic/mappings/`. Startup fails if `EMBEDDING_DIMS` differs from the `chunks` mapping's `dims`.

## Ingestion flow

1. `POST /api/documents` receives multipart files (field `files`). The BFF checks file count, extension, MIME type, size and zero-byte content against the limits and checks in `shared/schemas/upload.ts`. The extension decides the format; the MIME type (parameters such as `charset` ignored) must be `application/pdf` for `.pdf`, `text/plain` for `.txt`, and `text/markdown`, `text/x-markdown` or `text/plain` for `.md`, because browsers often lack a Markdown type. A 0-byte file with a supported extension and matching MIME type is rejected as `empty_file`; unsupported extension and MIME mismatch are checked first. Whitespace-only files are not empty at upload and continue to the worker, where they fail as `empty_document`.
2. For each accepted file, `ingestion` computes the sha256, writes the bytes to the OS temp dir and registers the **Document** through `CorpusStore.register` (`_id = sha256`, `op_type: create`, `status: queued`).
   - A conflict on an existing `failed` **Document** replaces it (outcome `replaced_failed`). The old failed BullMQ job is removed before enqueueing, because BullMQ ignores `add` for a `jobId` it still holds. The **Document** turns `failed` a moment before its job leaves `active`, so the upload retries removal for up to about 5 s until the job settles.
   - A conflict on any other status returns outcome `duplicate` with the existing ID. If the existing **Document** is `queued`, the job is enqueued anyway (BullMQ ignores an existing `jobId`) and the temp file is kept only if the job points at it; this heals a `queued` **Document** left without a job, for example after a lost create response. Otherwise the temp file is deleted.
3. The **Ingestion job** is enqueued on queue `ingestion` with `jobId = documentId` and data `{ documentId, tempPath, filename, mimeType, format }`. No document text goes into Redis.
4. The response is `202` with one outcome per file.
5. The in-process BullMQ worker (concurrency `INGESTION_CONCURRENCY`, default 2) sets `status: processing`, then:
   1. Parses: PDF with `unpdf`, text per page; `.md` and `.txt` as UTF-8 with the BOM stripped.
   2. Chunks: page-aware recursive split (paragraph, sentence, word), `CHUNK_SIZE_TOKENS` 500, `CHUNK_OVERLAP_TOKENS` 75, counted with `js-tiktoken` `cl100k_base`. Markdown splits on headings first.
   3. Embeds through the Azure OpenAI `Embedder` in batches of `EMBEDDING_BATCH_SIZE` (default 64).
   4. Calls `CorpusStore.complete`, which checks the **Document** still exists, bulk indexes **Chunks** with IDs `${documentId}:${index}`, and sets `status: ready`, `chunkCount`, `pageCount`, `indexedAt` with `refresh: wait_for`. If the **Document** was deleted at any point, it removes the **Chunks** it wrote and returns `gone`.
6. The temp file is deleted when the job ends, success or failure.

### Failures

| Kind | Examples | Handling | `failureReason` |
|---|---|---|---|
| Transient | Azure 429 or 5xx, ES unavailable | 3 attempts, exponential backoff, honors `retry-after` | `retries_exhausted` after the last attempt |
| Permanent | unreadable or empty file | fail at once | `no_text_layer`, `invalid_encoding`, `parse_error`, `empty_document` |
| Interrupted | the process stopped while the **Document** was `processing` | marked on startup | `interrupted` |

On final failure the worker calls `CorpusStore.fail`, which deletes partial **Chunks** and sets `status: failed` and `failureReason` (a code, never parser text); the worker then deletes the temp file. On startup, `failAbandoned` marks **Documents** left in `processing` as `failed` with `interrupted` and deletes their **Chunks**. The worker runs with `maxStalledCount: 0`, so BullMQ moves a stalled job to failed instead of rerunning it behind the sweep's back; a re-upload is the retry. A stall is also detected when the event loop stays blocked longer than `lockDuration` (BullMQ default 30 s), so parsing and chunking yield between pages to keep a slow **Document** from failing as `interrupted` while it still runs. A `failed` **Document** never has **Chunks**. BullMQ removes completed jobs and keeps failed jobs for 7 days.

## Corpus store

`ingestion` and `retrieval` reach Elasticsearch only through two ports in `src/shared/corpus/` ([ADR 0006](../adr/0006-corpus-store-ports-and-adapters.md)). `ElasticCorpus` (`src/shared/elastic/`) and `InMemoryCorpus` (`src/shared/corpus/`) implement both; `corpus-contract.ts` exports `describeCorpusContract(makeAdapter)` and runs against each.

```ts
interface CorpusStore {
  registerDocument(doc: NewDocument): Promise<{ outcome: "accepted" | "replaced_failed" | "duplicate"; document: Document }>;
  markProcessing(id: string): Promise<"done" | "gone">;
  completeDocument(id: string, chunks: readonly ChunkInput[], stats: { pageCount?: number }): Promise<"done" | "gone">;
  failDocument(id: string, reason: FailureReason): Promise<"done" | "gone">;
  failAbandoned(): Promise<string[]>;
  deleteDocuments(ids: readonly string[]): Promise<{ deleted: string[]; notFound: string[] }>;
  getDocument(id: string): Promise<Document>; // NotFoundError
  listDocuments(page: { limit: number; cursor?: string }): Promise<{ items: Document[]; nextCursor: string | null }>;
  flush(): Promise<void>;
}

interface CorpusSearch {
  search(q: SearchQuery): Promise<SearchHit[]>;
}

type ChunkInput = { text: string; embedding: readonly number[]; tokenCount: number; pageStart?: number; pageEnd?: number; headingPath?: readonly string[] }; // index = array position
type SearchQuery = { k: number; filter?: { documentIds?: readonly string[]; formats?: readonly DocumentFormat[] } } &
  ({ mode: "lexical"; text: string } | { mode: "vector"; embedding: readonly number[] } | { mode: "hybrid"; text: string; embedding: readonly number[] });
type SearchHit = { chunkId: string; documentId: string; index: number; text: string; score: number; citation: Citation }; // filename, format, pageStart/pageEnd or headingPath
```

`"gone"` means the **Document** was deleted while the **Ingestion job** ran; these methods never recreate it. Hybrid search fuses BM25 and kNN in the app with `rrf()` from `src/shared/corpus/rrf.ts`.

### Contract

Both adapters must pass every case:

- `registerDocument`: `accepted` for new content; `duplicate` with the existing **Document** for any status but `failed`; a `failed` **Document** is replaced (`replaced_failed`, status `queued`, fresh `uploadedAt`); concurrent identical calls yield exactly one `accepted`.
- `completeDocument`: status `ready` with `chunkCount`, `pageCount`, `indexedAt`; **Chunk** IDs `${documentId}:${index}`; `filename` and `format` copied onto each **Chunk**; a retry with fewer **Chunks** leaves no extra ones.
- A `failed` **Document** has zero **Chunks**, including after `failAbandoned` (`processing` to `failed` with `interrupted`; returns the IDs).
- `deleteDocuments` removes **Chunks** and records and reports `notFound`; IDs outside 1 to 100 raise `ValidationError`.
- `listDocuments` sorts by `uploadedAt` desc with `id` as tiebreak, with no gaps or duplicates across pages even when `uploadedAt` ties; `limit` outside 1 to 200 or a malformed cursor raises `ValidationError`.
- `flush` leaves an empty **Corpus**. Every write is visible to reads when it resolves.
- An embedding whose length differs from the configured dims raises `ValidationError`.
- `search` applies filters, respects `k`, ranks an exact-match **Chunk** first and returns citations. Ranking is asserted only ordinally, never as absolute scores; retrieval quality is measured by `pnpm eval`.

## HTTP API

All routes live under `/api`. Every non-2xx response has the body `{ "error": { "code": string, "message": string } }`, mapped from `AppError` subclasses in one Hono `onError` handler: `ValidationError` 400, `NotFoundError` 404, `ConflictError` 409, anything else 500 with a generic message.

| Method and path | Request | Response |
|---|---|---|
| `POST /documents` | multipart, 1 to 10 files | `202` per-file results; `400` for request-level errors |
| `GET /documents` | `?limit=` (default 50, max 200) `&cursor=` | `{ items, nextCursor }`, sorted by `uploadedAt` desc, `search_after` cursor |
| `GET /documents/:id` | | the **Document**, or `404` |
| `DELETE /documents/:id` | | `204`, or `404` |
| `POST /documents/bulk-delete` | `{ "ids": string[] }`, 1 to 100 | `{ "deleted": string[], "notFound": string[] }` |
| `DELETE /documents` | `{ "confirm": "flush" }` | `204` after **Flush** |

### Upload response

```json
{
  "results": [
    { "filename": "a.pdf", "outcome": "accepted", "documentId": "9f2c..." },
    { "filename": "b.pdf", "outcome": "duplicate", "documentId": "71ab..." },
    { "filename": "c.pdf", "outcome": "replaced_failed", "documentId": "e04d..." },
    { "filename": "d.docx", "outcome": "rejected", "error": { "code": "unsupported_format" } }
  ]
}
```

Per-file rejection codes: `unsupported_format`, `mime_mismatch`, `file_too_large`, `empty_file`.

### Delete

Single and bulk delete run, per **Document**: remove the queued job if any, `delete_by_query` on `chunks` by `documentId`, delete the **Document** record. Deleting a `queued` or `processing` **Document** is allowed.

### Flush

`DELETE /api/documents` with the confirm body, and `pnpm es:reset`, call the same service function: obliterate the `ingestion` queue, delete pending temp files, delete the indices behind the aliases and recreate them empty from the current mappings. The confirm body guards against accidental calls; it is not security.

## Mappings

### `documents-v1`

| Field | Type | Note |
|---|---|---|
| `id` | keyword | sha256, equals `_id` |
| `filename` | keyword | |
| `format` | keyword | `pdf`, `md`, `txt` |
| `mimeType` | keyword | |
| `sizeBytes` | long | |
| `status` | keyword | `queued`, `processing`, `ready`, `failed` |
| `failureReason` | keyword | code only |
| `chunkCount` | integer | set when `ready` |
| `pageCount` | integer | PDF only |
| `embeddingModel` | keyword | |
| `uploadedAt`, `updatedAt`, `indexedAt` | date | |

### `chunks-v1`

| Field | Type | Note |
|---|---|---|
| `id` | keyword | `${documentId}:${index}` |
| `documentId` | keyword | |
| `index` | integer | order within the **Document** |
| `text` | text | analyzer `standard` + `icu_folding` |
| `embedding` | dense_vector | dims `EMBEDDING_DIMS` (1536), `cosine`, `int8_hnsw` |
| `tokenCount` | integer | |
| `pageStart`, `pageEnd` | integer | PDF only |
| `headingPath` | keyword, array | Markdown only |
| `filename`, `format` | keyword | copied from the **Document** for citations |
| `embeddingModel` | keyword | |
| `createdAt` | date | |

Both `text` and `embedding` are indexed so hybrid retrieval works later without a reindex.

## Configuration

`.env.example` gains these variables, all parsed by `src/shared/env.ts`:

| Group | Variables |
|---|---|
| Elasticsearch | `ES_URL`, `ES_USERNAME`, `ES_PASSWORD` |
| Redis | `REDIS_URL`, `REDIS_PASSWORD` |
| Azure OpenAI | `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_API_VERSION`, `AZURE_OPENAI_EMBEDDING_DEPLOYMENT` |
| Ingestion | `EMBEDDING_DIMS`, `EMBEDDING_BATCH_SIZE`, `INGESTION_CONCURRENCY`, `CHUNK_SIZE_TOKENS`, `CHUNK_OVERLAP_TOKENS` |
| API server | `PORT` (default 3000, bound to 127.0.0.1), `LOG_LEVEL` (default `info`) |

Upload limits (20 MB per file, 10 files per request, allowed extensions and MIME types) are constants in `shared/schemas`, not env, so the server and the React client share one source.

## Code placement

| Concern | Location |
|---|---|
| Routes, multipart validation, error mapping | `src/api/http/` |
| Parsers, chunker, ingestion service, worker, delete and flush services | `src/ingestion/` |
| `CorpusStore` and `CorpusSearch` ports, `InMemoryCorpus`, contract suite, `rrf()` | `src/shared/corpus/` |
| ES client, mappings, index bootstrap, `ElasticCorpus` adapter | `src/shared/elastic/` |
| `Embedder` interface, Azure OpenAI adapter (`openai` package, `AzureOpenAI`) | `src/shared/ai/` |
| Upload limits, request and response schemas | `src/shared/schemas/` |
| `IngestionQueue` port, BullMQ adapter and worker, in-memory fake | `src/ingestion/` |
| Composition root, server entry, `es:setup`, `es:reset`, `smoke:embed` | `src/api/compose.ts`, `src/api/http/server.ts`, `src/api/cli/` |

## Privacy

Logs carry `documentId`, counts, durations and status. Filenames, document text, **Chunks** and parser messages stay out of logs, because filenames can contain personal data.

## Tests

- Unit (`*.test.ts`, no Docker): chunker, parsers, upload validation, route handlers with fake services, the ingestion flow and worker retry classification against `InMemoryCorpus` (with injected faults).
- Contract: `src/shared/corpus/corpus-contract.ts` runs the same cases against `InMemoryCorpus` (unit) and `ElasticCorpus` (integration, unique namespace per test).
- Fixtures: synthetic PDFs built in memory with `pdf-lib` by `src/ingestion/test-fixtures.ts`, including one image-only PDF for `no_text_layer`; synthetic `.md` and `.txt`, including Windows-1250 bytes for `invalid_encoding`. No binary fixture is committed.
- Integration (`*.int.test.ts`, compose ES and Redis, unique index per test, `FakeEmbedder` with deterministic vectors): full ingest of each format, list and pagination, single and bulk delete, delete during processing, flush, duplicate and concurrent duplicate upload, replace of a failed **Document**.
- Manual smoke: `pnpm smoke:embed` makes one real Azure OpenAI call.

## Docs

- ADRs 0001 to 0006 in `docs/adr/`.
- Glossary terms: **Document**, **Chunk**, **Corpus**, **Ingestion job**, **Flush**.
