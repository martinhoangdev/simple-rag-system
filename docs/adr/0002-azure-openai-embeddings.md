# Azure OpenAI for embeddings, computed in the app

Embeddings come from Azure OpenAI (`text-embedding-3-small`, 1536 dims) in an EU region, called by the app through the `Embedder` interface, because the documents may contain personal data from an insurance context and must stay with an EU-hosted, contract-covered provider. The app computes vectors itself rather than through an Elasticsearch inference endpoint (`semantic_text`), so the vendor stays behind one adapter, tests run with a fake embedder, and the same `Embedder` serves query-time embedding later.

## Considered Options

- **ES inference endpoint / `semantic_text`**: less app code, but ties chunking and embedding to ES and makes vendor and test control harder.
- **OpenAI direct, Voyage AI**: not pursued; Azure OpenAI keeps data residency and the data processing contract inside an Azure tenant, which is the path an insurance client is most likely to approve.
- **Self-hosted multilingual model**: no vendor dependency, but adds hosting and GPU cost the MVP does not need.

## Consequences

- Changing the model or its dimensions is a mapping change: new `chunks` index, re-embed every **Chunk**, alias swap. Each **Chunk** stores `embeddingModel` so mixed vectors can be detected.
- Authentication is an API key for the MVP; Entra ID / managed identity comes with deployment.
