import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryCorpus } from "../shared/corpus/in-memory-corpus.ts";
import { NotFoundError, ValidationError } from "../shared/errors.ts";
import { deleteDocument, deleteDocuments, flushCorpus } from "./delete-documents.ts";
import { InMemoryIngestionQueue } from "./in-memory-ingestion-queue.ts";
import { utf8 } from "./test-fixtures.ts";
import { uploadDocuments } from "./upload-documents.ts";

let corpus: InMemoryCorpus;
let queue: InMemoryIngestionQueue;
let tempDir: string;

beforeEach(async () => {
  corpus = new InMemoryCorpus({ dims: 3 });
  queue = new InMemoryIngestionQueue();
  tempDir = await mkdtemp(join(tmpdir(), "delete-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

async function upload(...texts: string[]): Promise<string[]> {
  const files = texts.map((text, i) => ({
    filename: `${i}.txt`,
    mimeType: "text/plain",
    bytes: utf8(text),
  }));
  const { results } = await uploadDocuments(files, { corpus, queue, embeddingModel: "m", tempDir });
  return results.map((result) => ("documentId" in result ? result.documentId : ""));
}

describe("deleteDocuments", () => {
  it("removes queued Documents with their jobs and temp files, and reports unknown IDs", async () => {
    const [a, b] = await upload("alpha", "beta");
    const unknown = "0".repeat(64);

    const result = await deleteDocuments([a ?? "", unknown], { corpus, queue });

    expect(result).toEqual({ deleted: [a], notFound: [unknown] });
    expect(queue.job(a ?? "")).toBeUndefined();
    expect(queue.job(b ?? "")).toBeDefined();
    expect(await readdir(tempDir)).toHaveLength(1);
  });

  it("deletes a processing Document but leaves its running job to find it gone", async () => {
    const [a = ""] = await upload("alpha");
    queue.setState(a, "active");
    await corpus.markProcessing(a);

    expect(await deleteDocuments([a], { corpus, queue })).toEqual({ deleted: [a], notFound: [] });
    expect(queue.job(a)?.state).toBe("active");
  });

  it("refuses an empty ID list or more than 100 IDs before touching the queue", async () => {
    const [a = ""] = await upload("alpha");
    await expect(deleteDocuments([], { corpus, queue })).rejects.toBeInstanceOf(ValidationError);
    const tooMany = [a, ...Array.from({ length: 100 }, (_, i) => String(i).padStart(64, "0"))];
    await expect(deleteDocuments(tooMany, { corpus, queue })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(queue.job(a)).toBeDefined();
  });
});

describe("deleteDocument", () => {
  it("throws NotFoundError for an unknown ID", async () => {
    await expect(deleteDocument("0".repeat(64), { corpus, queue })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("flushCorpus", () => {
  it("leaves no Documents, no pending jobs and no temp files", async () => {
    const [a = "", b = ""] = await upload("alpha", "beta");

    await flushCorpus({ corpus, queue, tempDir });

    expect((await corpus.listDocuments({ limit: 10 })).items).toEqual([]);
    expect([queue.job(a), queue.job(b)]).toEqual([undefined, undefined]);
    expect(await readdir(tempDir)).toEqual([]);
  });
});
