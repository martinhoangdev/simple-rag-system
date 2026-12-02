import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";
import { BullMqIngestionQueue, type RedisConnection } from "../ingestion/bullmq-ingestion-queue.ts";
import { AzureOpenAIChatModel } from "../shared/ai/azure-openai-chat-model.ts";
import { AzureOpenAIEmbedder } from "../shared/ai/azure-openai-embedder.ts";
import { createElasticClient } from "../shared/elastic/client.ts";
import { ElasticCorpus } from "../shared/elastic/elastic-corpus.ts";
import type { Env } from "../shared/env.ts";

// The composition root (ADR 0006): the only place that builds concrete adapters.

export const UPLOAD_TEMP_DIR = join(tmpdir(), "simple-rag-uploads");

export function redisOf(env: Env): RedisConnection {
  return { url: env.REDIS_URL, password: env.REDIS_PASSWORD };
}

export function createEmbedder(env: Env): AzureOpenAIEmbedder {
  return new AzureOpenAIEmbedder({
    endpoint: env.AZURE_OPENAI_ENDPOINT,
    apiKey: env.AZURE_OPENAI_API_KEY,
    apiVersion: env.AZURE_OPENAI_API_VERSION,
    deployment: env.AZURE_OPENAI_EMBEDDING_DEPLOYMENT,
    dims: env.EMBEDDING_DIMS,
    batchSize: env.EMBEDDING_BATCH_SIZE,
  });
}

export function createChatModel(env: Env): AzureOpenAIChatModel {
  return new AzureOpenAIChatModel({
    endpoint: env.AZURE_OPENAI_ENDPOINT,
    apiKey: env.AZURE_OPENAI_API_KEY,
    apiVersion: env.AZURE_OPENAI_API_VERSION,
    deployment: env.AZURE_OPENAI_CHAT_DEPLOYMENT,
  });
}

export type OpenCorpus = { corpus: ElasticCorpus; close(): Promise<void> };

// For processes that only read the Corpus (the MCP server): no Redis, no queue.
export async function openCorpus(env: Env): Promise<OpenCorpus> {
  const client = createElasticClient(env);
  const corpus = await ElasticCorpus.open({ client, namespace: "", dims: env.EMBEDDING_DIMS });
  return { corpus, close: () => client.close() };
}

export type Infrastructure = {
  corpus: ElasticCorpus;
  queue: BullMqIngestionQueue;
  close(): Promise<void>;
};

// Opening the corpus bootstraps the indices and fails fast on an EMBEDDING_DIMS mismatch.
export async function openInfrastructure(env: Env, logger: Logger): Promise<Infrastructure> {
  const client = createElasticClient(env);
  const corpus = await ElasticCorpus.open({ client, namespace: "", dims: env.EMBEDDING_DIMS });
  const queue = new BullMqIngestionQueue(redisOf(env));
  logger.debug("infrastructure open");
  return {
    corpus,
    queue,
    close: async () => {
      await queue.close();
      await client.close();
    },
  };
}
