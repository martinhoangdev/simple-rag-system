import type { Logger } from "pino";
import type { ChatModel } from "../shared/ai/chat-model.ts";
import type { Embedder } from "../shared/ai/embedder.ts";
import type { CorpusSearch, CorpusStore, SearchHit } from "../shared/corpus/corpus.ts";
import { NotFoundError, UpstreamError } from "../shared/errors.ts";
import type { AnswerResponse, Source, UnanswerableReason } from "../shared/schemas/answer.ts";
import {
  ANSWER_JSON_SCHEMA,
  buildAnswerPrompt,
  type ModelOutput,
  modelOutputSchema,
  PROMPT_VERSION,
} from "./answer-prompt.ts";

export type AnswerDeps = {
  corpus: CorpusStore & CorpusSearch;
  embedder: Embedder;
  chatModel: ChatModel;
  contextChunks: number;
  minSimilarity: number;
  maxOutputTokens: number;
  logger?: Logger;
};

export type AnswerInput = { question: string; documentIds?: readonly string[] };

const MESSAGES: Record<UnanswerableReason, string> = {
  empty_corpus: "There are no indexed documents to answer from.",
  no_relevant_chunks: "The documents do not contain information to answer this question.",
  unsupported_by_sources: "The documents do not support an answer to this question.",
};

export async function answerQuestion(
  input: AnswerInput,
  deps: AnswerDeps,
): Promise<AnswerResponse> {
  const trace = new AnswerTrace();
  try {
    const result = await answer(input, deps, trace);
    // Counts, codes and durations only: the Question, Chunks, prompt and Answer stay out of logs.
    deps.logger?.info(
      {
        outcome: result.outcome,
        ...(result.outcome === "unanswerable" ? { reason: result.reason } : {}),
        ...trace.fields(),
        promptVersion: PROMPT_VERSION,
        model: deps.chatModel.model,
      },
      "question answered",
    );
    return result;
  } catch (error) {
    deps.logger?.warn(
      { error: error instanceof Error ? error.name : "unknown", ...trace.fields() },
      "question failed",
    );
    throw error;
  }
}

async function answer(
  input: AnswerInput,
  deps: AnswerDeps,
  trace: AnswerTrace,
): Promise<AnswerResponse> {
  if (input.documentIds) await assertDocumentsExist(input.documentIds, deps.corpus);
  const [embedding = []] = await trace.time("embed", () => deps.embedder.embed([input.question]));
  const hits = await trace.time("search", () =>
    deps.corpus.search({
      mode: "hybrid",
      text: input.question,
      embedding,
      k: deps.contextChunks,
      ...(input.documentIds ? { filter: { documentIds: input.documentIds } } : {}),
    }),
  );
  trace.hits = hits.length;
  // kNN always returns the nearest Chunks when any exist, so no hits means no Chunks to search.
  if (hits.length === 0) return unanswerable("empty_corpus");
  // Gate on cosine, not on the rank-based RRF score, which is high even for noise (ADR 0008).
  const best = Math.max(...hits.map((hit) => hit.similarity ?? Number.NEGATIVE_INFINITY));
  trace.bestSimilarity = best;
  if (best < deps.minSimilarity) return unanswerable("no_relevant_chunks");

  const output = await trace.time("model", () => generate(input.question, hits, deps));
  if (!output.answerable || !citesOnlyGivenBlocks(output, hits.length)) {
    return unanswerable("unsupported_by_sources");
  }
  return renumber(output, hits);
}

class AnswerTrace {
  readonly #started = performance.now();
  readonly #durations: Record<string, number> = {};
  hits: number | undefined;
  bestSimilarity: number | undefined;

  async time<T>(step: string, run: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try {
      return await run();
    } finally {
      this.#durations[`${step}Ms`] = Math.round(performance.now() - started);
    }
  }

  fields(): Record<string, number> {
    return {
      ...(this.hits === undefined ? {} : { hits: this.hits }),
      ...(this.bestSimilarity === undefined || !Number.isFinite(this.bestSimilarity)
        ? {}
        : { bestSimilarity: this.bestSimilarity }),
      ...this.#durations,
      totalMs: Math.round(performance.now() - this.#started),
    };
  }
}

// Block numbers mean nothing to the reader: Sources are numbered 1..m in the order the Answer
// first cites them, and uncited blocks are dropped.
function renumber(output: ModelOutput, hits: readonly SearchHit[]): AnswerResponse {
  const markers = [...output.answer.matchAll(MARKER)].map((match) => Number(match[1]));
  const order = [...new Set([...markers, ...output.sourceNumbers])];
  const newNumber = new Map(order.map((block, i) => [block, i + 1]));
  const answer = output.answer.replace(MARKER, (_, block: string) => {
    return `[${newNumber.get(Number(block))}]`;
  });
  const sources = order.flatMap((block, i) => {
    const hit = hits[block - 1];
    return hit ? [toSource(hit, i + 1)] : [];
  });
  return { outcome: "answered", answer, sources };
}

// Documents that are not ready pass: they have no Chunks, so they add nothing to the search.
async function assertDocumentsExist(ids: readonly string[], corpus: CorpusStore): Promise<void> {
  const unique = [...new Set(ids)];
  const found = await Promise.all(
    unique.map((id) =>
      corpus.getDocument(id).then(
        () => true,
        (error: unknown) => {
          if (error instanceof NotFoundError) return false;
          throw error;
        },
      ),
    ),
  );
  const unknown = unique.filter((_, i) => !found[i]);
  if (unknown.length > 0) throw new NotFoundError(`Documents not found: ${unknown.join(", ")}`);
}

// Strict-schema output should always parse; when it does not, one more call usually fixes it.
const MODEL_ATTEMPTS = 2;

async function generate(
  question: string,
  hits: readonly SearchHit[],
  deps: AnswerDeps,
): Promise<ModelOutput> {
  const request = {
    ...buildAnswerPrompt(question, hits),
    jsonSchema: ANSWER_JSON_SCHEMA,
    maxOutputTokens: deps.maxOutputTokens,
  };
  for (let attempt = 1; attempt <= MODEL_ATTEMPTS; attempt++) {
    const output = parseOutput(await deps.chatModel.complete(request));
    if (output) return output;
  }
  throw new UpstreamError(`${deps.chatModel.model} returned malformed output twice`);
}

function parseOutput(raw: string): ModelOutput | undefined {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const result = modelOutputSchema.safeParse(json);
  return result.success ? result.data : undefined;
}

const MARKER = /\[(\d+)\]/g;

// Checks that citations exist, not that each claim is true to its Source (ADR 0008).
function citesOnlyGivenBlocks(output: ModelOutput, blockCount: number): boolean {
  const cited = new Set(output.sourceNumbers);
  const inRange = (n: number) => n >= 1 && n <= blockCount;
  const markers = [...output.answer.matchAll(MARKER)].map((match) => Number(match[1]));
  return cited.size > 0 && [...cited].every(inRange) && markers.every((n) => cited.has(n));
}

const EXCERPT_CHARS = 300;

function toSource(hit: SearchHit, n: number): Source {
  const { filename, pageStart, pageEnd, headingPath } = hit.citation;
  return {
    n,
    chunkId: hit.chunkId,
    documentId: hit.documentId,
    filename,
    ...(pageStart === undefined ? {} : { pageStart }),
    ...(pageEnd === undefined ? {} : { pageEnd }),
    ...(headingPath === undefined ? {} : { headingPath }),
    excerpt: hit.text.slice(0, EXCERPT_CHARS),
  };
}

function unanswerable(reason: UnanswerableReason): AnswerResponse {
  return { outcome: "unanswerable", reason, message: MESSAGES[reason] };
}
