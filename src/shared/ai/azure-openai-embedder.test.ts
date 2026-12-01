import { describe, expect, it } from "vitest";
import { TransientError, UpstreamError } from "../errors.ts";
import { AzureOpenAIEmbedder } from "./azure-openai-embedder.ts";

type Reply = (inputs: string[]) => Response;

// Fakes the network under the SDK, the boundary the adapter actually crosses.
function embedderWith(reply: Reply, overrides: { batchSize?: number; dims?: number } = {}) {
  const requests: string[][] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { input: string[] };
    requests.push(body.input);
    return reply(body.input);
  };
  const embedder = new AzureOpenAIEmbedder({
    endpoint: "https://example.openai.azure.com",
    apiKey: "test-key",
    apiVersion: "2024-10-21",
    deployment: "text-embedding-3-small",
    dims: overrides.dims ?? 3,
    batchSize: overrides.batchSize ?? 2,
    fetch,
  });
  return { embedder, requests };
}

// Vector [n, n, n] for the input "t<n>", so order is checkable.
const vectors: Reply = (inputs) =>
  json(200, {
    object: "list",
    model: "text-embedding-3-small",
    usage: { prompt_tokens: 1, total_tokens: 1 },
    data: inputs
      .map((input, index) => ({
        object: "embedding",
        index,
        embedding: Array(3).fill(Number(input.slice(1))),
      }))
      .reverse(),
  });

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("AzureOpenAIEmbedder", () => {
  it("embeds in batches and returns vectors in input order", async () => {
    const { embedder, requests } = embedderWith(vectors);

    const result = await embedder.embed(["t1", "t2", "t3"]);

    expect(result).toEqual([
      [1, 1, 1],
      [2, 2, 2],
      [3, 3, 3],
    ]);
    expect(requests).toEqual([["t1", "t2"], ["t3"]]);
  });

  it("reports the deployment as its model and the configured dims", () => {
    const { embedder } = embedderWith(vectors);
    expect({ model: embedder.model, dims: embedder.dims }).toEqual({
      model: "text-embedding-3-small",
      dims: 3,
    });
  });

  it("turns a 429 into a TransientError carrying retry-after in milliseconds", async () => {
    const { embedder } = embedderWith(() =>
      json(429, { error: { message: "slow down" } }, { "retry-after": "7" }),
    );

    const error = await embedder.embed(["t1"]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TransientError);
    expect((error as TransientError).retryAfterMs).toBe(7000);
  });

  it("turns a 5xx into a TransientError", async () => {
    const { embedder } = embedderWith(() => json(503, { error: { message: "busy" } }));
    await expect(embedder.embed(["t1"])).rejects.toBeInstanceOf(TransientError);
  });

  it("turns a network failure into a TransientError", async () => {
    const { embedder } = embedderWith(() => {
      throw new TypeError("fetch failed");
    });
    await expect(embedder.embed(["t1"])).rejects.toBeInstanceOf(TransientError);
  });

  it("refuses vectors whose length differs from the configured dims", async () => {
    const { embedder } = embedderWith(vectors, { dims: 4 });
    await expect(embedder.embed(["t1"])).rejects.toBeInstanceOf(UpstreamError);
  });

  it("returns no vectors and makes no call for no texts", async () => {
    const { embedder, requests } = embedderWith(vectors);
    expect(await embedder.embed([])).toEqual([]);
    expect(requests).toEqual([]);
  });
});
