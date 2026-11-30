import { randomUUID } from "node:crypto";
import { afterAll } from "vitest";
import { describeCorpusContract } from "../corpus/corpus-contract.ts";
import { parseElasticEnv } from "../env.ts";
import { createElasticClient } from "./client.ts";
import { deleteCorpusIndices, ElasticCorpus } from "./elastic-corpus.ts";

// Credentials come from .env (compose ES); the test never prints them.
process.loadEnvFile();
const client = createElasticClient(parseElasticEnv(process.env));

afterAll(async () => {
  await client.close();
});

describeCorpusContract("ElasticCorpus", async ({ dims, now }) => {
  // A unique namespace per test keeps cases isolated and leaves the real aliases untouched.
  const namespace = `test-${randomUUID()}-`;
  const corpus = await ElasticCorpus.open({ client, namespace, dims, now });
  return { corpus, dispose: () => deleteCorpusIndices(client, namespace) };
});
