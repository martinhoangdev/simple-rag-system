// Port for answer generation (ADR 0007). Retrieval builds the prompt; adapters only transport it.
export type ChatRequest = {
  system: string;
  user: string;
  // Strict structured output: grounding validates the parsed result, never free text (ADR 0008).
  jsonSchema: { name: string; schema: Record<string, unknown> };
  // No temperature: reasoning deployments such as gpt-6.1-sol may reject sampling parameters.
  // Repeatability comes from the strict schema and the citation validation (ADR 0008).
  maxOutputTokens: number;
};

export interface ChatModel {
  readonly model: string;
  // Returns the raw JSON text; the caller parses it with zod. Throws TransientError,
  // UpstreamTimeoutError or UpstreamError.
  complete(req: ChatRequest): Promise<string>;
}
