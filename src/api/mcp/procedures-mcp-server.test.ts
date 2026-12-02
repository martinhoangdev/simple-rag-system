import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ChangeControl,
  ChangeRecord,
  DryRunResult,
  NewProposal,
  ObjectDetail,
  ProcedureCatalog,
  StoredProposal,
  TableDetail,
  TestCase,
} from "../../procedure-change/ports.ts";
import {
  ChangeRefusedError,
  ProcedureSqlError,
  UnknownChangeError,
  UnknownObjectError,
  UnknownProposalError,
} from "../../shared/errors.ts";
import { createProceduresMcpServer } from "./procedures-mcp-server.ts";

const FEE_DETAIL: ObjectDetail = {
  kind: "function",
  name: "fn_poplatok_upomienky",
  definition: "CREATE OR REPLACE FUNCTION poistenie.fn_poplatok_upomienky(p_stupen integer)\n",
  references: [],
  referencedBy: ["sp_vytvor_upomienky"],
};

const TABLE_DETAIL: TableDetail = {
  name: "bonus_malus_trieda",
  rowCount: 13,
  columns: [{ name: "trieda", type: "text", nullable: false }],
  constraints: [{ name: "bonus_malus_trieda_pkey", definition: "PRIMARY KEY (trieda)" }],
  rows: [{ trieda: "B1" }],
};

// Records what the server asked for and answers with canned values; a test swaps a method to fail.
class FakeCatalog implements ProcedureCatalog {
  calls: unknown[] = [];

  async findObjects(query: Parameters<ProcedureCatalog["findObjects"]>[0]) {
    this.calls.push(query);
    return [
      {
        kind: "function" as const,
        name: "fn_poplatok_upomienky",
        signature: "p_stupen integer",
        score: 2,
        matches: [],
      },
    ];
  }

  async getObject(kind: ObjectDetail["kind"], name: string) {
    this.calls.push({ kind, name });
    return FEE_DETAIL;
  }

  async getTable(name: string, sampleRows: number) {
    this.calls.push({ name, sampleRows });
    return TABLE_DETAIL;
  }
}

class FakeChangeControl implements ChangeControl {
  calls: unknown[] = [];

  async propose(proposal: NewProposal): Promise<StoredProposal> {
    this.calls.push(proposal);
    return { proposalId: 12, definitionsBefore: [], definitionsAfter: [] };
  }

  async dryRun(proposalId: number, cases: TestCase[]): Promise<DryRunResult> {
    this.calls.push({ proposalId, cases });
    return { proposalId, verified: true, revertRestoredDefinitions: true, cases: [] };
  }

  async apply(proposalId: number): Promise<ChangeRecord> {
    this.calls.push({ proposalId });
    return { changeId: 3, proposalId, targets: [] };
  }

  async rollback(changeId: number): Promise<ChangeRecord> {
    this.calls.push({ changeId });
    return { changeId: 4, proposalId: 12, targets: [] };
  }
}

let client: Client | undefined;

afterEach(async () => {
  await client?.close();
});

async function connect(catalog = new FakeCatalog(), changeControl = new FakeChangeControl()) {
  const server = createProceduresMcpServer({ catalog, changeControl });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const [block] = result.content as { type: string; text: string }[];
  return block?.text ?? "";
}

describe("procedures MCP server", () => {
  describe("find_objects", () => {
    it("returns the Database objects as structured content, with a default limit of 10", async () => {
      const catalog = new FakeCatalog();
      const mcp = await connect(catalog);

      const result = await mcp.callTool({
        name: "find_objects",
        arguments: { terms: ["upomienk"] },
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        objects: [
          {
            kind: "function",
            name: "fn_poplatok_upomienky",
            signature: "p_stupen integer",
            score: 2,
            matches: [],
          },
        ],
      });
      expect(catalog.calls).toEqual([{ terms: ["upomienk"], limit: 10 }]);
      expect(textOf(result)).toContain("function fn_poplatok_upomienky(p_stupen integer)");
    });
  });

  describe("get_object", () => {
    it("returns the Definition and references", async () => {
      const mcp = await connect();

      const result = await mcp.callTool({
        name: "get_object",
        arguments: { kind: "function", name: "fn_poplatok_upomienky" },
      });

      expect(result.structuredContent).toEqual(FEE_DETAIL);
      expect(textOf(result)).toContain(FEE_DETAIL.definition);
    });
  });

  describe("get_table", () => {
    it("returns columns, constraints and 10 sample rows by default", async () => {
      const catalog = new FakeCatalog();
      const mcp = await connect(catalog);

      const result = await mcp.callTool({
        name: "get_table",
        arguments: { name: "bonus_malus_trieda" },
      });

      expect(result.structuredContent).toEqual(TABLE_DETAIL);
      expect(catalog.calls).toEqual([{ name: "bonus_malus_trieda", sampleRows: 10 }]);
    });
  });

  describe("propose_change", () => {
    const proposal = {
      targets: [{ kind: "function", name: "fn_poplatok_upomienky" }],
      forwardSql: "CREATE OR REPLACE FUNCTION ... 7 ...",
      revertSql: "CREATE OR REPLACE FUNCTION ... 5 ...",
      rationale: "Zapisnica 12. 11. 2026, bod 4",
      sourceChunkIds: ["doc-01:3"],
    };

    it("stores the Proposal and returns its id with a unified diff of the targets", async () => {
      const changeControl = new FakeChangeControl();
      changeControl.propose = async (input) => {
        changeControl.calls.push(input);
        return {
          proposalId: 12,
          definitionsBefore: [
            { kind: "function", name: "fn_poplatok_upomienky", definition: "WHEN 2 THEN 5\n" },
          ],
          definitionsAfter: [
            { kind: "function", name: "fn_poplatok_upomienky", definition: "WHEN 2 THEN 7\n" },
          ],
        };
      };
      const mcp = await connect(undefined, changeControl);

      const result = await mcp.callTool({ name: "propose_change", arguments: proposal });

      expect(changeControl.calls).toEqual([proposal]);
      expect(result.structuredContent).toEqual({
        proposalId: 12,
        diff: `--- function fn_poplatok_upomienky (before)
+++ function fn_poplatok_upomienky (after)
@@ -1,1 +1,1 @@
-WHEN 2 THEN 5
+WHEN 2 THEN 7
`,
      });
      expect(textOf(result)).toContain("Proposal 12");
      expect(textOf(result)).toContain("+WHEN 2 THEN 7");
    });

    it.each([
      ["no target", { ...proposal, targets: [] }],
      ["six targets", { ...proposal, targets: Array(6).fill(proposal.targets[0]) }],
      ["an unknown kind", { ...proposal, targets: [{ kind: "trigger", name: "t" }] }],
      [
        "a schema-qualified name",
        { ...proposal, targets: [{ kind: "view", name: "poistenie.v" }] },
      ],
      ["no source Chunk", { ...proposal, sourceChunkIds: [] }],
      ["an empty revert", { ...proposal, revertSql: "" }],
    ])("rejects %s as invalid input", async (_label, args) => {
      const changeControl = new FakeChangeControl();
      const mcp = await connect(undefined, changeControl);

      const result = await mcp.callTool({ name: "propose_change", arguments: args });

      expect(result.isError).toBe(true);
      expect(changeControl.calls).toEqual([]);
    });
  });

  describe("dry_run", () => {
    const dryRunResult: DryRunResult = {
      proposalId: 12,
      verified: true,
      revertRestoredDefinitions: true,
      cases: [
        {
          label: "vek 70",
          before: [{ fn_koeficient_veku: 1.1 }],
          after: [{ fn_koeficient_veku: 1.25 }],
          changed: true,
          revertRestored: true,
          truncated: false,
        },
        {
          label: "vek 40",
          before: [{ fn_koeficient_veku: 1 }],
          after: [{ fn_koeficient_veku: 1 }],
          changed: false,
          revertRestored: true,
          truncated: false,
        },
        { label: "zly case", error: 'relation "x" does not exist' },
      ],
    };

    it("returns the case results and renders one row per case, marking changed ones", async () => {
      const changeControl = new FakeChangeControl();
      changeControl.dryRun = async (proposalId, cases) => {
        changeControl.calls.push({ proposalId, cases });
        return dryRunResult;
      };
      const mcp = await connect(undefined, changeControl);
      const cases = [{ label: "vek 70", observe: "SELECT fn_koeficient_veku(70)" }];

      const result = await mcp.callTool({ name: "dry_run", arguments: { proposalId: 12, cases } });

      expect(changeControl.calls).toEqual([{ proposalId: 12, cases }]);
      expect(result.structuredContent).toEqual(dryRunResult);
      expect(textOf(result).split("\n")).toEqual([
        "Proposal 12: Dry run passed; the revert restored every Definition.",
        '* vek 70 | before [{"fn_koeficient_veku":1.1}] | after [{"fn_koeficient_veku":1.25}]',
        '  vek 40 | before [{"fn_koeficient_veku":1}] | after [{"fn_koeficient_veku":1}]',
        '! zly case | error: relation "x" does not exist',
      ]);
    });

    it.each([
      ["no case", []],
      ["31 cases", Array(31).fill({ label: "x", observe: "SELECT 1" })],
      ["a case without observe", [{ label: "x" }]],
      ["an empty label", [{ label: "", observe: "SELECT 1" }]],
    ])("rejects %s as invalid input", async (_label, cases) => {
      const mcp = await connect();

      const result = await mcp.callTool({ name: "dry_run", arguments: { proposalId: 12, cases } });

      expect(result.isError).toBe(true);
    });
  });

  describe("apply_change and rollback_change", () => {
    it("applies a Proposal and returns the Change", async () => {
      const mcp = await connect();

      const result = await mcp.callTool({ name: "apply_change", arguments: { proposalId: 12 } });

      expect(result.structuredContent).toEqual({ changeId: 3, proposalId: 12, targets: [] });
    });

    it("rolls back a Change and returns the rollback entry", async () => {
      const mcp = await connect();

      const result = await mcp.callTool({ name: "rollback_change", arguments: { changeId: 3 } });

      expect(result.structuredContent).toEqual({ changeId: 4, proposalId: 12, targets: [] });
    });
  });

  describe("errors", () => {
    it("returns the zod issue for invalid input", async () => {
      const mcp = await connect();

      const result = await mcp.callTool({ name: "find_objects", arguments: { terms: [] } });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/terms/);
    });

    it("names an unknown Database object", async () => {
      const catalog = new FakeCatalog();
      catalog.getObject = async (kind, name) => {
        throw new UnknownObjectError(kind, name);
      };
      const mcp = await connect(catalog);

      const result = await mcp.callTool({
        name: "get_object",
        arguments: { kind: "view", name: "v_nic" },
      });

      expect(result).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "Unknown view: v_nic" }],
      });
    });

    it.each([
      ["an unknown Proposal", "apply_change", new UnknownProposalError("Unknown Proposal: 99")],
      ["a SQL error", "apply_change", new ProcedureSqlError('syntax error at or near "REPLAC"')],
      [
        "a missing Dry run",
        "apply_change",
        new ChangeRefusedError("Proposal 12 has not passed a Dry run"),
      ],
      [
        "a stale Proposal",
        "apply_change",
        new ChangeRefusedError(
          "Proposal 12 is stale: function fn_poplatok_upomienky changed since it was proposed",
        ),
      ],
      [
        "a blocked Rollback",
        "rollback_change",
        new ChangeRefusedError(
          "Change 5 touches function fn_poplatok_upomienky after this one; roll it back first",
        ),
      ],
      ["an unknown Change", "rollback_change", new UnknownChangeError("Unknown Change: 99")],
    ])("returns the message for %s", async (_label, tool, error) => {
      const changeControl = new FakeChangeControl();
      changeControl.apply = async () => {
        throw error;
      };
      changeControl.rollback = async () => {
        throw error;
      };
      const mcp = await connect(undefined, changeControl);

      const result = await mcp.callTool({
        name: tool,
        arguments: tool === "apply_change" ? { proposalId: 12 } : { changeId: 3 },
      });

      expect(result).toMatchObject({
        isError: true,
        content: [{ type: "text", text: error.message }],
      });
    });

    it("keeps details of any other failure out of the tool result", async () => {
      const changeControl = new FakeChangeControl();
      changeControl.propose = async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:5434 password authentication failed");
      };
      const mcp = await connect(undefined, changeControl);

      const result = await mcp.callTool({
        name: "propose_change",
        arguments: {
          targets: [{ kind: "function", name: "fn_x" }],
          forwardSql: "SELECT 1",
          revertSql: "SELECT 1",
          rationale: "r",
          sourceChunkIds: ["c"],
        },
      });

      expect(result).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "Procedure change failed; see server logs." }],
      });
    });
  });
});
