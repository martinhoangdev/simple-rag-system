import type { estypes } from "@elastic/elasticsearch";

// Versioned: any change here means documents-v2, a reindex and an alias swap.
export const DOCUMENTS_INDEX_VERSION = "documents-v1";

export const documentsV1Mappings: estypes.MappingTypeMapping = {
  dynamic: "strict",
  properties: {
    id: { type: "keyword" },
    filename: { type: "keyword" },
    format: { type: "keyword" },
    mimeType: { type: "keyword" },
    sizeBytes: { type: "long" },
    status: { type: "keyword" },
    failureReason: { type: "keyword" },
    chunkCount: { type: "integer" },
    pageCount: { type: "integer" },
    embeddingModel: { type: "keyword" },
    uploadedAt: { type: "date" },
    updatedAt: { type: "date" },
    indexedAt: { type: "date" },
  },
};
