import { createElasticClient } from "../../shared/elastic/client.ts";
import { ensureCorpusIndices } from "../../shared/elastic/elastic-corpus.ts";
import { parseElasticEnv, parseEnv } from "../../shared/env.ts";

// `pnpm es:setup`: idempotently creates the indices and aliases, as API startup does.
const env = parseEnv(process.env);
const client = createElasticClient(parseElasticEnv(process.env));
try {
  await ensureCorpusIndices(client, "", env.EMBEDDING_DIMS);
  console.log("Elasticsearch indices ready");
} finally {
  await client.close();
}
