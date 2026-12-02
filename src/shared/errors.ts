// Every error the app throws on purpose. Edges (HTTP onError, MCP tool, CLI entry) map these;
// `code` is safe to show to clients, `message` may be generic.
export class AppError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("validation_error", message, options);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("not_found", message, options);
  }
}

// A Scope naming Documents that do not exist. The IDs travel as data so each edge words its own message.
export class UnknownDocumentsError extends NotFoundError {
  readonly documentIds: readonly string[];

  constructor(documentIds: readonly string[], options?: ErrorOptions) {
    super(`Documents not found: ${documentIds.join(", ")}`, options);
    this.documentIds = documentIds;
  }
}

export class ConflictError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("conflict", message, options);
  }
}

// Startup misconfiguration: bad env, embedding dims that disagree with the mapping.
export class ConfigError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("config_error", message, options);
  }
}

// Worth retrying: the Ingestion job rethrows it so BullMQ backs off (honoring retryAfterMs).
export class TransientError extends AppError {
  readonly retryAfterMs: number | undefined;

  constructor(message: string, options?: ErrorOptions & { retryAfterMs?: number }) {
    super("transient", message, options);
    this.retryAfterMs = options?.retryAfterMs;
  }
}

// A dependency answered with something we cannot use (e.g. an ES response failing zod); not retried.
export class UpstreamError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("upstream_error", message, options);
  }
}

// A dependency did not answer in time (e.g. the 30 s chat call); the client may try again.
export class UpstreamTimeoutError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("upstream_timeout", message, options);
  }
}

// Agent-written SQL (forward, revert or a Test case) that Postgres rejected. The demo database is
// synthetic, so the Postgres message goes back to the agent to fix its SQL.
export class ProcedureSqlError extends AppError {
  constructor(postgresMessage: string, options?: ErrorOptions) {
    super("sql_error", `SQL error: ${postgresMessage}`, options);
  }
}

// A Proposal id that change_control does not know.
export class UnknownProposalError extends NotFoundError {}

// A change-control rule refused the step: apply without a passed Dry run, a stale Proposal,
// a Rollback blocked by a later Change. The message names the Proposal or Change and is safe to show.
export class ChangeRefusedError extends ConflictError {}

// A Change id that change_control does not know, or one that is not an apply entry.
export class UnknownChangeError extends NotFoundError {}

// A Database object the catalog does not have under that kind and name.
export class UnknownObjectError extends NotFoundError {
  constructor(kind: string, name: string, options?: ErrorOptions) {
    super(`Unknown ${kind}: ${name}`, options);
  }
}
