import pg from "pg";
import { z } from "zod";
import {
  ChangeRefusedError,
  ProcedureSqlError,
  UnknownChangeError,
  UnknownProposalError,
} from "../errors.ts";

const kindSchema = z.enum(["function", "procedure", "view", "table"]);

const targetSchema = z.object({ kind: kindSchema, name: z.string() });
type Target = z.infer<typeof targetSchema>;

const definitionSchema = targetSchema.extend({ definition: z.string().nullable() });

const storedProposalSchema = z.object({
  proposalId: z.number().int().positive(),
  definitionsBefore: z.array(definitionSchema),
  definitionsAfter: z.array(definitionSchema),
});

const rowsSchema = z.array(z.record(z.string(), z.unknown()));

const dryRunSchema = z.object({
  proposalId: z.number().int(),
  verified: z.boolean(),
  revertRestoredDefinitions: z.boolean(),
  cases: z.array(
    z.union([
      z.object({
        label: z.string(),
        before: rowsSchema,
        after: rowsSchema,
        changed: z.boolean(),
        revertRestored: z.boolean(),
        truncated: z.boolean(),
      }),
      z.object({ label: z.string(), error: z.string() }),
    ]),
  ),
});

const changeSchema = z.object({
  changeId: z.number().int().positive(),
  proposalId: z.number().int().positive(),
  targets: z.array(targetSchema),
});

// Change control runs inside the database (ADR 0010); this adapter only calls the
// change_control functions as mcp_agent and maps their errors.
export class PgChangeControl {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async propose(proposal: {
    targets: Target[];
    forwardSql: string;
    revertSql: string;
    rationale: string;
    sourceChunkIds: string[];
  }): Promise<z.infer<typeof storedProposalSchema>> {
    const result = await this.call("SELECT change_control.propose($1, $2, $3, $4, $5) AS result", [
      JSON.stringify(proposal.targets),
      proposal.forwardSql,
      proposal.revertSql,
      proposal.rationale,
      proposal.sourceChunkIds,
    ]);
    return storedProposalSchema.parse(result);
  }

  async dryRun(
    proposalId: number,
    cases: { label: string; run?: string; observe: string }[],
  ): Promise<z.infer<typeof dryRunSchema>> {
    const result = await this.call("SELECT change_control.dry_run($1, $2) AS result", [
      proposalId,
      JSON.stringify(cases),
    ]);
    return dryRunSchema.parse(result);
  }

  async apply(proposalId: number): Promise<z.infer<typeof changeSchema>> {
    const result = await this.call("SELECT change_control.apply($1) AS result", [proposalId]);
    return changeSchema.parse(result);
  }

  async rollback(changeId: number): Promise<z.infer<typeof changeSchema>> {
    const result = await this.call("SELECT change_control.rollback($1) AS result", [changeId]);
    return changeSchema.parse(result);
  }

  private async call(sql: string, params: unknown[]): Promise<unknown> {
    try {
      const { rows } = await this.pool.query(sql, params);
      return z.object({ result: z.unknown() }).parse(rows[0]).result;
    } catch (error) {
      throw toAppError(error);
    }
  }
}

// SQLSTATEs raised by change_control (demo/procedure-change/db/05-change-control.sql).
function toAppError(error: unknown): unknown {
  if (!(error instanceof pg.DatabaseError)) return error;
  const options = { cause: error };
  switch (error.code) {
    case "CC001":
      return new UnknownProposalError(error.message, options);
    case "CC002":
    case "CC003":
    case "CC004":
      return new ChangeRefusedError(error.message, options);
    case "CC005":
      return new UnknownChangeError(error.message, options);
    case "CC010":
      return new ProcedureSqlError(error.message, options);
    default:
      return error;
  }
}
