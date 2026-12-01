import { z } from "zod";
import { ValidationError } from "../errors.ts";
import { MAX_DELETE_IDS } from "../schemas/document.ts";

// Input rules both adapters enforce, kept in one place so they cannot drift apart.

export function assertDeleteIds(ids: readonly string[]): void {
  if (ids.length < 1 || ids.length > MAX_DELETE_IDS) {
    throw new ValidationError(`Delete takes 1 to ${MAX_DELETE_IDS} Document IDs`);
  }
}

export const MAX_LIST_LIMIT = 200;

export function assertListLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new ValidationError(`limit must be an integer from 1 to ${MAX_LIST_LIMIT}`);
  }
}

// The position after the last listed Document: its sort key (uploadedAt desc, id asc).
export type ListPosition = { uploadedAt: string; id: string };

const listPositionSchema = z.object({ uploadedAt: z.iso.datetime(), id: z.string().min(1) });

// Opaque to clients, so the sort key can change without breaking the HTTP contract.
export function encodeCursor(position: ListPosition): string {
  return Buffer.from(JSON.stringify(position)).toString("base64url");
}

export function decodeCursor(cursor: string): ListPosition {
  try {
    return listPositionSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
  } catch (error) {
    throw new ValidationError("Malformed cursor", { cause: error });
  }
}

// Checked before any write, so a wrong EMBEDDING_DIMS or model fails fast with a clear error.
export function assertEmbeddingDims(embedding: readonly number[], dims: number): void {
  if (embedding.length !== dims) {
    throw new ValidationError(`Embedding has ${embedding.length} dimensions, expected ${dims}`);
  }
}
