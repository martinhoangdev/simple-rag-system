import type { estypes } from "@elastic/elasticsearch";

// Versioned: any change here means chunks-v2, a reindex and an alias swap.
export const CHUNKS_INDEX_VERSION = "chunks-v1";

// icu_folding lets "zmluva" match "Zmluva" and "poistenie" match "poistenié": Slovak and Czech
// users often type without diacritics. Needs the analysis-icu plugin from our ES image.
export const chunksV1Settings: estypes.IndicesIndexSettings = {
  analysis: {
    analyzer: {
      folded: { type: "custom", tokenizer: "standard", filter: ["icu_folding"] },
    },
  },
};

export function chunksV1Mappings(dims: number): estypes.MappingTypeMapping {
  return {
    dynamic: "strict",
    properties: {
      id: { type: "keyword" },
      documentId: { type: "keyword" },
      index: { type: "integer" },
      text: { type: "text", analyzer: "folded" },
      embedding: {
        type: "dense_vector",
        dims,
        index: true,
        similarity: "cosine",
        index_options: { type: "int8_hnsw" },
      },
      tokenCount: { type: "integer" },
      pageStart: { type: "integer" },
      pageEnd: { type: "integer" },
      headingPath: { type: "keyword" },
      filename: { type: "keyword" },
      format: { type: "keyword" },
      embeddingModel: { type: "keyword" },
      createdAt: { type: "date" },
    },
  };
}
