# simple-rag-system

RAG over uploaded documents: TypeScript, Elasticsearch in Docker, Hono BFF, React chat UI.
Domain terms live in `GLOSSARY.md`; decisions and their reasons live in `docs/adr/`.

## Setup

- pnpm only; Node version comes from `.nvmrc`.
- Infra runs in Docker: `docker compose up -d` (Elasticsearch; Kibana with `--profile kibana`). The app runs on the host: `pnpm dev` starts Hono on `127.0.0.1:3000` and Vite on `127.0.0.1:5173`, which proxies `/api`.
- Config comes from `.env` (copy `.env.example`) and is read only through `src/shared/env.ts`, a zod schema.

## Done

A change is done when every applicable line holds:

1. `pnpm check` (Biome + `tsc -b` over `tsconfig.server.json` and `tsconfig.web.json`) and `pnpm test` pass.
2. Touches Elasticsearch code: `pnpm test:int` passes (needs `docker compose up -d`).
3. Touches retrieval quality (chunking, mappings, embeddings, queries, prompts): `pnpm eval` ran, and the PR shows before/after recall@k and MRR.

## Layout and boundaries

```
src/
  ingestion/       parse, chunk, embed, index uploaded files
  retrieval/       search the Corpus, assemble context, generate answers
  api/http/        Hono BFF: validate input, call a service, map errors
  api/mcp/         MCP servers: simple-rag over the same services, pg-procedures over procedure-change
  procedure-change/ ProcedureCatalog + ChangeControl ports, diff, Proposal and Test case schemas
  shared/corpus/   CorpusStore + CorpusSearch ports, InMemoryCorpus, contract suite
  shared/elastic/  ElasticCorpus adapter; the only code that uses the ES client
  shared/postgres/ PgProcedureCatalog, PgChangeControl; the only code that uses pg
  shared/ai/       Embedder + ChatModel adapters; the only code that imports vendor SDKs
  shared/schemas/  zod schemas shared by server and web
  web/             Vite + React chat UI
```

- Imports flow `api -> {ingestion, retrieval, procedure-change} -> shared`. The three are independent siblings; code two of them need moves to `shared`. `shared/postgres` does not import the `procedure-change` ports: its adapters fit them structurally, and `api/compose.ts` is where the compiler checks it.
- Handlers stay thin: business logic lives in `ingestion/` and `retrieval/`, so HTTP routes and MCP tools are interchangeable adapters.
- `web` imports `AppType` (type only) from `api/http` and types and values from `shared/schemas`, nothing else; code in `shared/schemas` stays browser-safe (no Node APIs, no `shared/errors.ts`).

## TypeScript

- `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, ESM. Unknown shapes are typed `unknown` and narrowed.
- zod parses every boundary: HTTP input, ES responses, LLM output, env, upload metadata.
- Kebab-case file names, named exports, imports from the defining file (barrel-free). Default exports only where a tool requires one.
- Errors are subclasses of `AppError` (`src/shared/errors.ts`), thrown freely and caught at the edges (HTTP handler, MCP tool, CLI entry).
- Comments explain why.

## Elasticsearch

- `ingestion` and `retrieval` depend on the `CorpusStore` and `CorpusSearch` ports; only the `api` composition root constructs `ElasticCorpus` (ADR 0006).
- A new store behaviour lands in three places: `ElasticCorpus`, `InMemoryCorpus`, and a case in the contract suite that runs against both.
- Mappings are versioned code with `dynamic: "strict"`. Code reads and writes through aliases; a mapping change means new index, reindex, alias swap.
- Security is on locally too; credentials come from `.env`. The ES version is pinned in `compose.yaml`.

## AI vendors

Embedding and generation go through the `Embedder` and `ChatModel` interfaces in `shared/ai`; each vendor SDK is imported only by its adapter. Model IDs come from env. The current vendor choice and its reasons: `docs/adr/`.

## BFF and uploads

- The browser calls same-origin `/api/*` only; ES, LLM and embedding calls are server-side.
- `VITE_*` variables hold public values only; every secret stays on the server. Auth, when added, uses httpOnly cookies.
- Uploads: multipart `POST /api/documents`. The BFF checks extension, MIME type and size against shared config, `ingestion` parses, raw files go to the OS temp dir and are deleted after indexing.

## Frontend

Vite + React, TanStack Query for server state, Tailwind, the Hono RPC client (`hc<AppType>`) for typed calls, answers returned as JSON after server-side validation (streaming over SSE comes later, ADR 0008).

## Data privacy

Insurance context: documents may contain personal data.

- Logs are pino JSON carrying IDs, counts and durations. Document text, chunks, prompts and user queries stay out of logs.
- Test fixtures are synthetic; real client documents stay out of the repo.
- Agents read `.env.example`; `.env` and real credentials stay unread and uncommitted.

## Tests

- Vitest. Unit tests: `*.test.ts` next to the code, no Docker. Web tests: `src/web/**/*.test.tsx`, Testing Library in jsdom. Integration tests: `*.int.test.ts` against the compose ES; each test creates and deletes its own uniquely named index.
- New features and bug fixes start with a failing test (`tdd` skill).

## Workflow

- New domain term: add it to `GLOSSARY.md`. Choosing between alternatives (vendors, chunking, retrieval strategy, upload formats, ingestion model, app containerization): write an ADR in `docs/adr/` (`domain-modeling` skill).
- Commit and push only when asked. Conventional Commits; branches `feat/`, `fix/`, `chore/` off `main`; `main` history is never force-pushed or rewritten. PR bodies: `pr` skill.
