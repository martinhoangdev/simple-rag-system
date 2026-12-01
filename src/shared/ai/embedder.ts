// Port for embedding text (ADR 0002). Ingestion embeds Chunks; retrieval will embed queries.
export interface Embedder {
  // Stored on every Chunk so vectors from different models can be told apart.
  readonly model: string;
  readonly dims: number;
  // One vector per text, in input order. Throws TransientError when a retry may succeed.
  embed(texts: readonly string[]): Promise<number[][]>;
}
