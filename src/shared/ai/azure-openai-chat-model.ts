import { APIConnectionTimeoutError, AzureOpenAI } from "openai";
import { z } from "zod";
import { UpstreamError, UpstreamTimeoutError } from "../errors.ts";
import { toAppError } from "./azure-openai-errors.ts";
import type { ChatModel, ChatRequest } from "./chat-model.ts";

export type AzureOpenAIChatModelOptions = {
  endpoint: string;
  apiKey: string;
  apiVersion: string;
  deployment: string;
  // Tests shorten it; production uses DEFAULT_TIMEOUT_MS.
  timeoutMs?: number;
  // Tests replace the network; production uses the global fetch.
  fetch?: typeof globalThis.fetch;
};

// A user waits on this call; past this, a 504 tells them more than a spinner does.
const DEFAULT_TIMEOUT_MS = 30_000;

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          refusal: z.string().nullish(),
        }),
      }),
    )
    .min(1),
});

// The only code that calls the Azure OpenAI chat API (ADR 0007).
export class AzureOpenAIChatModel implements ChatModel {
  readonly model: string;
  readonly #client: AzureOpenAI;

  constructor(options: AzureOpenAIChatModelOptions) {
    this.model = options.deployment;
    this.#client = new AzureOpenAI({
      endpoint: options.endpoint,
      apiKey: options.apiKey,
      apiVersion: options.apiVersion,
      deployment: options.deployment,
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      // The retrieval service owns its single retry; SDK retries would stack on the user's wait.
      maxRetries: 0,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async complete(req: ChatRequest): Promise<string> {
    let raw: unknown;
    try {
      raw = await this.#create(req);
    } catch (error) {
      // Checked first: the SDK's timeout error is also a connection error, which means transient.
      if (error instanceof APIConnectionTimeoutError) {
        throw new UpstreamTimeoutError("Azure OpenAI did not answer in time", { cause: error });
      }
      throw toAppError(error);
    }

    const parsed = completionSchema.safeParse(raw);
    const content = parsed.success ? parsed.data.choices[0]?.message.content : undefined;
    // A refusal arrives as null content with `refusal` set; it is unusable either way.
    if (!content) throw new UpstreamError("Azure OpenAI returned no answer content");
    return content;
  }

  #create(req: ChatRequest) {
    return this.#client.chat.completions.create({
      model: this.model,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: req.user },
      ],
      max_completion_tokens: req.maxOutputTokens,
      response_format: {
        type: "json_schema",
        json_schema: { name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: true },
      },
    });
  }
}
