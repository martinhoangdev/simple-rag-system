import type { IngestionJobData, IngestionQueue } from "./ingestion-queue.ts";

type JobState = "waiting" | "active" | "failed";

// The unit-test stand-in for the BullMQ queue, keeping the semantics the services rely on:
// an existing job ID (failed ones included) makes enqueue a no-op, and active jobs stay put.
export class InMemoryIngestionQueue implements IngestionQueue {
  readonly #jobs = new Map<string, { data: IngestionJobData; state: JobState }>();

  async enqueue(job: IngestionJobData): Promise<"added" | "exists"> {
    if (this.#jobs.has(job.documentId)) return "exists";
    this.#jobs.set(job.documentId, { data: { ...job }, state: "waiting" });
    return "added";
  }

  async remove(documentId: string): Promise<IngestionJobData | undefined> {
    const job = this.#jobs.get(documentId);
    if (!job || job.state === "active") return undefined;
    this.#jobs.delete(documentId);
    return job.data;
  }

  async obliterate(): Promise<void> {
    for (const [id, job] of this.#jobs) if (job.state !== "active") this.#jobs.delete(id);
  }

  // Test controls: what a worker would do to the job.
  job(documentId: string): { data: IngestionJobData; state: JobState } | undefined {
    const job = this.#jobs.get(documentId);
    return job && { data: { ...job.data }, state: job.state };
  }

  setState(documentId: string, state: JobState): void {
    const job = this.#jobs.get(documentId);
    if (job) job.state = state;
  }
}
