import { APIConnectionError, APIError, AzureOpenAI } from "openai";
import { z } from "zod";
import { TransientError, UpstreamError } from "../errors.ts";
import type { Embedder } from "./embedder.ts";

export type AzureOpenAIEmbedderOptions = {
  endpoint: string;
  apiKey: string;
  apiVersion: string;
  deployment: string;
  dims: number;
  batchSize: number;
  // Tests replace the network; production uses the global fetch.
  fetch?: typeof globalThis.fetch;
};

const embeddingsResponseSchema = z.object({
  data: z.array(
    z.object({ index: z.number().int().nonnegative(), embedding: z.array(z.number()) }),
  ),
});

// The only code that imports the openai package (ADR 0002).
export class AzureOpenAIEmbedder implements Embedder {
  readonly model: string;
  readonly dims: number;
  readonly #client: AzureOpenAI;
  readonly #batchSize: number;

  constructor(options: AzureOpenAIEmbedderOptions) {
    this.model = options.deployment;
    this.dims = options.dims;
    this.#batchSize = options.batchSize;
    this.#client = new AzureOpenAI({
      endpoint: options.endpoint,
      apiKey: options.apiKey,
      apiVersion: options.apiVersion,
      deployment: options.deployment,
      // BullMQ owns retries and backoff; SDK retries would multiply them.
      maxRetries: 0,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += this.#batchSize) {
      vectors.push(...(await this.#embedBatch(texts.slice(start, start + this.#batchSize))));
    }
    return vectors;
  }

  async #embedBatch(input: string[]): Promise<number[][]> {
    let raw: unknown;
    try {
      raw = await this.#client.embeddings.create({
        model: this.model,
        input,
        dimensions: this.dims,
        encoding_format: "float",
      });
    } catch (error) {
      throw toAppError(error);
    }

    const parsed = embeddingsResponseSchema.safeParse(raw);
    if (!parsed.success || parsed.data.data.length !== input.length) {
      throw new UpstreamError("Azure OpenAI returned a malformed embeddings response");
    }
    const ordered = [...parsed.data.data].sort((a, b) => a.index - b.index);
    if (ordered.some((item) => item.embedding.length !== this.dims)) {
      throw new UpstreamError(`Azure OpenAI returned vectors that are not ${this.dims} long`);
    }
    return ordered.map((item) => item.embedding);
  }
}

// Messages name the status only: SDK messages can echo request details.
function toAppError(error: unknown): Error {
  if (error instanceof APIConnectionError) {
    return new TransientError("Azure OpenAI unreachable", { cause: error });
  }
  if (error instanceof APIError && error.status !== undefined) {
    if (error.status === 429 || error.status >= 500) {
      const retryAfterMs = retryAfterOf(error.headers);
      return new TransientError(`Azure OpenAI answered ${error.status}`, {
        cause: error,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      });
    }
    return new UpstreamError(`Azure OpenAI answered ${error.status}`, { cause: error });
  }
  return error instanceof Error ? error : new UpstreamError("Azure OpenAI call failed");
}

function retryAfterOf(headers: Headers | undefined): number | undefined {
  const ms = Number(headers?.get("retry-after-ms"));
  if (Number.isFinite(ms) && ms > 0) return ms;
  const value = headers?.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
