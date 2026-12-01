import type { SearchHit } from "./corpus.ts";

// Reciprocal Rank Fusion (Cormack et al., 2009): score = sum over rankings of 1 / (k + rank).
// Rank-based, so BM25 and cosine scores never need to be on the same scale. Lives in the app,
// not ES, so it works on any license tier and both adapters fuse identically (ADR 0006).
export const RRF_K = 60;

export type Fused = { id: string; score: number };

export function rrf(rankings: readonly (readonly string[])[], k: number = RRF_K): Fused[] {
  const scores = new Map<string, number>();
  for (const ranking of rankings) {
    ranking.forEach((id, position) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + position + 1));
    });
  }
  return [...scores]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// Each retriever contributes this many candidates, so a Chunk ranked modestly by one retriever
// can still win on fusion. The exact value is a retrieval-quality knob for `pnpm eval`.
export function hybridCandidates(k: number): number {
  return Math.max(50, k * 4);
}

// Fuses two hit lists into the top k, with the RRF score as each hit's score.
export function fuseHits(
  lexical: readonly SearchHit[],
  vector: readonly SearchHit[],
  k: number,
): SearchHit[] {
  // Vector hits win, so a Chunk found by both retrievers keeps its similarity.
  const byId = new Map([...lexical, ...vector].map((hit) => [hit.chunkId, hit]));
  return rrf([lexical.map((hit) => hit.chunkId), vector.map((hit) => hit.chunkId)])
    .slice(0, k)
    .flatMap(({ id, score }) => {
      const hit = byId.get(id);
      return hit ? [{ ...hit, score }] : [];
    });
}
