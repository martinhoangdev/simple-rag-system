import { describe, expect, it } from "vitest";
import { TransientError, UpstreamError, UpstreamTimeoutError } from "../errors.ts";
import { AzureOpenAIChatModel } from "./azure-openai-chat-model.ts";
import type { ChatRequest } from "./chat-model.ts";

type Reply = (init: RequestInit | undefined) => Response | Promise<Response>;

// Fakes the network under the SDK, the boundary the adapter actually crosses.
function chatModelWith(reply: Reply, overrides: { timeoutMs?: number } = {}) {
  const bodies: unknown[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return reply(init);
  };
  const chatModel = new AzureOpenAIChatModel({
    endpoint: "https://example.openai.azure.com",
    apiKey: "test-key",
    apiVersion: "2024-10-21",
    deployment: "gpt-test",
    fetch,
    ...overrides,
  });
  return { chatModel, bodies };
}

const request: ChatRequest = {
  system: "Answer only from the blocks.",
  user: '<source n="1">EUR 150</source>\n\nQuestion: Deductible?',
  jsonSchema: { name: "grounded_answer", schema: { type: "object" } },
  maxOutputTokens: 1000,
};

function completion(message: Record<string, unknown>, finishReason = "stop"): Response {
  return json(200, {
    id: "chatcmpl-1",
    object: "chat.completion",
    created: 0,
    model: "gpt-test",
    choices: [
      { index: 0, finish_reason: finishReason, message: { role: "assistant", ...message } },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("AzureOpenAIChatModel", () => {
  it("sends the prompt with a strict JSON schema and returns the raw content", async () => {
    const content = '{"answerable":true,"answer":"EUR 150 [1].","sourceNumbers":[1]}';
    const { chatModel, bodies } = chatModelWith(() => completion({ content }));

    const raw = await chatModel.complete(request);

    expect(raw).toBe(content);
    expect(chatModel.model).toBe("gpt-test");
    expect(bodies).toEqual([
      expect.objectContaining({
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.user },
        ],
        max_completion_tokens: 1000,
        response_format: {
          type: "json_schema",
          json_schema: { name: "grounded_answer", schema: { type: "object" }, strict: true },
        },
      }),
    ]);
    // Reasoning deployments such as gpt-6.1-sol may reject sampling parameters; the default applies.
    expect(bodies[0]).not.toHaveProperty("temperature");
  });

  it("turns a 429 into a TransientError carrying retry-after in milliseconds", async () => {
    const { chatModel } = chatModelWith(() =>
      json(429, { error: { message: "slow down" } }, { "retry-after": "7" }),
    );

    const error = await chatModel.complete(request).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TransientError);
    expect((error as TransientError).retryAfterMs).toBe(7000);
  });

  it.each([
    ["a 5xx", () => json(503, { error: { message: "busy" } })],
    [
      "a network failure",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("turns %s into a TransientError", async (_label, reply) => {
    const { chatModel } = chatModelWith(reply);
    await expect(chatModel.complete(request)).rejects.toBeInstanceOf(TransientError);
  });

  it("turns a call that outlasts the timeout into an UpstreamTimeoutError", async () => {
    const { chatModel } = chatModelWith(
      (init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
      { timeoutMs: 20 },
    );

    await expect(chatModel.complete(request)).rejects.toBeInstanceOf(UpstreamTimeoutError);
  });

  it.each([
    ["a refusal", () => completion({ content: null, refusal: "I can't help with that." })],
    [
      "a content-filter rejection",
      () => json(400, { error: { code: "content_filter", message: "filtered" } }),
    ],
  ])("turns %s into an UpstreamError", async (_label, reply) => {
    const { chatModel } = chatModelWith(reply);
    await expect(chatModel.complete(request)).rejects.toBeInstanceOf(UpstreamError);
  });
});
