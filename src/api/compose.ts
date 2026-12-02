import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import type { Logger } from "pino";
import { BullMqIngestionQueue, type RedisConnection } from "../ingestion/bullmq-ingestion-queue.ts";
import type { ChangeControl, ProcedureCatalog } from "../procedure-change/ports.ts";
import { AzureOpenAIChatModel } from "../shared/ai/azure-openai-chat-model.ts";
import { AzureOpenAIEmbedder } from "../shared/ai/azure-openai-embedder.ts";
import { createElasticClient } from "../shared/elastic/client.ts";
import { ElasticCorpus } from "../shared/elastic/elastic-corpus.ts";
import type { Env, ProceduresEnv } from "../shared/env.ts";
import { PgChangeControl } from "../shared/postgres/pg-change-control.ts";
import { PgProcedureCatalog } from "../shared/postgres/pg-procedure-catalog.ts";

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

export type ProcedurePorts = {
  catalog: ProcedureCatalog;
  changeControl: ChangeControl;
  close(): Promise<void>;
};

// The pg-procedures MCP server's ports over the demo database, as mcp_agent. Typing the adapters
// as the procedure-change ports here is where the compiler checks that they fit.
export async function openProcedurePorts(env: ProceduresEnv): Promise<ProcedurePorts> {
  const pool = new pg.Pool({
    connectionString: env.PROCEDURES_PG_URL,
    max: 2,
    // Above the 10 s the change_control functions allow themselves, so theirs fires first.
    statement_timeout: 15_000,
    application_name: "pg-procedures-mcp",
  });
  // Fail at startup on a wrong URL or password, not on the agent's first tool call.
  try {
    await pool.query("SELECT 1");
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    catalog: new PgProcedureCatalog(pool),
    changeControl: new PgChangeControl(pool),
    close: () => pool.end(),
  };
}
