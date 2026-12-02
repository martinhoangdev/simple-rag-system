import { z } from "zod";
import { KINDS } from "./ports.ts";

// Input shapes of a Proposal and its Test cases (docs/specs/procedure-change-mcp.md).

export const kindSchema = z.enum(KINDS);

// An unquoted Postgres identifier in the poistenie schema; the schema is implied, never written.
export const objectNameSchema = z
  .string()
  .regex(/^[a-z_][a-z0-9_]{0,62}$/, "must be an unqualified lower-case identifier");

export const targetSchema = z.object({ kind: kindSchema, name: objectNameSchema });

export const newProposalShape = {
  targets: z.array(targetSchema).min(1).max(5),
  forwardSql: z.string().min(1).max(20_000),
  revertSql: z.string().min(1).max(20_000),
  rationale: z.string().min(1).max(2_000),
  sourceChunkIds: z.array(z.string().min(1)).min(1).max(20),
};

export const testCaseSchema = z.object({
  label: z.string().min(1).max(200),
  run: z.string().min(1).max(20_000).optional(),
  observe: z.string().min(1).max(20_000),
});

export const testCasesSchema = z.array(testCaseSchema).min(1).max(30);
