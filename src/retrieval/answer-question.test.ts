import { beforeEach, describe, expect, it } from "vitest";
import { FakeChatModel } from "../shared/ai/fake-chat-model.ts";
import { FakeEmbedder } from "../shared/ai/fake-embedder.ts";
import { chunk, documentId, newDocument, readyDocument } from "../shared/corpus/corpus-contract.ts";
import { InMemoryCorpus } from "../shared/corpus/in-memory-corpus.ts";
import { NotFoundError, UpstreamError } from "../shared/errors.ts";
import { type AnswerDeps, answerQuestion } from "./answer-question.ts";

const DIMS = 4;
const QUESTION = "What is the deductible?";
// Cosine to the QUESTION vector: on-topic 1, near 0.8, off-topic 0.
const ON_TOPIC = [1, 0, 0, 0];
const NEAR = [0.8, 0.6, 0, 0];
const OFF_TOPIC = [0, 1, 0, 0];

let corpus: InMemoryCorpus;
let embedder: FakeEmbedder;
let chatModel: FakeChatModel;

beforeEach(() => {
  corpus = new InMemoryCorpus({ dims: DIMS });
  embedder = new FakeEmbedder({ dims: DIMS, vectors: { [QUESTION]: ON_TOPIC } });
  chatModel = new FakeChatModel();
});

function deps(): AnswerDeps {
  return {
    corpus,
    embedder,
    chatModel,
    contextChunks: 8,
    minSimilarity: 0.5,
    maxOutputTokens: 1000,
  };
}

describe("answerQuestion", () => {
  it("is unanswerable with empty_corpus when the Corpus has no Chunks, without calling the model", async () => {
    const result = await answerQuestion({ question: QUESTION }, deps());

    expect(result).toEqual({
      outcome: "unanswerable",
      reason: "empty_corpus",
      message: expect.any(String),
    });
    expect(chatModel.requests).toEqual([]);
  });

  it("is unanswerable with no_relevant_chunks when the best similarity is below the threshold, without calling the model", async () => {
    await readyDocument(corpus, newDocument("travel"), [
      chunk("Pets travel free.", {}, OFF_TOPIC),
      chunk("Luggage is limited to 20 kg.", {}, [0.3, 0.95, 0, 0]),
    ]);

    const result = await answerQuestion({ question: QUESTION }, { ...deps(), minSimilarity: 0.5 });

    expect(result).toMatchObject({ outcome: "unanswerable", reason: "no_relevant_chunks" });
    expect(chatModel.requests).toEqual([]);
  });

  it("answers from the cited Chunk with its Source, sending the Chunk to the model", async () => {
    const id = await readyDocument(corpus, newDocument("policy"), [
      chunk("The deductible is EUR 150 per claim.", { pageStart: 3, pageEnd: 3 }, ON_TOPIC),
    ]);
    chatModel = new FakeChatModel([
      reply({ answerable: true, answer: "The deductible is EUR 150 [1].", sourceNumbers: [1] }),
    ]);

    const result = await answerQuestion({ question: QUESTION }, deps());

    expect(result).toEqual({
      outcome: "answered",
      answer: "The deductible is EUR 150 [1].",
      sources: [
        {
          n: 1,
          chunkId: `${id}:0`,
          documentId: id,
          filename: "policy.pdf",
          pageStart: 3,
          pageEnd: 3,
          excerpt: "The deductible is EUR 150 per claim.",
        },
      ],
    });
    expect(chatModel.requests).toHaveLength(1);
    expect(chatModel.requests[0]).toMatchObject({ maxOutputTokens: 1000 });
    expect(chatModel.requests[0]?.user).toContain("The deductible is EUR 150 per claim.");
    expect(chatModel.requests[0]?.user).toContain(QUESTION);
  });

  it("is unanswerable with unsupported_by_sources when the model finds no support", async () => {
    await readyDocument(corpus, newDocument("policy"), [
      chunk("The deductible for car insurance is EUR 150.", {}, NEAR),
    ]);
    chatModel = new FakeChatModel([reply({ answerable: false, answer: "", sourceNumbers: [] })]);

    const result = await answerQuestion({ question: QUESTION }, deps());

    expect(result).toMatchObject({ outcome: "unanswerable", reason: "unsupported_by_sources" });
  });

  it.each([
    ["cites no block", { answer: "The deductible is EUR 150.", sourceNumbers: [] }],
    [
      "cites a block it was not given",
      { answer: "The deductible is EUR 150 [2].", sourceNumbers: [2] },
    ],
    ["cites block 0", { answer: "The deductible is EUR 150 [0].", sourceNumbers: [0] }],
    [
      "has a marker missing from sourceNumbers",
      { answer: "The deductible is EUR 150 [1], payable in advance [2].", sourceNumbers: [1] },
    ],
  ])("is unanswerable with unsupported_by_sources when the answer %s", async (_label, output) => {
    await readyDocument(corpus, newDocument("policy"), [
      chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
    ]);
    chatModel = new FakeChatModel([reply({ answerable: true, ...output })]);

    const result = await answerQuestion({ question: QUESTION }, deps());

    expect(result).toMatchObject({ outcome: "unanswerable", reason: "unsupported_by_sources" });
  });

  it("keeps only cited Sources, numbered by first appearance, with the markers rewritten", async () => {
    // No term overlaps the Question, so the vector leg alone orders the blocks 1, 2, 3.
    const id = await readyDocument(corpus, newDocument("policy"), [
      chunk("Alpha clause.", {}, ON_TOPIC),
      chunk("Beta clause.", {}, NEAR),
      chunk("Gamma clause.", {}, [0.6, 0.8, 0, 0]),
    ]);
    chatModel = new FakeChatModel([
      reply({
        answerable: true,
        answer: "Gamma applies [3]. Alpha and gamma both limit it [1][3].",
        sourceNumbers: [1, 3],
      }),
    ]);

    const result = await answerQuestion({ question: QUESTION }, deps());

    expect(result).toMatchObject({
      outcome: "answered",
      answer: "Gamma applies [1]. Alpha and gamma both limit it [2][1].",
      sources: [
        { n: 1, chunkId: `${id}:2`, excerpt: "Gamma clause." },
        { n: 2, chunkId: `${id}:0`, excerpt: "Alpha clause." },
      ],
    });
    expect(result.outcome === "answered" && result.sources).toHaveLength(2);
  });

  it.each([
    [
      "partial, naming the unsupported part",
      "The deductible is EUR 150 [1]. The documents do not state a cancellation period.",
    ],
    ["conflicting, citing each value", "The deductible is EUR 150 [1] or EUR 200 [2]."],
  ])("answers when the Answer is %s", async (_label, answer) => {
    await readyDocument(corpus, newDocument("policy"), [
      chunk("Deductible: EUR 150.", {}, ON_TOPIC),
      chunk("Deductible: EUR 200.", {}, NEAR),
    ]);
    const cited = [...answer.matchAll(/\[(\d)\]/g)].map((match) => Number(match[1]));
    chatModel = new FakeChatModel([reply({ answerable: true, answer, sourceNumbers: cited })]);

    const result = await answerQuestion({ question: QUESTION }, deps());

    expect(result).toMatchObject({ outcome: "answered", answer });
  });

  describe("when the model output does not parse", () => {
    const valid = reply({ answerable: true, answer: "EUR 150 [1].", sourceNumbers: [1] });

    beforeEach(async () => {
      await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
      ]);
    });

    it.each([
      ["not JSON", "The deductible is EUR 150."],
      ["JSON of the wrong shape", JSON.stringify({ answer: "EUR 150 [1]." })],
    ])("retries once after %s and answers from the second output", async (_label, malformed) => {
      chatModel = new FakeChatModel([malformed, valid]);

      const result = await answerQuestion({ question: QUESTION }, deps());

      expect(result).toMatchObject({ outcome: "answered", answer: "EUR 150 [1]." });
      expect(chatModel.requests).toHaveLength(2);
    });

    it("raises UpstreamError when the retry is malformed too", async () => {
      chatModel = new FakeChatModel(["not json", "still not json", valid]);

      await expect(answerQuestion({ question: QUESTION }, deps())).rejects.toBeInstanceOf(
        UpstreamError,
      );
      expect(chatModel.requests).toHaveLength(2);
    });
  });

  describe("limited to chosen Documents", () => {
    it("raises NotFoundError naming every unknown Document, without calling the model", async () => {
      const known = await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
      ]);
      const unknownA = documentId("never-uploaded-a");
      const unknownB = documentId("never-uploaded-b");

      const answering = answerQuestion(
        { question: QUESTION, documentIds: [known, unknownA, unknownB] },
        deps(),
      );

      await expect(answering).rejects.toBeInstanceOf(NotFoundError);
      await expect(answering).rejects.toThrow(new RegExp(`${unknownA}.*${unknownB}`));
      expect(chatModel.requests).toEqual([]);
    });

    it("sends the model only Chunks of the chosen Documents", async () => {
      const chosen = await readyDocument(corpus, newDocument("claims"), [
        chunk("Claims are filed online.", {}, NEAR),
      ]);
      await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
      ]);
      chatModel = new FakeChatModel([
        reply({ answerable: true, answer: "Online [1].", sourceNumbers: [1] }),
      ]);

      const result = await answerQuestion({ question: QUESTION, documentIds: [chosen] }, deps());

      expect(result).toMatchObject({ outcome: "answered", sources: [{ documentId: chosen }] });
      expect(chatModel.requests[0]?.user).not.toContain("EUR 150");
    });

    it("is unanswerable with empty_corpus when the chosen Documents have no Chunks yet", async () => {
      await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
      ]);
      const queued = newDocument("still-queued");
      await corpus.registerDocument(queued);

      const result = await answerQuestion({ question: QUESTION, documentIds: [queued.id] }, deps());

      expect(result).toMatchObject({ outcome: "unanswerable", reason: "empty_corpus" });
    });
  });
});

function reply(output: { answerable: boolean; answer: string; sourceNumbers: number[] }): string {
  return JSON.stringify(output);
}
