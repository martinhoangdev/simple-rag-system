import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryCorpus } from "../shared/corpus/in-memory-corpus.ts";
import { ValidationError } from "../shared/errors.ts";
import { InMemoryIngestionQueue } from "./in-memory-ingestion-queue.ts";
import { utf8 } from "./test-fixtures.ts";
import { type UploadDeps, uploadDocuments } from "./upload-documents.ts";

let deps: UploadDeps & { corpus: InMemoryCorpus; queue: InMemoryIngestionQueue };

beforeEach(async () => {
  deps = {
    corpus: new InMemoryCorpus({ dims: 3 }),
    queue: new InMemoryIngestionQueue(),
    embeddingModel: "test-model",
    tempDir: await mkdtemp(join(tmpdir(), "upload-test-")),
  };
});

afterEach(async () => {
  await rm(deps.tempDir, { recursive: true, force: true });
});

function txt(filename: string, text: string) {
  return { filename, mimeType: "text/plain", bytes: utf8(text) };
}

function md(filename: string, text: string) {
  return { filename, mimeType: "text/markdown", bytes: utf8(text) };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("uploadDocuments", () => {
  it("registers new content as a queued Document and enqueues its job with the bytes on disk", async () => {
    const { results } = await uploadDocuments([txt("a.txt", "alpha")], deps);

    const id = sha256("alpha");
    expect(results).toEqual([{ filename: "a.txt", outcome: "accepted", documentId: id }]);
    expect(await deps.corpus.getDocument(id)).toMatchObject({
      filename: "a.txt",
      format: "txt",
      mimeType: "text/plain",
      sizeBytes: 5,
      embeddingModel: "test-model",
      status: "queued",
    });
    const job = deps.queue.job(id);
    expect(job?.data).toMatchObject({ documentId: id, filename: "a.txt", format: "txt" });
    expect(await readFile(job?.data.tempPath ?? "", "utf8")).toBe("alpha");
  });

  it("rejects files that break the limits without storing anything", async () => {
    const { results } = await uploadDocuments(
      [{ filename: "a.docx", mimeType: "application/octet-stream", bytes: utf8("x") }],
      deps,
    );

    expect(results).toEqual([
      { filename: "a.docx", outcome: "rejected", error: { code: "unsupported_format" } },
    ]);
    expect((await deps.corpus.listDocuments({ limit: 10 })).items).toEqual([]);
    expect(await readdir(deps.tempDir)).toEqual([]);
  });

  it("refuses an empty request and more than 10 files", async () => {
    await expect(uploadDocuments([], deps)).rejects.toBeInstanceOf(ValidationError);
    const eleven = Array.from({ length: 11 }, (_, i) => txt(`${i}.txt`, `${i}`));
    await expect(uploadDocuments(eleven, deps)).rejects.toBeInstanceOf(ValidationError);
  });

  it("reports a ready Document as a duplicate and keeps no temp file", async () => {
    const id = sha256("alpha");
    await uploadDocuments([txt("a.txt", "alpha")], deps);
    const first = deps.queue.job(id);
    await deps.queue.remove(id);
    await rm(first?.data.tempPath ?? "");
    await deps.corpus.completeDocument(id, [], {});

    const { results } = await uploadDocuments([txt("copy.txt", "alpha")], deps);

    expect(results).toEqual([{ filename: "copy.txt", outcome: "duplicate", documentId: id }]);
    expect(deps.queue.job(id)).toBeUndefined();
    expect(await readdir(deps.tempDir)).toEqual([]);
  });

  it("heals a queued Document that lost its job by enqueueing the new upload", async () => {
    const id = sha256("alpha");
    await uploadDocuments([txt("a.txt", "alpha")], deps);
    const lost = await deps.queue.remove(id);
    await rm(lost?.tempPath ?? "");

    const { results } = await uploadDocuments([txt("again.txt", "alpha")], deps);

    expect(results[0]?.outcome).toBe("duplicate");
    const job = deps.queue.job(id);
    expect(await readFile(job?.data.tempPath ?? "", "utf8")).toBe("alpha");
  });

  it("keeps only the existing job's temp file when a queued Document still has its job", async () => {
    const id = sha256("alpha");
    await uploadDocuments([txt("a.txt", "alpha")], deps);

    await uploadDocuments([txt("again.txt", "alpha")], deps);

    expect(await readdir(deps.tempDir)).toHaveLength(1);
    expect(deps.queue.job(id)?.data.filename).toBe("a.txt");
  });

  it("replaces a failed Document and its failed job with a fresh queued one", async () => {
    const id = sha256("alpha");
    await uploadDocuments([txt("a.txt", "alpha")], deps);
    deps.queue.setState(id, "failed");
    await deps.corpus.failDocument(id, "parse_error");

    const { results } = await uploadDocuments([txt("fixed.txt", "alpha")], deps);

    expect(results).toEqual([
      { filename: "fixed.txt", outcome: "replaced_failed", documentId: id },
    ]);
    expect(deps.queue.job(id)).toMatchObject({ state: "waiting", data: { filename: "fixed.txt" } });
    expect((await deps.corpus.getDocument(id)).status).toBe("queued");
  });

  it("replaces a failed Document whose job is still finishing once the job settles", async () => {
    const id = sha256("alpha");
    await uploadDocuments([txt("a.txt", "alpha")], deps);
    deps.queue.setState(id, "active");
    await deps.corpus.failDocument(id, "parse_error");
    setTimeout(() => deps.queue.setState(id, "failed"), 30);

    const { results } = await uploadDocuments([txt("fixed.txt", "alpha")], deps);

    expect(results[0]?.outcome).toBe("replaced_failed");
    expect(deps.queue.job(id)).toMatchObject({ state: "waiting", data: { filename: "fixed.txt" } });
  });

  it("reports each file of a mixed batch on its own", async () => {
    const { results } = await uploadDocuments(
      [txt("a.txt", "alpha"), txt("b.pdf", "beta"), txt("c.txt", "alpha")],
      deps,
    );

    expect(results.map((result) => result.outcome)).toEqual(["accepted", "rejected", "duplicate"]);
  });

  it("rejects an empty txt in a mixed batch without storing or queuing it", async () => {
    const { results } = await uploadDocuments(
      [txt("empty.txt", ""), md("notes.md", "notes")],
      deps,
    );

    expect(results).toEqual([
      { filename: "empty.txt", outcome: "rejected", error: { code: "empty_file" } },
      { filename: "notes.md", outcome: "accepted", documentId: sha256("notes") },
    ]);
    expect(await deps.corpus.getDocument(sha256("notes"))).toMatchObject({
      filename: "notes.md",
      status: "queued",
    });
    expect(
      (await deps.corpus.listDocuments({ limit: 10 })).items.map((document) => document.id),
    ).toEqual([sha256("notes")]);
    expect(deps.queue.job(sha256(""))).toBeUndefined();
    expect(await readdir(deps.tempDir)).toHaveLength(1);
  });

  it("accepts whitespace-only txt content for the worker to reject", async () => {
    const { results } = await uploadDocuments([txt("whitespace.txt", " \n\t")], deps);
    const id = sha256(" \n\t");

    expect(results).toEqual([{ filename: "whitespace.txt", outcome: "accepted", documentId: id }]);
    expect(await deps.corpus.getDocument(id)).toMatchObject({ status: "queued", sizeBytes: 3 });
    expect(deps.queue.job(id)).toBeDefined();
  });
});
