import { type ConnectionOptions, type Job, Queue, UnrecoverableError, Worker } from "bullmq";
import type { Logger } from "pino";
import { TransientError } from "../shared/errors.ts";
import {
  type IngestionJobData,
  type IngestionQueue,
  ingestionJobDataSchema,
} from "./ingestion-queue.ts";
import type { JobOutcome } from "./process-ingestion-job.ts";

// ADR 0001: one BullMQ queue, worker in the API process. Settings below are the spec's.
export const INGESTION_QUEUE = "ingestion";
const ATTEMPTS = 3;
const BASE_BACKOFF_MS = 2_000;
const KEEP_FAILED_SECONDS = 7 * 24 * 60 * 60;

export type RedisConnection = { url: string; password: string; prefix?: string };

function connectionOf(redis: RedisConnection): ConnectionOptions {
  // null: BullMQ's blocking commands must wait for Redis indefinitely rather than throw.
  return { url: redis.url, password: redis.password, maxRetriesPerRequest: null };
}

function prefixOf(redis: RedisConnection): { prefix?: string } {
  return redis.prefix === undefined ? {} : { prefix: redis.prefix };
}

export class BullMqIngestionQueue implements IngestionQueue {
  readonly #queue: Queue<IngestionJobData>;

  constructor(redis: RedisConnection) {
    this.#queue = new Queue<IngestionJobData>(INGESTION_QUEUE, {
      connection: connectionOf(redis),
      ...prefixOf(redis),
      defaultJobOptions: {
        attempts: ATTEMPTS,
        backoff: { type: "transient" },
        removeOnComplete: true,
        removeOnFail: { age: KEEP_FAILED_SECONDS },
      },
    });
  }

  async enqueue(job: IngestionJobData): Promise<"added" | "exists"> {
    await this.#queue.add(INGESTION_QUEUE, job, { jobId: job.documentId });
    // BullMQ silently keeps an existing job under the same ID; the stored temp path tells which won.
    const stored = await this.#queue.getJob(job.documentId);
    return stored?.data.tempPath === job.tempPath ? "added" : "exists";
  }

  async remove(documentId: string): Promise<IngestionJobData | undefined> {
    const job = await this.#queue.getJob(documentId);
    if (!job || (await job.getState()) === "active") return undefined;
    try {
      await job.remove();
    } catch {
      // It became active between the check and the removal: the running job finds it gone.
      return undefined;
    }
    return ingestionJobDataSchema.parse(job.data);
  }

  async obliterate(): Promise<void> {
    // obliterate pauses the queue and leaves it paused; the worker must keep taking new uploads.
    await this.#queue.obliterate({ force: true });
    await this.#queue.resume();
  }

  async close(): Promise<void> {
    await this.#queue.close();
  }
}

export type IngestionWorkerOptions = {
  redis: RedisConnection;
  concurrency: number;
  process: (job: IngestionJobData, attempt: { finalAttempt: boolean }) => Promise<JobOutcome>;
  logger?: Logger;
};

export function startIngestionWorker(options: IngestionWorkerOptions): Worker<IngestionJobData> {
  const worker = new Worker<IngestionJobData>(
    INGESTION_QUEUE,
    async (job: Job<IngestionJobData>) => {
      const data = ingestionJobDataSchema.parse(job.data);
      const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const outcome = await options.process(data, { finalAttempt });
      // Keeps the job in BullMQ's failed set (7 days) without another attempt.
      if (outcome === "failed") throw new UnrecoverableError("document failed");
      return outcome;
    },
    {
      connection: connectionOf(options.redis),
      ...prefixOf(options.redis),
      concurrency: options.concurrency,
      // A stalled job is failed by the startup sweep and re-uploaded, never rerun (ADR 0001).
      maxStalledCount: 0,
      settings: { backoffStrategy: transientBackoff },
    },
  );
  worker.on("error", (error) =>
    options.logger?.error({ error: error.name }, "ingestion worker error"),
  );
  return worker;
}

// Exponential, but never sooner than the vendor's retry-after.
export function transientBackoff(attemptsMade: number, _type?: string, error?: Error): number {
  const exponential = BASE_BACKOFF_MS * 2 ** Math.max(0, attemptsMade - 1);
  const retryAfter = error instanceof TransientError ? (error.retryAfterMs ?? 0) : 0;
  return Math.max(exponential, retryAfter);
}
