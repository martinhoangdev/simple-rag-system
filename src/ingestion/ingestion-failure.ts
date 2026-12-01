import { AppError } from "../shared/errors.ts";
import type { FailureReason } from "../shared/schemas/document.ts";

// A permanent failure of one Document: retrying cannot help, so the job fails it at once.
// The message is the code only, because parser messages can quote document text.
export class IngestionFailure extends AppError {
  readonly reason: FailureReason;

  constructor(reason: FailureReason, options?: ErrorOptions) {
    super("ingestion_failure", reason, options);
    this.reason = reason;
  }
}
