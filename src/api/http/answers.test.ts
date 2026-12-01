import { describe, expect, it } from "vitest";
import type { AnswerInput } from "../../retrieval/answer-question.ts";
import {
  NotFoundError,
  TransientError,
  UpstreamError,
  UpstreamTimeoutError,
} from "../../shared/errors.ts";
import type { AnswerResponse } from "../../shared/schemas/answer.ts";
import { errorBodySchema } from "../../shared/schemas/error.ts";
import type { AnswerServices } from "./answer-services.ts";
import { createApp } from "./app.ts";
import type { DocumentServices } from "./document-services.ts";

const unusedDocuments = new Proxy({} as DocumentServices, {
  get: () => () => Promise.reject(new Error("document services are not used here")),
});

const answered: AnswerResponse = {
  outcome: "answered",
  answer: "The deductible is EUR 150 [1].",
  sources: [
    {
      n: 1,
      chunkId: `${"a".repeat(64)}:0`,
      documentId: "a".repeat(64),
      filename: "policy.pdf",
      pageStart: 3,
      pageEnd: 3,
      excerpt: "The deductible is EUR 150 per claim.",
    },
  ],
};

// The fake service records what the route passed and answers with a scripted result.
function appAnswering(result: () => Promise<AnswerResponse>) {
  const received: AnswerInput[] = [];
  const answers: AnswerServices = {
    answer: async (input) => {
      received.push(input);
      return result();
    },
  };
  return { app: createApp(unusedDocuments, answers), received };
}

function post(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

describe("POST /api/answers", () => {
  it("answers 200 with the service result and passes the trimmed Question on", async () => {
    const { app, received } = appAnswering(async () => answered);

    const response = await app.request(
      "/api/answers",
      post({ question: "  What is the deductible?  ", documentIds: ["a".repeat(64)] }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(answered);
    expect(received).toEqual([
      { question: "What is the deductible?", documentIds: ["a".repeat(64)] },
    ]);
  });

  it.each([
    ["no question", { documentIds: ["a".repeat(64)] }],
    ["a blank question", { question: "   " }],
    ["a question over 2000 characters", { question: "x".repeat(2001) }],
    ["an empty documentIds list", { question: "Deductible?", documentIds: [] }],
    [
      "more than 100 documentIds",
      { question: "Deductible?", documentIds: Array.from({ length: 101 }, (_, i) => `${i}`) },
    ],
  ])("answers 400 for %s, without calling the service", async (_label, body) => {
    const { app, received } = appAnswering(async () => answered);

    const response = await app.request("/api/answers", post(body));

    expect(response.status).toBe(400);
    expect(errorBodySchema.parse(await response.json()).error.code).toBe("validation_error");
    expect(received).toEqual([]);
  });

  it.each([
    [new NotFoundError("Documents not found: abc"), 404, "not_found"],
    [new UpstreamError("chat model returned malformed output twice"), 502, "upstream_error"],
    [new TransientError("Azure OpenAI answered 429"), 503, "transient"],
    [new UpstreamTimeoutError("Azure OpenAI did not answer within 30 s"), 504, "upstream_timeout"],
  ])("maps %s to %i with the error envelope", async (error, status, code) => {
    const { app } = appAnswering(() => Promise.reject(error));

    const response = await app.request("/api/answers", post({ question: "Deductible?" }));

    expect(response.status).toBe(status);
    const body = errorBodySchema.parse(await response.json());
    expect(body.error.code).toBe(code);
  });
});
