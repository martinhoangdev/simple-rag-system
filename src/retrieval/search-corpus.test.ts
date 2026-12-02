import { beforeEach, describe, expect, it } from "vitest";
import { FakeEmbedder } from "../shared/ai/fake-embedder.ts";
import { chunk, documentId, newDocument, readyDocument } from "../shared/corpus/corpus-contract.ts";
import { InMemoryCorpus } from "../shared/corpus/in-memory-corpus.ts";
import { NotFoundError } from "../shared/errors.ts";
import { type SearchDeps, searchCorpus } from "./search-corpus.ts";

const DIMS = 4;
const TEXT = "What is the deductible?";
// Cosine to the TEXT vector: on-topic 1, near 0.8, off-topic 0.
const ON_TOPIC = [1, 0, 0, 0];
const NEAR = [0.8, 0.6, 0, 0];
const OFF_TOPIC = [0, 1, 0, 0];

let corpus: InMemoryCorpus;
let embedder: FakeEmbedder;

beforeEach(() => {
  corpus = new InMemoryCorpus({ dims: DIMS });
  embedder = new FakeEmbedder({ dims: DIMS, vectors: { [TEXT]: ON_TOPIC } });
});

function deps(): SearchDeps {
  return { corpus, embedder, minSimilarity: 0.5 };
}

describe("searchCorpus", () => {
  it("finds none with empty_corpus when the Corpus has no Chunks", async () => {
    const result = await searchCorpus({ text: TEXT, k: 8 }, deps());

    expect(result).toEqual({ outcome: "none", reason: "empty_corpus" });
  });

  it("finds none with no_relevant_chunks when the best similarity is below the threshold", async () => {
    await readyDocument(corpus, newDocument("travel"), [
      chunk("Pets travel free.", {}, OFF_TOPIC),
      chunk("Luggage is limited to 20 kg.", {}, [0.3, 0.95, 0, 0]),
    ]);

    const result = await searchCorpus({ text: TEXT, k: 8 }, deps());

    expect(result).toEqual({ outcome: "none", reason: "no_relevant_chunks" });
  });

  it("finds the k most relevant Chunks in rank order", async () => {
    // No term overlaps TEXT, so the vector leg alone orders them alpha, beta, gamma.
    const id = await readyDocument(corpus, newDocument("policy"), [
      chunk("Gamma clause.", {}, [0.6, 0.8, 0, 0]),
      chunk("Alpha clause.", { pageStart: 3, pageEnd: 3 }, ON_TOPIC),
      chunk("Beta clause.", {}, NEAR),
    ]);

    const result = await searchCorpus({ text: TEXT, k: 2 }, deps());

    expect(result).toMatchObject({
      outcome: "found",
      hits: [
        {
          chunkId: `${id}:1`,
          documentId: id,
          text: "Alpha clause.",
          similarity: 1,
          citation: { filename: "policy.pdf", format: "pdf", pageStart: 3, pageEnd: 3 },
        },
        { chunkId: `${id}:2`, text: "Beta clause." },
      ],
    });
    expect(result.outcome === "found" && result.hits).toHaveLength(2);
  });

  describe("limited to a Scope", () => {
    it("finds only Chunks of the chosen Documents", async () => {
      const chosen = await readyDocument(corpus, newDocument("claims"), [
        chunk("Claims are filed online.", {}, NEAR),
      ]);
      await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
      ]);

      const result = await searchCorpus({ text: TEXT, documentIds: [chosen], k: 8 }, deps());

      expect(result).toMatchObject({
        outcome: "found",
        hits: [{ documentId: chosen, text: "Claims are filed online." }],
      });
      expect(result.outcome === "found" && result.hits).toHaveLength(1);
    });

    it("raises NotFoundError carrying every unknown Document", async () => {
      const known = await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
      ]);
      const unknownA = documentId("never-uploaded-a");
      const unknownB = documentId("never-uploaded-b");

      const searching = searchCorpus(
        { text: TEXT, documentIds: [known, unknownA, unknownB, unknownA], k: 8 },
        deps(),
      );

      await expect(searching).rejects.toBeInstanceOf(NotFoundError);
      await expect(searching).rejects.toMatchObject({ documentIds: [unknownA, unknownB] });
    });

    it("finds none with empty_corpus when the chosen Documents have no Chunks yet", async () => {
      await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
      ]);
      const queued = newDocument("still-queued");
      await corpus.registerDocument(queued);

      const result = await searchCorpus({ text: TEXT, documentIds: [queued.id], k: 8 }, deps());

      expect(result).toEqual({ outcome: "none", reason: "empty_corpus" });
    });
  });
});
