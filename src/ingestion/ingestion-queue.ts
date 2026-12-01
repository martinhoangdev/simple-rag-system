import { z } from "zod";
import { documentFormatSchema } from "../shared/schemas/document.ts";

// What Redis holds per Ingestion job: a pointer to the temp file, never document text.
export const ingestionJobDataSchema = z.object({
  documentId: z.string().min(1),
  tempPath: z.string().min(1),
  filename: z.string().min(1),
  mimeType: z.string().min(1),
  format: documentFormatSchema,
});
export type IngestionJobData = z.infer<typeof ingestionJobDataSchema>;

// Port over the job queue, so the services run without Redis in unit tests. Job IDs are
// Document IDs, so each Document has at most one job.
export interface IngestionQueue {
  // "exists" when a job with this Document ID is already held (waiting, active or failed);
  // the queue then keeps the existing job and ignores this one, as BullMQ does.
  enqueue(job: IngestionJobData): Promise<"added" | "exists">;
  // Removes a job that is not running and returns its data; a running job cannot be removed and
  // finds its Document gone instead.
  remove(documentId: string): Promise<IngestionJobData | undefined>;
  // Drops every job that is not running.
  obliterate(): Promise<void>;
}
