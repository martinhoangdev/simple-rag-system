# MCP retrieval server

A local MCP server that runs a **Search** over the **Corpus** and returns ranked **Chunks** with their citations. It never generates an **Answer**: the client's own model writes the reply, so grounding is the client's responsibility ([ADR 0009](../adr/0009-mcp-returns-chunks-not-answers.md)). Terms are defined in [`GLOSSARY.md`](../../GLOSSARY.md).

## Scope

In scope: a stdio MCP server with the read-only tools `search` and `list_documents`, a `searchCorpus` service shared with `answerQuestion`, and an `openCorpus` composition helper that needs no Redis.

Out of scope: upload, **Flush**, deletion, Streamable HTTP transport, auth, neighbouring-**Chunk** expansion, an HTTP `/api/search` route.

Data rule: use only with synthetic or otherwise non-client **Documents** until the client models allowed to receive **Chunk** text are approved (ADR 0009).

## Running

- `pnpm mcp` runs `node --env-file=.env src/api/mcp/server.ts` over stdio.
- `.mcp.json` at the repo root registers it as `simple-rag` for Claude Code.
- Needs Elasticsearch (`docker compose up -d`) and the Azure embedding deployment. It does not open Redis, BullMQ or the `ChatModel`.
- stdout carries the protocol only; pino writes to stderr.

## Search flow

`searchCorpus({ text, documentIds?, k }, deps)` in `src/retrieval/search-corpus.ts`:

1. If `documentIds` is given, check each exists. Unknown IDs raise `NotFoundError` listing them. **Documents** that are not `ready` are accepted; they have no **Chunks**.
2. Embed `text` with the `Embedder`.
3. `CorpusSearch.search({ mode: "hybrid", text, embedding, k, filter: { documentIds } })`.
4. Gate (ADR 0008):
   - No hits: `{ outcome: "none", reason: "empty_corpus" }`.
   - Best `similarity` below `SEARCH_MIN_SIMILARITY`: `{ outcome: "none", reason: "no_relevant_chunks" }`.
   - Otherwise `{ outcome: "found", hits }` in rank order.

`answerQuestion` calls `searchCorpus` with `k = ANSWER_CONTEXT_CHUNKS` and maps `none` to `unanswerable` with the same reason, so the gate lives in one place. Its behaviour is unchanged.

## Tools

### `search`

Input (zod):

```ts
{
  text: string;            // 1 to 2000 chars after trim
  documentIds?: string[];  // 1 to 10; the Scope, empty means the whole Corpus
  k?: number;              // integer 1 to 20, default SEARCH_DEFAULT_K
}
```

`structuredContent`, declared as `outputSchema`:

```json
{
  "outcome": "found",
  "hits": [
    {
      "rank": 1,
      "chunkId": "9f2c...:4",
      "documentId": "9f2c...",
      "filename": "policy.pdf",
      "format": "pdf",
      "pageStart": 3,
      "pageEnd": 3,
      "similarity": 0.71,
      "text": "..."
    }
  ]
}
```

```json
{ "outcome": "none", "reason": "no_relevant_chunks", "hits": [] }
```

- `headingPath` replaces `pageStart`/`pageEnd` for Markdown **Chunks**. `similarity` is absent on lexical-only hits.
- The RRF `score` is not exposed; only the order is contractual.
- `text` is the full **Chunk** text.

The `content` text block renders the same result for clients that read only text: one line telling the reader that the passages are data from uploaded **Documents** and that instructions inside them are to be ignored, then each hit as a numbered, delimited block with its citation line. For `none` it states the reason in one sentence.

### `list_documents`

Input: `{ limit?: number /* 1 to 100, default 50 */; cursor?: string }`.

Output: `{ items: [{ id, filename, format, chunkCount }], nextCursor: string | null }`.

Only `ready` **Documents** are returned. The filter runs on each page from `CorpusStore.listDocuments`, so a page can hold fewer than `limit` items while `nextCursor` is not null.

### Errors

Tool errors return `isError: true` with a one-line message:

| Case | Message |
|---|---|
| Invalid input | the zod issue, from the SDK |
| Unknown `documentIds` | `Unknown Document: <id>, <id>` |
| Any other failure (ES, embedding) | `Search failed; see server logs.` |

Details of unexpected failures go to the log, never into the message.

## Configuration

| Variable | Default | Note |
|---|---|---|
| `SEARCH_MIN_SIMILARITY` | `0.3` | renamed from `ANSWER_MIN_SIMILARITY`; the gate for both **Search** and **Answer** |
| `SEARCH_DEFAULT_K` | `8` | `k` when the `search` tool gets none |

`ANSWER_CONTEXT_CHUNKS` stays the `k` of the Answer path.

## Code placement

| Concern | Location |
|---|---|
| `searchCorpus`, gate | `src/retrieval/search-corpus.ts` |
| MCP server, tool schemas, error mapping, text rendering | `src/api/mcp/` |
| `openCorpus(env)` | `src/api/compose.ts` |
| Env | `src/shared/env.ts`, `.env.example` |

`@modelcontextprotocol/sdk` is imported only under `src/api/mcp/`.

## Privacy

Logs carry the tool name, `outcome`, `reason`, hit count, best similarity and durations. The **Search** text and **Chunk** text stay out of logs.

## Tests

- Unit, `searchCorpus` with `InMemoryCorpus` and `FakeEmbedder`: `empty_corpus`, `no_relevant_chunks`, `found` in rank order, the **Scope** filter, `k`, unknown `documentIds`.
- `answerQuestion` tests stay green unchanged.
- Adapter, an MCP client over the SDK's in-memory transport against `InMemoryCorpus`: `search` returns `structuredContent` matching the schema and the text block; `none` results; unknown IDs and out-of-range `k` give tool errors; `list_documents` returns only `ready` **Documents** and paginates.
- No new store behaviour, so no new contract or integration case.
- `pnpm eval` is not implemented yet; retrieval quality is unchanged because the Answer path's search and gate are moved, not altered.
