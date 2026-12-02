import type { TargetDefinition } from "./diff.ts";

// Ports of the procedure-change module (docs/specs/procedure-change-mcp.md). The Postgres adapters in
// shared/postgres satisfy them structurally; the api composition root is where the compiler checks it.

export const KINDS = ["function", "procedure", "view", "table"] as const;
export type Kind = (typeof KINDS)[number];

export type FoundObject = {
  kind: Kind;
  name: string;
  signature?: string;
  score: number;
  matches: { line: number; text: string }[];
};

export type FindObjectsQuery = { terms: string[]; kinds?: Kind[]; limit: number };

export type ObjectDetail = {
  kind: "function" | "procedure" | "view";
  name: string;
  definition: string;
  references: string[];
  referencedBy: string[];
};

export type TableDetail = {
  name: string;
  rowCount: number;
  columns: { name: string; type: string; nullable: boolean; default?: string }[];
  constraints: { name: string; definition: string }[];
  rows: Record<string, unknown>[];
};

export interface ProcedureCatalog {
  findObjects(query: FindObjectsQuery): Promise<FoundObject[]>;
  getObject(kind: ObjectDetail["kind"], name: string): Promise<ObjectDetail>;
  getTable(name: string, sampleRows: number): Promise<TableDetail>;
}

export type Target = { kind: Kind; name: string };

export type NewProposal = {
  targets: Target[];
  forwardSql: string;
  revertSql: string;
  rationale: string;
  sourceChunkIds: string[];
};

export type StoredProposal = {
  proposalId: number;
  definitionsBefore: TargetDefinition[];
  definitionsAfter: TargetDefinition[];
};

export type TestCase = { label: string; run?: string | undefined; observe: string };

export type CaseResult =
  | {
      label: string;
      before: Record<string, unknown>[];
      after: Record<string, unknown>[];
      changed: boolean;
      revertRestored: boolean;
      truncated: boolean;
    }
  | { label: string; error: string };

export type DryRunResult = {
  proposalId: number;
  verified: boolean;
  revertRestoredDefinitions: boolean;
  cases: CaseResult[];
};

export type ChangeRecord = { changeId: number; proposalId: number; targets: Target[] };

export interface ChangeControl {
  propose(proposal: NewProposal): Promise<StoredProposal>;
  dryRun(proposalId: number, cases: TestCase[]): Promise<DryRunResult>;
  apply(proposalId: number): Promise<ChangeRecord>;
  rollback(changeId: number): Promise<ChangeRecord>;
}
