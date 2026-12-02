import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Logger } from "pino";
import { z } from "zod";
import { renderDiff } from "../../procedure-change/diff.ts";
import type {
  ChangeControl,
  DryRunResult,
  ProcedureCatalog,
} from "../../procedure-change/ports.ts";
import {
  kindSchema,
  newProposalShape,
  objectNameSchema,
  targetSchema,
  testCasesSchema,
} from "../../procedure-change/schemas.ts";
import {
  AppError,
  ChangeRefusedError,
  ProcedureSqlError,
  UnknownChangeError,
  UnknownObjectError,
  UnknownProposalError,
} from "../../shared/errors.ts";

// pg-procedures (docs/specs/procedure-change-mcp.md): one tool per change-control step, so Claude
// Code can allow the reads and ask before apply_change and rollback_change.

export type ProceduresMcpDeps = {
  catalog: ProcedureCatalog;
  changeControl: ChangeControl;
  logger?: Logger;
};

const rowsSchema = z.array(z.record(z.string(), z.unknown()));

const findObjectsInput = {
  terms: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
  kinds: z.array(kindSchema).min(1).optional(),
  limit: z.number().int().min(1).max(30).optional(),
};

const findObjectsOutput = z.object({
  objects: z.array(
    z.object({
      kind: kindSchema,
      name: z.string(),
      signature: z.string().optional(),
      score: z.number(),
      matches: z.array(z.object({ line: z.number().int(), text: z.string() })),
    }),
  ),
});

const getObjectInput = {
  kind: z.enum(["function", "procedure", "view"]),
  name: objectNameSchema,
};

const getObjectOutput = z.object({
  kind: z.enum(["function", "procedure", "view"]),
  name: z.string(),
  definition: z.string(),
  references: z.array(z.string()),
  referencedBy: z.array(z.string()),
});

const getTableInput = {
  name: objectNameSchema,
  sampleRows: z.number().int().min(0).max(50).optional(),
};

const getTableOutput = z.object({
  name: z.string(),
  rowCount: z.number().int(),
  columns: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      nullable: z.boolean(),
      default: z.string().optional(),
    }),
  ),
  constraints: z.array(z.object({ name: z.string(), definition: z.string() })),
  rows: rowsSchema,
});

const proposeOutput = z.object({ proposalId: z.number().int(), diff: z.string() });

const dryRunInput = { proposalId: z.number().int().positive(), cases: testCasesSchema };

const dryRunOutput = z.object({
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

const changeOutput = z.object({
  changeId: z.number().int(),
  proposalId: z.number().int(),
  targets: z.array(targetSchema),
});

export function createProceduresMcpServer(deps: ProceduresMcpDeps): McpServer {
  const server = new McpServer({ name: "pg-procedures", version: "0.1.0" });
  const { catalog, changeControl } = deps;

  server.registerTool(
    "find_objects",
    {
      description:
        "Find functions, procedures, views and tables in the poistenie schema whose name, body, columns or constraints contain the terms.",
      inputSchema: findObjectsInput,
      outputSchema: findObjectsOutput,
    },
    async ({ terms, kinds, limit = 10 }) =>
      run(deps.logger, "find_objects", async () => {
        const objects = await catalog.findObjects({ terms, limit, ...(kinds && { kinds }) });
        const text = objects
          .map((object) => {
            const signature = object.signature === undefined ? "" : `(${object.signature})`;
            const lines = object.matches.map((match) => `    ${match.line}: ${match.text}`);
            return [
              `${object.kind} ${object.name}${signature}  score ${object.score}`,
              ...lines,
            ].join("\n");
          })
          .join("\n");
        return { output: { objects }, text: text || "No Database object matches." };
      }),
  );

  server.registerTool(
    "get_object",
    {
      description:
        "Get the Definition of a function, procedure or view, with the objects it references and those referencing it.",
      inputSchema: getObjectInput,
      outputSchema: getObjectOutput,
    },
    async ({ kind, name }) =>
      run(deps.logger, "get_object", async () => {
        const detail = await catalog.getObject(kind, name);
        const text = [
          detail.definition,
          `references: ${detail.references.join(", ") || "-"}`,
          `referenced by: ${detail.referencedBy.join(", ") || "-"}`,
        ].join("\n");
        return { output: detail, text };
      }),
  );

  server.registerTool(
    "get_table",
    {
      description: "Get a table's columns, constraints, row count and sample rows.",
      inputSchema: getTableInput,
      outputSchema: getTableOutput,
    },
    async ({ name, sampleRows = 10 }) =>
      run(deps.logger, "get_table", async () => {
        const table = await catalog.getTable(name, sampleRows);
        return { output: table, text: JSON.stringify(table, null, 2) };
      }),
  );

  server.registerTool(
    "propose_change",
    {
      description:
        "Store a Proposal: the SQL that changes the targets, the SQL that undoes it, why, and the simple-rag Chunk ids that justify it. Returns the diff of the target Definitions; nothing changes in the database.",
      inputSchema: newProposalShape,
      outputSchema: proposeOutput,
    },
    async (proposal) =>
      run(deps.logger, "propose_change", async () => {
        const stored = await changeControl.propose(proposal);
        const diff = renderDiff(stored.definitionsBefore, stored.definitionsAfter);
        return {
          output: { proposalId: stored.proposalId, diff },
          text: `Proposal ${stored.proposalId}\n\n${diff}`,
          fields: { proposalId: stored.proposalId, targets: proposal.targets.length },
        };
      }),
  );

  server.registerTool(
    "dry_run",
    {
      description:
        "Run Test cases before the Proposal, after it and after its undo, then discard everything. A passed Dry run is required before apply_change.",
      inputSchema: dryRunInput,
      outputSchema: dryRunOutput,
    },
    async ({ proposalId, cases }) =>
      run(deps.logger, "dry_run", async () => {
        const result = await changeControl.dryRun(proposalId, cases);
        return {
          output: result,
          text: renderDryRun(result),
          fields: { proposalId, cases: cases.length, verified: Number(result.verified) },
        };
      }),
  );

  server.registerTool(
    "apply_change",
    {
      description: "Apply a Proposal that passed a Dry run. Changes the database.",
      inputSchema: { proposalId: z.number().int().positive() },
      outputSchema: changeOutput,
    },
    async ({ proposalId }) =>
      run(deps.logger, "apply_change", async () => {
        const change = await changeControl.apply(proposalId);
        return {
          output: change,
          text: `Change ${change.changeId} applied Proposal ${proposalId}.`,
          fields: { proposalId, changeId: change.changeId },
        };
      }),
  );

  server.registerTool(
    "rollback_change",
    {
      description:
        "Roll back an applied Change with its Proposal's undo SQL. Changes the database.",
      inputSchema: { changeId: z.number().int().positive() },
      outputSchema: changeOutput,
    },
    async ({ changeId }) =>
      run(deps.logger, "rollback_change", async () => {
        const rollback = await changeControl.rollback(changeId);
        return {
          output: rollback,
          text: `Change ${changeId} rolled back as Change ${rollback.changeId}.`,
          fields: { changeId, rollbackId: rollback.changeId, proposalId: rollback.proposalId },
        };
      }),
  );

  return server;
}

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

// Runs one tool call: logs the tool name, duration and IDs only (SQL and rows stay out of logs).
async function run<T extends Record<string, unknown>>(
  logger: Logger | undefined,
  tool: string,
  call: () => Promise<{ output: T; text: string; fields?: Record<string, number> }>,
): Promise<ToolResult> {
  const started = performance.now();
  try {
    const { output, text, fields } = await call();
    logger?.info(
      { tool, ...fields, durationMs: Math.round(performance.now() - started) },
      "tool called",
    );
    return { content: [{ type: "text", text }], structuredContent: output };
  } catch (error) {
    logger?.warn(
      {
        tool,
        error: error instanceof Error ? error.name : "unknown",
        ...(error instanceof AppError ? { code: error.code } : {}),
        // A Postgres SQLSTATE is a code, never content, so it is safe to log.
        ...(sqlState(error) === undefined ? {} : { sqlState: sqlState(error) }),
        durationMs: Math.round(performance.now() - started),
      },
      "tool failed",
    );
    return { isError: true, content: [{ type: "text", text: toolErrorMessage(error) }] };
  }
}

// Messages of these errors are written for the agent: they name only IDs, objects and, since the
// demo database is synthetic, the Postgres message of its own SQL. Anything else may carry hosts
// or credentials, so the agent gets no more than the generic line.
const AGENT_FACING_ERRORS = [
  UnknownObjectError,
  UnknownProposalError,
  UnknownChangeError,
  ChangeRefusedError,
  ProcedureSqlError,
];

function toolErrorMessage(error: unknown): string {
  return AGENT_FACING_ERRORS.some((type) => error instanceof type)
    ? (error as AppError).message
    : "Procedure change failed; see server logs.";
}

// One row per case: "*" marks a changed case, "!" a failed one.
function renderDryRun(result: DryRunResult): string {
  const outcome = result.verified
    ? "Dry run passed; the revert restored every Definition."
    : result.revertRestoredDefinitions
      ? "Dry run failed; see the cases below."
      : "Dry run failed; the revert did not restore every Definition.";
  const rows = result.cases.map((c) => {
    if ("error" in c) return `! ${c.label} | error: ${c.error}`;
    const mark = c.changed ? "*" : " ";
    const truncated = c.truncated ? " | truncated to 50 rows" : "";
    const reverted = c.revertRestored ? "" : " | revert did not restore before";
    return `${mark} ${c.label} | before ${JSON.stringify(c.before)} | after ${JSON.stringify(c.after)}${truncated}${reverted}`;
  });
  return [`Proposal ${result.proposalId}: ${outcome}`, ...rows].join("\n");
}

function sqlState(error: unknown): string | undefined {
  const cause = error instanceof AppError ? error.cause : error;
  if (typeof cause !== "object" || cause === null || !("code" in cause)) return undefined;
  return typeof cause.code === "string" && /^[0-9A-Z]{5}$/.test(cause.code)
    ? cause.code
    : undefined;
}
