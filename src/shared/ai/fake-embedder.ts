import { createHash } from "node:crypto";
import type { Embedder } from "./embedder.ts";

// Deterministic vectors for tests: the same text always maps to the same vector, no network.
// `beforeEmbed` injects faults or side effects (throw to fail a call, delete a Document, ...).
// `vectors` pins chosen texts to chosen vectors, so a test controls their similarity.
export class FakeEmbedder implements Embedder {
  readonly model: string;
  readonly dims: number;
  readonly vectors: Map<string, readonly number[]>;
  beforeEmbed: ((texts: readonly string[]) => void | Promise<void>) | undefined;

  constructor(options: {
    dims: number;
    model?: string;
    vectors?: Readonly<Record<string, readonly number[]>>;
  }) {
    this.dims = options.dims;
    this.model = options.model ?? "fake-embedder";
    this.vectors = new Map(Object.entries(options.vectors ?? {}));
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    await this.beforeEmbed?.(texts);
    return texts.map((text) => {
      const pinned = this.vectors.get(text);
      return pinned ? [...pinned] : this.#vector(text);
    });
  }

  #vector(text: string): number[] {
    const digest = createHash("sha256").update(text).digest();
    return Array.from(
      { length: this.dims },
      (_, i) => ((digest[i % digest.length] ?? 0) + 1) / 256,
    );
  }
}
