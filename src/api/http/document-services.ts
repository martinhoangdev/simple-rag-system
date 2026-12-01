import {
  type DeleteDeps,
  deleteDocument,
  deleteDocuments,
  flushCorpus,
} from "../../ingestion/delete-documents.ts";
import {
  type UploadDeps,
  type UploadFile,
  uploadDocuments,
} from "../../ingestion/upload-documents.ts";
import type { DocumentPage } from "../../shared/corpus/corpus.ts";
import type { Document } from "../../shared/schemas/document.ts";
import type { UploadResponse } from "../../shared/schemas/upload.ts";

// What the HTTP routes (and later MCP tools) may call: whole use cases, no adapters.
export type DocumentServices = {
  upload(files: readonly UploadFile[]): Promise<UploadResponse>;
  list(page: { limit: number; cursor?: string }): Promise<DocumentPage>;
  get(id: string): Promise<Document>;
  remove(id: string): Promise<void>;
  removeMany(ids: readonly string[]): Promise<{ deleted: string[]; notFound: string[] }>;
  flush(): Promise<void>;
};

export function createDocumentServices(deps: UploadDeps & DeleteDeps): DocumentServices {
  return {
    upload: (files) => uploadDocuments(files, deps),
    list: (page) => deps.corpus.listDocuments(page),
    get: (id) => deps.corpus.getDocument(id),
    remove: (id) => deleteDocument(id, deps),
    removeMany: (ids) => deleteDocuments(ids, deps),
    flush: () => flushCorpus(deps),
  };
}
