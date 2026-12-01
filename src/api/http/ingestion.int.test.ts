import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Worker } from "bullmq";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BullMqIngestionQueue,
  type RedisConnection,
  startIngestionWorker,
} from "../../ingestion/bullmq-ingestion-queue.ts";
import { processIngestionJob } from "../../ingestion/process-ingestion-job.ts";
import { makeImageOnlyPdf, makePdf } from "../../ingestion/test-fixtures.ts";
import { FakeEmbedder } from "../../shared/ai/fake-embedder.ts";
import { createElasticClient } from "../../shared/elastic/client.ts";
import { deleteCorpusIndices, ElasticCorpus } from "../../shared/elastic/elastic-corpus.ts";
import { parseElasticEnv, parseRedisEnv } from "../../shared/env.ts";
import { TransientError } from "../../shared/errors.ts";
import type { Document } from "../../shared/schemas/document.ts";
import { createApp } from "./app.ts";
import { createDocumentServices } from "./document-services.ts";

// Full path through HTTP, BullMQ on the compose Redis and ElasticCorpus on the compose ES, with a
// FakeEmbedder. Every test gets its own index namespace and queue prefix.
process.loadEnvFile();
const client = createElasticClient(parseElasticEnv(process.env));
const redisEnv = parseRedisEnv(process.env);
const DIMS = 4;

let namespace: string;
let redis: RedisConnection;
let tempDir: string;
let corpus: ElasticCorpus;
let queue: BullMqIngestionQueue;
let worker: Worker;
let embedder: FakeEmbedder;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  namespace = `test-${randomUUID()}-`;
  redis = { url: redisEnv.REDIS_URL, password: redisEnv.REDIS_PASSWORD, prefix: namespace };
  tempDir = await mkdtemp(join(tmpdir(), "ingestion-int-"));
  corpus = await ElasticCorpus.open({ client, namespace, dims: DIMS });
  queue = new BullMqIngestionQueue(redis);
  embedder = new FakeEmbedder({ dims: DIMS });
  worker = startIngestionWorker({
    redis,
    concurrency: 2,
    process: (job, attempt) =>
      processIngestionJob(job, attempt, {
        corpus,
        embedder,
        chunkOptions: { sizeTokens: 100, overlapTokens: 15 },
      }),
  });
  app = createApp(
    createDocumentServices({ corpus, queue, embeddingModel: embedder.model, tempDir }),
    { answer: () => Promise.reject(new Error("answering is not used here")) },
  );
});

afterEach(async () => {
  await worker.close();
  await queue.obliterate();
  await queue.close();
  await deleteCorpusIndices(client, namespace);
  await rm(tempDir, { recursive: true, force: true });
});

afterAll(async () => {
  await client.close();
});

type FileSpec = { name: string; type: string; bytes: Uint8Array<ArrayBuffer> | string };

async function upload(...files: FileSpec[]) {
  const form = new FormData();
  for (const file of files)
    form.append("files", new File([file.bytes], file.name, { type: file.type }));
  const response = await app.request("/api/documents", { method: "POST", body: form });
  expect(response.status).toBe(202);
  return ((await response.json()) as { results: { outcome: string; documentId?: string }[] })
    .results;
}

async function getDocument(id: string): Promise<Document | undefined> {
  const response = await app.request(`/api/documents/${id}`);
  return response.status === 404 ? undefined : ((await response.json()) as Document);
}

async function settle(id: string, timeoutMs = 20_000): Promise<Document> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const document = await getDocument(id);
    if (document && (document.status === "ready" || document.status === "failed")) return document;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Document ${id} did not settle`);
}

function idOf(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

const markdown = "# Policy\n## Claims\nReport water damage within 30 days.";
const text = "Glass breakage is covered without deductible.";

describe("ingestion end to end", () => {
  it("ingests PDF, Markdown and text uploads into searchable, cited Chunks", async () => {
    const pdf = await makePdf(["Theft of a bicycle is covered.", "Earthquakes are excluded."]);

    const results = await upload(
      { name: "terms.pdf", type: "application/pdf", bytes: pdf },
      { name: "claims.md", type: "text/markdown", bytes: markdown },
      { name: "glass.txt", type: "text/plain", bytes: text },
    );

    expect(results.map((r) => r.outcome)).toEqual(["accepted", "accepted", "accepted"]);
    expect(await settle(idOf(pdf))).toMatchObject({ status: "ready", pageCount: 2 });
    expect(await settle(idOf(markdown))).toMatchObject({ status: "ready", chunkCount: 1 });
    expect(await settle(idOf(text))).toMatchObject({ status: "ready", chunkCount: 1 });

    const [earthquake] = await corpus.search({ mode: "lexical", text: "earthquakes", k: 1 });
    expect(earthquake?.citation).toMatchObject({ filename: "terms.pdf", pageStart: 1, pageEnd: 2 });
    const [water] = await corpus.search({ mode: "lexical", text: "water damage", k: 1 });
    expect(water?.citation).toMatchObject({
      filename: "claims.md",
      headingPath: ["Policy", "Claims"],
    });
  });

  it("fails a scanned PDF as no_text_layer, and a re-upload replaces the failed Document", async () => {
    const scan = await makeImageOnlyPdf();
    await upload({ name: "scan.pdf", type: "application/pdf", bytes: scan });
    const failed = await settle(idOf(scan));
    expect(failed).toMatchObject({ status: "failed", failureReason: "no_text_layer" });

    const [again] = await upload({ name: "scan-again.pdf", type: "application/pdf", bytes: scan });

    expect(again?.outcome).toBe("replaced_failed");
    // The failed BullMQ job was removed, so a new job ran and failed the fresh record again.
    const refailed = await settle(idOf(scan));
    expect(refailed).toMatchObject({ filename: "scan-again.pdf", status: "failed" });
  });

  it("retries a transient embedding error and then indexes the Document", async () => {
    let calls = 0;
    embedder.beforeEmbed = () => {
      calls += 1;
      if (calls === 1) throw new TransientError("429", { retryAfterMs: 100 });
    };

    await upload({ name: "glass.txt", type: "text/plain", bytes: text });

    expect(await settle(idOf(text))).toMatchObject({ status: "ready" });
    expect(calls).toBe(2);
  });

  it("answers duplicate for identical bytes, also when two uploads race", async () => {
    const outcomes = (
      await Promise.all([
        upload({ name: "a.txt", type: "text/plain", bytes: text }),
        upload({ name: "b.txt", type: "text/plain", bytes: text }),
      ])
    ).flat();

    expect(outcomes.map((r) => r.outcome).sort()).toEqual(["accepted", "duplicate"]);
    await settle(idOf(text));
    const [later] = await upload({ name: "c.txt", type: "text/plain", bytes: text });
    expect(later?.outcome).toBe("duplicate");
  });

  it("lists Documents in pages", async () => {
    await upload(
      { name: "1.txt", type: "text/plain", bytes: "one" },
      { name: "2.txt", type: "text/plain", bytes: "two" },
      { name: "3.txt", type: "text/plain", bytes: "three" },
    );

    const first = (await (await app.request("/api/documents?limit=2")).json()) as {
      items: Document[];
      nextCursor: string;
    };
    const second = (await (
      await app.request(`/api/documents?limit=2&cursor=${first.nextCursor}`)
    ).json()) as { items: Document[]; nextCursor: string | null };

    expect(first.items).toHaveLength(2);
    expect(second).toMatchObject({ nextCursor: null });
    const names = [...first.items, ...second.items].map((d) => d.filename).sort();
    expect(names).toEqual(["1.txt", "2.txt", "3.txt"]);
  });

  it("deletes single and bulk, leaving no Chunks behind", async () => {
    await upload(
      { name: "glass.txt", type: "text/plain", bytes: text },
      { name: "claims.md", type: "text/markdown", bytes: markdown },
    );
    await settle(idOf(text));
    await settle(idOf(markdown));

    expect((await app.request(`/api/documents/${idOf(text)}`, { method: "DELETE" })).status).toBe(
      204,
    );
    const bulk = await app.request("/api/documents/bulk-delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [idOf(markdown), idOf(text)] }),
    });

    expect(await bulk.json()).toEqual({ deleted: [idOf(markdown)], notFound: [idOf(text)] });
    expect(await corpus.search({ mode: "lexical", text: "glass water", k: 10 })).toEqual([]);
  });

  it("deletes a Document while it is processing, and the job writes no Chunks", async () => {
    let release: () => void = () => {};
    const embedding = new Promise<void>((resolve) => {
      embedder.beforeEmbed = () => {
        resolve();
        return new Promise<void>((unblock) => {
          release = unblock;
        });
      };
    });
    await upload({ name: "glass.txt", type: "text/plain", bytes: text });
    await embedding;
    const jobEnded = new Promise((resolve) => {
      worker.once("completed", (_job, outcome) => resolve(outcome));
    });

    expect((await app.request(`/api/documents/${idOf(text)}`, { method: "DELETE" })).status).toBe(
      204,
    );
    release();

    expect(await jobEnded).toBe("gone");
    expect(await getDocument(idOf(text))).toBeUndefined();
    expect(await corpus.search({ mode: "lexical", text: "glass", k: 10 })).toEqual([]);
  });

  it("flushes every Document, Chunk and pending job", async () => {
    await upload({ name: "glass.txt", type: "text/plain", bytes: text });
    await settle(idOf(text));
    await worker.pause();
    await upload({ name: "claims.md", type: "text/markdown", bytes: markdown });

    const response = await app.request("/api/documents", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "flush" }),
    });

    expect(response.status).toBe(204);
    expect(await (await app.request("/api/documents")).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await queue.remove(idOf(markdown))).toBeUndefined();
    expect(await corpus.search({ mode: "lexical", text: "glass", k: 10 })).toEqual([]);
  });
});
