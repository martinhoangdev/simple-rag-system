import { createHash } from "node:crypto";
import type { Embedder } from "./embedder.ts";

// Deterministic vectors for tests: the same text always maps to the same vector, no network.
// `beforeEmbed` injects faults or side effects (throw to fail a call, delete a Document, ...).
export class FakeEmbedder implements Embedder {
  readonly model: string;
  readonly dims: number;
  beforeEmbed: ((texts: readonly string[]) => void | Promise<void>) | undefined;

  constructor(options: { dims: number; model?: string }) {
    this.dims = options.dims;
    this.model = options.model ?? "fake-embedder";
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    await this.beforeEmbed?.(texts);
    return texts.map((text) => this.#vector(text));
  }

  #vector(text: string): number[] {
    const digest = createHash("sha256").update(text).digest();
    return Array.from(
      { length: this.dims },
      (_, i) => ((digest[i % digest.length] ?? 0) + 1) / 256,
    );
  }
}
