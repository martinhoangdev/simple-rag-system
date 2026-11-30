# Corpus store behind ports, with an Elasticsearch and an in-memory adapter

`ingestion` and `retrieval` reach Elasticsearch only through two ports in `src/shared/corpus/`: `CorpusStore` (register, mark processing, complete, fail, delete, get, list, flush, fail abandoned) and `CorpusSearch` (search). Each method is a whole domain step, so `op_type`, `seq_no`/`primary_term`, refresh, bulk, Chunk IDs and citation copying never leave the adapter. `ElasticCorpus` in `src/shared/elastic/` is the production adapter; `InMemoryCorpus` lets unit tests run the ingestion flow (outcomes, the status machine, the "Document deleted mid-job" paths, retry classification) without Docker. One contract suite runs against both adapters so the fake cannot drift unnoticed.

## Considered Options

- **Same interface, no port, tested only against compose ES**: half the surface to maintain, but every test of ingestion logic needs Docker, and fault injection (ES down mid-job) is hard to arrange against a real cluster.
- **Single `write(command)` / `read(query)` entry point**: the same depth as named methods, with conditional return types and weaker editor navigation.
- **Facets exposing record versions (`create`, `replace(ifVersion)`, `transition(guard)`)**: flexible, but every caller re-implements the duplicate and replace protocol, so the concurrency rules spread into `ingestion`.
- **`ingest(id, produce)` callback**: the job's happy path is one call, but the store runs foreign code while holding a claim for minutes, and errors from parsing or Azure arrive through the store.

## Consequences

- Every new store behaviour costs an adapter method, a fake method and a contract case.
- The in-memory adapter reproduces outcomes (duplicate races, replace of a `failed` Document, read-your-writes, cursor paging, the dims check) but not strict mappings, bootstrap, the delete order under a crash, or real scoring. The contract suite asserts ranking only ordinally; retrieval quality is measured by `pnpm eval` against ES.
- Every write is visible to reads when it resolves, so `register` also pays a `refresh: wait_for` (up to about 1 s per upload).
- The rule "only a `failed` Document can be replaced" lives in `shared`, below `ingestion`, because it must be decided atomically with the write.
- Hybrid search fuses BM25 and kNN in the app with one shared `rrf()`, so it does not depend on the ES license tier and both adapters rank the same way.
