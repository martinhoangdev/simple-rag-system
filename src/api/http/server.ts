import { serve } from "@hono/node-server";
import { startIngestionWorker } from "../../ingestion/bullmq-ingestion-queue.ts";
import { processIngestionJob } from "../../ingestion/process-ingestion-job.ts";
import { parseEnv } from "../../shared/env.ts";
import { createLogger } from "../../shared/logger.ts";
import {
  createChatModel,
  createEmbedder,
  openInfrastructure,
  redisOf,
  UPLOAD_TEMP_DIR,
} from "../compose.ts";
import { createAnswerServices } from "./answer-services.ts";
import { createApp } from "./app.ts";
import { createDocumentServices } from "./document-services.ts";

// API process: HTTP routes plus the in-process ingestion worker (ADR 0001).
const env = parseEnv(process.env);
const logger = createLogger(env.LOG_LEVEL);

try {
  const { corpus, queue, close } = await openInfrastructure(env, logger);
  const embedder = createEmbedder(env);

  // Before the worker starts: anything still `processing` belongs to a previous process.
  const abandoned = await corpus.failAbandoned();
  if (abandoned.length > 0)
    logger.warn({ documentIds: abandoned }, "marked abandoned documents failed");

  const worker = startIngestionWorker({
    redis: redisOf(env),
    concurrency: env.INGESTION_CONCURRENCY,
    logger,
    process: (job, attempt) =>
      processIngestionJob(job, attempt, {
        corpus,
        embedder,
        logger,
        chunkOptions: {
          sizeTokens: env.CHUNK_SIZE_TOKENS,
          overlapTokens: env.CHUNK_OVERLAP_TOKENS,
        },
      }),
  });

  const app = createApp(
    createDocumentServices({
      corpus,
      queue,
      embeddingModel: embedder.model,
      tempDir: UPLOAD_TEMP_DIR,
    }),
    createAnswerServices({
      corpus,
      embedder,
      chatModel: createChatModel(env),
      contextChunks: env.ANSWER_CONTEXT_CHUNKS,
      minSimilarity: env.ANSWER_MIN_SIMILARITY,
      maxOutputTokens: env.ANSWER_MAX_OUTPUT_TOKENS,
      logger,
    }),
  );
  const server = serve({ fetch: app.fetch, port: env.PORT, hostname: "127.0.0.1" }, (info) => {
    logger.info({ port: info.port }, "api listening");
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    server.close();
    await worker.close();
    await close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
} catch (error) {
  logger.fatal({ error: error instanceof Error ? error.message : String(error) }, "startup failed");
  process.exit(1);
}
