import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NotFoundError, ValidationError } from "../errors.ts";
import type { ChunkInput, CorpusSearch, CorpusStore, DocumentPage, NewDocument } from "./corpus.ts";

// Small vectors keep the cases readable; both adapters take dims as configuration.
export const CONTRACT_DIMS = 4;

export type ContractAdapter = {
  corpus: CorpusStore & CorpusSearch;
  dispose(): Promise<void>;
};

export type ContractAdapterOptions = {
  dims: number;
  // Lets cases force equal or ordered timestamps; adapters default to the system clock.
  now: () => Date;
};

export type MakeContractAdapter = (options: ContractAdapterOptions) => Promise<ContractAdapter>;

// The single source of truth for CorpusStore + CorpusSearch behaviour (ADR 0006).
// Every case runs against InMemoryCorpus (unit) and ElasticCorpus (integration).
export function describeCorpusContract(name: string, makeAdapter: MakeContractAdapter): void {
  describe(`${name} satisfies the Corpus contract`, () => {
    let adapter: ContractAdapter;
    let corpus: CorpusStore & CorpusSearch;
    const clock = new TestClock();

    beforeEach(async () => {
      clock.reset();
      adapter = await makeAdapter({ dims: CONTRACT_DIMS, now: () => clock.now() });
      corpus = adapter.corpus;
    });

    afterEach(async () => {
      await adapter.dispose();
    });

    describe("registerDocument", () => {
      it("accepts new content as a queued Document that reads back unchanged", async () => {
        clock.set("2026-01-02T03:04:05.000Z");
        const input = newDocument("report");

        const result = await corpus.registerDocument(input);

        expect(result.outcome).toBe("accepted");
        expect(await corpus.getDocument(input.id)).toEqual({
          ...input,
          status: "queued",
          uploadedAt: "2026-01-02T03:04:05.000Z",
          updatedAt: "2026-01-02T03:04:05.000Z",
        });
        expect(result.document).toEqual(await corpus.getDocument(input.id));
      });

      it("returns the existing Document as a duplicate when the content is already queued", async () => {
        clock.set("2026-01-02T00:00:00.000Z");
        const original = await corpus.registerDocument(newDocument("report"));
        clock.set("2026-01-03T00:00:00.000Z");

        const again = await corpus.registerDocument(
          newDocument("report", { filename: "renamed-copy.pdf" }),
        );

        expect(again.outcome).toBe("duplicate");
        expect(again.document).toEqual(original.document);
        expect(await corpus.getDocument(original.document.id)).toEqual(original.document);
      });

      it("replaces a failed Document with a fresh queued one", async () => {
        clock.set("2026-01-02T00:00:00.000Z");
        const first = newDocument("report");
        await corpus.registerDocument(first);
        await corpus.failDocument(first.id, "parse_error");
        clock.set("2026-01-09T00:00:00.000Z");
        const reupload = newDocument("report", { filename: "report-fixed-name.pdf" });

        const result = await corpus.registerDocument(reupload);

        const expected = {
          ...reupload,
          status: "queued",
          uploadedAt: "2026-01-09T00:00:00.000Z",
          updatedAt: "2026-01-09T00:00:00.000Z",
        };
        expect(result).toEqual({ outcome: "replaced_failed", document: expected });
        expect(await corpus.getDocument(first.id)).toEqual(expected);
      });

      it("accepts exactly one of several concurrent identical uploads", async () => {
        const results = await Promise.all(
          Array.from({ length: 5 }, () => corpus.registerDocument(newDocument("report"))),
        );

        const outcomes = results.map((result) => result.outcome).sort();
        expect(outcomes).toEqual(["accepted", "duplicate", "duplicate", "duplicate", "duplicate"]);
      });
    });

    describe("completeDocument", () => {
      it("makes a processing Document ready with its counts and index time", async () => {
        const { document } = await corpus.registerDocument(newDocument("report"));
        expect(await corpus.markProcessing(document.id)).toBe("done");
        expect((await corpus.getDocument(document.id)).status).toBe("processing");
        clock.set("2026-01-05T10:00:00.000Z");

        const result = await corpus.completeDocument(
          document.id,
          [chunk("Coverage starts on the policy date."), chunk("Claims are filed online.")],
          { pageCount: 3 },
        );

        expect(result).toBe("done");
        expect(await corpus.getDocument(document.id)).toMatchObject({
          status: "ready",
          chunkCount: 2,
          pageCount: 3,
          indexedAt: "2026-01-05T10:00:00.000Z",
          updatedAt: "2026-01-05T10:00:00.000Z",
        });
      });

      it("makes Chunks searchable with positional IDs and citations copied from the Document", async () => {
        const id = await readyDocument(corpus, newDocument("policy"), [
          chunk("Coverage starts on the policy date.", { pageStart: 1, pageEnd: 1 }),
          chunk("Claims are filed online within thirty days.", { pageStart: 2, pageEnd: 3 }),
        ]);

        const hits = await corpus.search({ mode: "lexical", text: "claims filed online", k: 5 });

        expect(hits[0]).toEqual({
          chunkId: `${id}:1`,
          documentId: id,
          index: 1,
          text: "Claims are filed online within thirty days.",
          score: expect.any(Number),
          citation: { filename: "policy.pdf", format: "pdf", pageStart: 2, pageEnd: 3 },
        });
      });

      it("leaves no Chunks from an earlier attempt that produced more of them", async () => {
        const id = await readyDocument(corpus, newDocument("policy"), [
          chunk("alpha clause"),
          chunk("beta clause"),
          chunk("gamma clause"),
        ]);

        await corpus.completeDocument(id, [chunk("alpha clause")], {});

        const hits = await corpus.search({ mode: "lexical", text: "clause", k: 10 });
        expect(hits.map((hit) => hit.chunkId)).toEqual([`${id}:0`]);
        expect(await corpus.getDocument(id)).toMatchObject({ chunkCount: 1 });
      });
    });

    describe("search", () => {
      it("ranks Chunks by embedding similarity in vector mode", async () => {
        const id = await readyDocument(corpus, newDocument("policy"), [
          chunk("orthogonal", {}, [1, 0, 0, 0]),
          chunk("exact", {}, [0, 1, 0, 0]),
          chunk("close", {}, [0.2, 0.9, 0.1, 0]),
        ]);

        const hits = await corpus.search({ mode: "vector", embedding: [0, 1, 0, 0], k: 3 });

        expect(hits.map((hit) => hit.chunkId)).toEqual([`${id}:1`, `${id}:2`, `${id}:0`]);
      });

      it("matches text regardless of diacritics and case in lexical mode", async () => {
        const id = await readyDocument(corpus, newDocument("zmluva"), [
          chunk("Poistná zmluva končí uplynutím poistnej doby."),
          chunk("Škoda sa hlási online."),
        ]);

        const hits = await corpus.search({ mode: "lexical", text: "POISTNA ZMLUVA konci", k: 5 });

        expect(hits.map((hit) => hit.chunkId)).toEqual([`${id}:0`]);
      });

      it("fuses lexical and vector rankings in hybrid mode", async () => {
        const id = await readyDocument(corpus, newDocument("policy"), [
          chunk("The deductible amount is fixed.", {}, [1, 0, 0, 0]), // A
          chunk("Weather is not covered.", {}, [0, 1, 0, 0]), // B
          chunk("A deductible may apply.", {}, [0.3, 0.95, 0, 0]), // C
          chunk("Pets travel free.", {}, [0.7, 0.7, 0, 0]), // D
        ]);

        const hits = await corpus.search({
          mode: "hybrid",
          text: "deductible amount",
          embedding: [0, 1, 0, 0],
          k: 4,
        });

        // Lexical [A, C], vector [B, C, D, A]: C = 2/62, A = 1/61 + 1/64, B = 1/61, D = 1/63.
        expect(hits.map((hit) => hit.chunkId)).toEqual([
          `${id}:2`,
          `${id}:0`,
          `${id}:1`,
          `${id}:3`,
        ]);
      });
    });

    describe("search similarity", () => {
      const vectors = {
        orthogonal: [1, 0, 0, 0],
        exact: [0, 1, 0, 0],
        close: [0.2, 0.9, 0.1, 0],
      };

      it.each(["vector", "hybrid"] as const)(
        "carries the cosine similarity of the vector leg on %s hits, highest for an identical vector",
        async (mode) => {
          const id = await readyDocument(corpus, newDocument("policy"), [
            chunk("orthogonal clause", {}, vectors.orthogonal),
            chunk("exact clause", {}, vectors.exact),
            chunk("close clause", {}, vectors.close),
          ]);

          const hits = await corpus.search({
            mode,
            text: "clause",
            embedding: vectors.exact,
            k: 3,
          });

          const similarity = (index: number) =>
            hits.find((hit) => hit.chunkId === `${id}:${index}`)?.similarity ?? Number.NaN;
          expect(similarity(1)).toBeGreaterThan(similarity(2));
          expect(similarity(2)).toBeGreaterThan(similarity(0));
          // Cosine 0, not ES's (1 + cosine) / 2 = 0.5; int8 quantization makes it approximate.
          expect(similarity(0)).toBeLessThan(0.25);
        },
      );

      it("carries no similarity on lexical hits", async () => {
        await readyDocument(corpus, newDocument("policy"), [chunk("exact clause")]);

        const hits = await corpus.search({ mode: "lexical", text: "clause", k: 3 });

        expect(hits).toHaveLength(1);
        expect(hits[0]).not.toHaveProperty("similarity");
      });
    });

    describe("search filters", () => {
      const query = { mode: "hybrid", text: "clause", embedding: [1, 0, 0, 0], k: 10 } as const;
      let pdf: string;
      let md: string;
      let txt: string;

      beforeEach(async () => {
        pdf = await readyDocument(corpus, newDocument("pdf"), [chunk("pdf clause")]);
        md = await readyDocument(
          corpus,
          newDocument("md", { filename: "md.md", format: "md", mimeType: "text/markdown" }),
          [chunk("md clause", { headingPath: ["Terms", "Claims"] })],
        );
        txt = await readyDocument(
          corpus,
          newDocument("txt", { filename: "txt.txt", format: "txt", mimeType: "text/plain" }),
          [chunk("txt clause")],
        );
      });

      it("returns only Chunks of the given Documents", async () => {
        const hits = await corpus.search({ ...query, filter: { documentIds: [pdf, txt] } });

        expect(hits.map((hit) => hit.documentId).sort()).toEqual([pdf, txt].sort());
      });

      it("returns only Chunks of the given formats, with heading-path citations for Markdown", async () => {
        const hits = await corpus.search({ ...query, filter: { formats: ["md"] } });

        expect(hits).toHaveLength(1);
        expect(hits[0]).toMatchObject({
          documentId: md,
          citation: { filename: "md.md", format: "md", headingPath: ["Terms", "Claims"] },
        });
      });

      it("returns at most k hits", async () => {
        const hits = await corpus.search({ ...query, k: 2 });

        expect(hits).toHaveLength(2);
      });
    });

    describe("embedding dims", () => {
      it("rejects Chunks whose embedding length differs from the configured dims", async () => {
        const { document } = await corpus.registerDocument(newDocument("report"));
        await corpus.markProcessing(document.id);

        await expect(
          corpus.completeDocument(document.id, [chunk("short vector", {}, [1, 0, 0])], {}),
        ).rejects.toBeInstanceOf(ValidationError);
        expect((await corpus.getDocument(document.id)).status).toBe("processing");
      });

      it.each(["vector", "hybrid"] as const)(
        "rejects a %s query whose embedding length differs from the configured dims",
        async (mode) => {
          await readyDocument(corpus, newDocument("report"), [chunk("some clause")]);

          await expect(
            corpus.search({ mode, text: "clause", embedding: [1, 0, 0, 0, 0], k: 5 }),
          ).rejects.toBeInstanceOf(ValidationError);
        },
      );
    });

    describe("failDocument", () => {
      it("records the reason code and leaves the Document with no Chunks", async () => {
        clock.set("2026-01-02T00:00:00.000Z");
        const input = newDocument("report");
        await readyDocument(corpus, input, [chunk("partial clause")]);
        clock.set("2026-01-03T00:00:00.000Z");

        expect(await corpus.failDocument(input.id, "retries_exhausted")).toBe("done");

        expect(await corpus.getDocument(input.id)).toEqual({
          ...input,
          status: "failed",
          failureReason: "retries_exhausted",
          uploadedAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-03T00:00:00.000Z",
        });
        expect(await corpus.search({ mode: "lexical", text: "clause", k: 10 })).toEqual([]);
      });
    });

    describe("failAbandoned", () => {
      it("fails only processing Documents as interrupted, drops their Chunks and returns their IDs", async () => {
        const queued = newDocument("queued");
        await corpus.registerDocument(queued);
        const ready = await readyDocument(corpus, newDocument("ready"), [chunk("ready clause")]);
        const abandoned = await readyDocument(corpus, newDocument("abandoned"), [
          chunk("abandoned clause"),
        ]);
        // A retried job had written Chunks again when the process died.
        await corpus.markProcessing(abandoned);

        const ids = await corpus.failAbandoned();

        expect(ids).toEqual([abandoned]);
        expect(await corpus.getDocument(abandoned)).toMatchObject({
          status: "failed",
          failureReason: "interrupted",
        });
        expect((await corpus.getDocument(queued.id)).status).toBe("queued");
        expect((await corpus.getDocument(ready)).status).toBe("ready");
        const hits = await corpus.search({ mode: "lexical", text: "clause", k: 10 });
        expect(hits.map((hit) => hit.documentId)).toEqual([ready]);
      });
    });

    describe("listDocuments", () => {
      it("pages newest first, breaking uploadedAt ties by ascending id, with no gaps or repeats", async () => {
        clock.set("2026-01-01T00:00:00.000Z");
        await corpus.registerDocument(newDocument("a"));
        clock.set("2026-01-02T00:00:00.000Z");
        for (const seed of ["b", "c", "d", "e"]) await corpus.registerDocument(newDocument(seed));

        const pages: string[][] = [];
        let cursor: string | null = null;
        do {
          const page: DocumentPage = await corpus.listDocuments({
            limit: 2,
            ...(cursor === null ? {} : { cursor }),
          });
          pages.push(page.items.map((document) => document.filename));
          cursor = page.nextCursor;
        } while (cursor !== null && pages.length < 10);

        // sha256 prefixes: d 18ac, c 2e7d, b 3e23, e 3f79, a ca97.
        expect(pages).toEqual([["d.pdf", "c.pdf"], ["b.pdf", "e.pdf"], ["a.pdf"]]);
      });

      it.each([
        ["a limit of 0", { limit: 0 }],
        ["a limit above 200", { limit: 201 }],
        ["a malformed cursor", { limit: 10, cursor: "not-a-cursor" }],
      ])("rejects %s", async (_label, page) => {
        await expect(corpus.listDocuments(page)).rejects.toBeInstanceOf(ValidationError);
      });
    });

    describe("flush", () => {
      it("leaves an empty Corpus that accepts the same content again", async () => {
        const id = await readyDocument(corpus, newDocument("report"), [chunk("flushed clause")]);
        await corpus.registerDocument(newDocument("other"));

        await corpus.flush();

        expect(await corpus.listDocuments({ limit: 10 })).toEqual({ items: [], nextCursor: null });
        expect(await corpus.search({ mode: "lexical", text: "clause", k: 10 })).toEqual([]);
        expect((await corpus.registerDocument(newDocument("report"))).outcome).toBe("accepted");
        expect((await corpus.getDocument(id)).status).toBe("queued");
      });
    });

    describe("deleteDocuments", () => {
      it("removes the records and Chunks of known IDs and reports unknown ones", async () => {
        const kept = await readyDocument(corpus, newDocument("kept"), [chunk("kept clause")]);
        const removed = await readyDocument(corpus, newDocument("removed"), [
          chunk("removed clause"),
        ]);
        const unknown = documentId("never-uploaded");

        const result = await corpus.deleteDocuments([removed, unknown]);

        expect(result).toEqual({ deleted: [removed], notFound: [unknown] });
        await expect(corpus.getDocument(removed)).rejects.toBeInstanceOf(NotFoundError);
        const hits = await corpus.search({ mode: "lexical", text: "clause", k: 10 });
        expect(hits.map((hit) => hit.documentId)).toEqual([kept]);
      });

      it.each([
        ["no IDs", []],
        ["more than 100 IDs", Array.from({ length: 101 }, (_, i) => documentId(`doc-${i}`))],
      ])("rejects %s", async (_label, ids) => {
        await expect(corpus.deleteDocuments(ids)).rejects.toBeInstanceOf(ValidationError);
      });

      it("makes a running Ingestion job's writes report gone without recreating the Document", async () => {
        const { document } = await corpus.registerDocument(newDocument("report"));
        await corpus.deleteDocuments([document.id]);

        expect(await corpus.markProcessing(document.id)).toBe("gone");
        expect(await corpus.completeDocument(document.id, [chunk("late clause")], {})).toBe("gone");
        expect(await corpus.failDocument(document.id, "parse_error")).toBe("gone");

        await expect(corpus.getDocument(document.id)).rejects.toBeInstanceOf(NotFoundError);
        expect(await corpus.search({ mode: "lexical", text: "clause", k: 10 })).toEqual([]);
      });
    });
  });
}

export function newDocument(seed: string, overrides: Partial<NewDocument> = {}): NewDocument {
  return {
    id: documentId(seed),
    filename: `${seed}.pdf`,
    format: "pdf",
    mimeType: "application/pdf",
    sizeBytes: 1234,
    embeddingModel: "text-embedding-3-small",
    ...overrides,
  };
}

// Drives a Document through the happy path of an Ingestion job.
export async function readyDocument(
  corpus: CorpusStore,
  input: NewDocument,
  chunks: readonly ChunkInput[],
): Promise<string> {
  await corpus.registerDocument(input);
  await corpus.markProcessing(input.id);
  await corpus.completeDocument(input.id, chunks, {});
  return input.id;
}

export function chunk(
  text: string,
  overrides: Partial<ChunkInput> = {},
  embedding: readonly number[] = [1, 0, 0, 0],
): ChunkInput {
  return { text, embedding, tokenCount: text.split(/\s+/).length, ...overrides };
}

export function documentId(seed: string): string {
  return createHash("sha256").update(seed).digest("hex");
}

class TestClock {
  #current = new Date("2026-01-01T00:00:00.000Z");

  reset(): void {
    this.#current = new Date("2026-01-01T00:00:00.000Z");
  }

  set(iso: string): void {
    this.#current = new Date(iso);
  }

  now(): Date {
    return new Date(this.#current);
  }
}
