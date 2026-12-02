// Log fields for one Search or Answer: counts, similarity and durations only, never text.
export class SearchTrace {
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
