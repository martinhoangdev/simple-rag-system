import { createHash } from "node:crypto";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeEmbedder } from "../shared/ai/fake-embedder.ts";
import { InMemoryCorpus } from "../shared/corpus/in-memory-corpus.ts";
import { TransientError } from "../shared/errors.ts";
import type { DocumentFormat } from "../shared/schemas/document.ts";
import type { IngestionJobData } from "./ingestion-queue.ts";
import { type ProcessDeps, processIngestionJob } from "./process-ingestion-job.ts";
import { writeTempFile } from "./temp-files.ts";
import { makeImageOnlyPdf, makePdf, utf8 } from "./test-fixtures.ts";

const notFinal = { finalAttempt: false };
const final = { finalAttempt: true };

let tempDir: string;
let corpus: InMemoryCorpus;
let embedder: FakeEmbedder;
let deps: ProcessDeps;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "process-test-"));
  corpus = new InMemoryCorpus({ dims: 3 });
  embedder = new FakeEmbedder({ dims: 3 });
  deps = { corpus, embedder, chunkOptions: { sizeTokens: 50, overlapTokens: 10 } };
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

// Registers the Document and writes its temp file, as an upload would.
async function queued(
  bytes: Uint8Array,
  format: DocumentFormat,
  filename = `file.${format}`,
): Promise<IngestionJobData> {
  const documentId = createHash("sha256").update(bytes).digest("hex");
  const mimeType = format === "pdf" ? "application/pdf" : "text/plain";
  await corpus.registerDocument({
    id: documentId,
    filename,
    format,
    mimeType,
    sizeBytes: bytes.byteLength,
    embeddingModel: embedder.model,
  });
  return { documentId, tempPath: await writeTempFile(tempDir, bytes), filename, mimeType, format };
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

describe("processIngestionJob", () => {
  it("indexes a text Document as ready and searchable, then deletes its temp file", async () => {
    const job = await queued(utf8("Flood damage is covered up to the limit."), "txt");

    expect(await processIngestionJob(job, notFinal, deps)).toBe("ready");

    expect(await corpus.getDocument(job.documentId)).toMatchObject({
      status: "ready",
      chunkCount: 1,
    });
    const hits = await corpus.search({ mode: "lexical", text: "flood", k: 5 });
    expect(hits.map((hit) => hit.citation.filename)).toEqual(["file.txt"]);
    expect(await exists(job.tempPath)).toBe(false);
  });

  it("records the page count of a PDF and cites pages on its Chunks", async () => {
    const job = await queued(await makePdf(["Theft is covered.", "Floods are excluded."]), "pdf");

    await processIngestionJob(job, notFinal, deps);

    expect(await corpus.getDocument(job.documentId)).toMatchObject({
      status: "ready",
      pageCount: 2,
    });
    const [hit] = await corpus.search({ mode: "lexical", text: "floods", k: 1 });
    expect(hit?.citation).toMatchObject({ pageStart: 1, pageEnd: 2 });
  });

  it("records the heading path of Markdown Chunks", async () => {
    const job = await queued(utf8("# Policy\n## Claims\nCall the hotline."), "md");

    await processIngestionJob(job, notFinal, deps);

    const [hit] = await corpus.search({ mode: "lexical", text: "hotline", k: 1 });
    expect(hit?.citation.headingPath).toEqual(["Policy", "Claims"]);
  });

  it("fails an unreadable Document at once, even with attempts left", async () => {
    const job = await queued(await makeImageOnlyPdf(), "pdf");

    expect(await processIngestionJob(job, notFinal, deps)).toBe("failed");

    expect(await corpus.getDocument(job.documentId)).toMatchObject({
      status: "failed",
      failureReason: "no_text_layer",
    });
    expect(await exists(job.tempPath)).toBe(false);
  });

  it("rethrows a transient error with attempts left and keeps the temp file for the retry", async () => {
    const job = await queued(utf8("Some text."), "txt");
    embedder.beforeEmbed = () => {
      throw new TransientError("429");
    };

    await expect(processIngestionJob(job, notFinal, deps)).rejects.toBeInstanceOf(TransientError);

    expect((await corpus.getDocument(job.documentId)).status).toBe("processing");
    expect(await exists(job.tempPath)).toBe(true);
  });

  it("fails the Document as retries_exhausted when the last attempt errors", async () => {
    const job = await queued(utf8("Some text."), "txt");
    embedder.beforeEmbed = () => {
      throw new TransientError("503");
    };

    expect(await processIngestionJob(job, final, deps)).toBe("failed");

    expect(await corpus.getDocument(job.documentId)).toMatchObject({
      status: "failed",
      failureReason: "retries_exhausted",
    });
    expect(await exists(job.tempPath)).toBe(false);
  });

  it("stops without recreating a Document deleted before the job ran", async () => {
    const job = await queued(utf8("Some text."), "txt");
    await corpus.deleteDocuments([job.documentId]);

    expect(await processIngestionJob(job, notFinal, deps)).toBe("gone");

    await expect(corpus.getDocument(job.documentId)).rejects.toThrow();
    expect(await exists(job.tempPath)).toBe(false);
  });

  it("leaves no Chunks when the Document is deleted while embedding", async () => {
    const job = await queued(utf8("Deleted mid-flight."), "txt");
    embedder.beforeEmbed = async () => {
      await corpus.deleteDocuments([job.documentId]);
    };

    expect(await processIngestionJob(job, notFinal, deps)).toBe("gone");

    expect(await corpus.search({ mode: "lexical", text: "deleted", k: 5 })).toEqual([]);
  });
});
