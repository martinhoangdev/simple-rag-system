import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryIngestionQueue } from "../../ingestion/in-memory-ingestion-queue.ts";
import { InMemoryCorpus } from "../../shared/corpus/in-memory-corpus.ts";
import { errorBodySchema } from "../../shared/schemas/error.ts";
import type { AnswerServices } from "./answer-services.ts";
import { createApp } from "./app.ts";
import { createDocumentServices, type DocumentServices } from "./document-services.ts";

let tempDir: string;
let services: DocumentServices;
let app: ReturnType<typeof createApp>;

let tick = 0;

// Answering has its own route tests (answers.test.ts).
const noAnswers: AnswerServices = {
  answer: () => Promise.reject(new Error("answering is not used here")),
};

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "app-test-"));
  services = createDocumentServices({
    // Each upload gets a later timestamp, so "newest first" is unambiguous.
    corpus: new InMemoryCorpus({
      dims: 3,
      now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
    }),
    queue: new InMemoryIngestionQueue(),
    embeddingModel: "m",
    tempDir,
  });
  app = createApp(services, noAnswers);
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function form(...files: { name: string; type: string; text: string }[]): FormData {
  const data = new FormData();
  for (const file of files)
    data.append("files", new File([file.text], file.name, { type: file.type }));
  return data;
}

const alpha = { name: "a.txt", type: "text/plain", text: "alpha" };
const alphaId = createHash("sha256").update("alpha").digest("hex");

async function upload(...files: { name: string; type: string; text: string }[]): Promise<Response> {
  return app.request("/api/documents", { method: "POST", body: form(...files) });
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

describe("POST /api/documents", () => {
  it("answers 202 with one result per file", async () => {
    const response = await upload(alpha, { name: "b.docx", type: "application/msword", text: "x" });

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      results: [
        { filename: "a.txt", outcome: "accepted", documentId: alphaId },
        { filename: "b.docx", outcome: "rejected", error: { code: "unsupported_format" } },
      ],
    });
  });

  it("answers 202 with empty_file while accepting the non-empty file in the batch", async () => {
    const response = await upload(
      { name: "empty.txt", type: "text/plain", text: "" },
      { name: "notes.md", type: "text/markdown", text: "# Notes" },
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      results: [
        { filename: "empty.txt", outcome: "rejected", error: { code: "empty_file" } },
        {
          filename: "notes.md",
          outcome: "accepted",
          documentId: createHash("sha256").update("# Notes").digest("hex"),
        },
      ],
    });
  });

  it("answers 400 with the error envelope when no file is sent", async () => {
    const response = await app.request("/api/documents", { method: "POST", body: new FormData() });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "validation_error", message: expect.any(String) },
    });
  });

  it("answers 400 for more than 10 files", async () => {
    const files = Array.from({ length: 11 }, (_, i) => ({
      ...alpha,
      name: `${i}.txt`,
      text: `${i}`,
    }));
    expect((await upload(...files)).status).toBe(400);
  });
});

describe("GET /api/documents", () => {
  it("lists Documents newest first with a cursor to the next page", async () => {
    await upload(alpha);
    await upload({ ...alpha, name: "b.txt", text: "beta" });

    const first = await app.request("/api/documents?limit=1");
    const page = (await first.json()) as { items: { filename: string }[]; nextCursor: string };
    const second = await app.request(`/api/documents?limit=1&cursor=${page.nextCursor}`);

    expect(first.status).toBe(200);
    expect(page.items.map((d) => d.filename)).toEqual(["b.txt"]);
    expect(await second.json()).toMatchObject({ items: [{ filename: "a.txt" }], nextCursor: null });
  });

  it.each(["0", "201", "abc"])("answers 400 for limit=%s", async (limit) => {
    expect((await app.request(`/api/documents?limit=${limit}`)).status).toBe(400);
  });
});

describe("GET /api/documents/:id", () => {
  it("returns the Document", async () => {
    await upload(alpha);
    const response = await app.request(`/api/documents/${alphaId}`);
    expect(await response.json()).toMatchObject({ id: alphaId, status: "queued" });
  });

  it("answers 404 with the error envelope for an unknown ID", async () => {
    const response = await app.request(`/api/documents/${"0".repeat(64)}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
  });
});

describe("DELETE /api/documents/:id", () => {
  it("answers 204, then 404 once the Document is gone", async () => {
    await upload(alpha);
    expect((await app.request(`/api/documents/${alphaId}`, { method: "DELETE" })).status).toBe(204);
    expect((await app.request(`/api/documents/${alphaId}`, { method: "DELETE" })).status).toBe(404);
  });
});

describe("POST /api/documents/bulk-delete", () => {
  it("reports deleted and unknown IDs", async () => {
    await upload(alpha);
    const unknown = "0".repeat(64);

    const response = await app.request(
      "/api/documents/bulk-delete",
      json("POST", { ids: [alphaId, unknown] }),
    );

    expect(await response.json()).toEqual({ deleted: [alphaId], notFound: [unknown] });
  });

  it.each([{ ids: [] }, { ids: "x" }, {}])("answers 400 for %j", async (body) => {
    expect((await app.request("/api/documents/bulk-delete", json("POST", body))).status).toBe(400);
  });

  it("answers 400 for malformed JSON", async () => {
    const response = await app.request("/api/documents/bulk-delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(response.status).toBe(400);
  });
});

describe("DELETE /api/documents", () => {
  it("flushes with the confirm body and answers 204", async () => {
    await upload(alpha);

    const response = await app.request("/api/documents", json("DELETE", { confirm: "flush" }));

    expect(response.status).toBe(204);
    expect(await (await app.request("/api/documents")).json()).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("refuses to flush without the confirm body", async () => {
    await upload(alpha);
    expect((await app.request("/api/documents", json("DELETE", {}))).status).toBe(400);
    expect((await app.request(`/api/documents/${alphaId}`)).status).toBe(200);
  });
});

describe("errors", () => {
  it("hides unexpected errors behind a generic 500", async () => {
    const failing = createApp(
      {
        ...services,
        list: async () => {
          throw new Error("secret detail from ES");
        },
      },
      noAnswers,
    );

    const response = await failing.request("/api/documents");

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "Internal error" },
    });
  });

  // The web client parses error bodies with this schema; drift would turn every error into
  // "unexpected_response" in the browser.
  it.each([
    ["an unknown route", "/api/nope", {}],
    ["invalid input", "/api/documents?limit=0", {}],
    ["a missing Document", `/api/documents/${"f".repeat(64)}`, {}],
    [
      "a malformed JSON body",
      "/api/documents/bulk-delete",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{" },
    ],
  ])("answers %s with the shared error body", async (_case, path, init) => {
    const response = await app.request(path, init);

    expect(response.ok).toBe(false);
    expect(errorBodySchema.safeParse(await response.json()).success).toBe(true);
  });
});
