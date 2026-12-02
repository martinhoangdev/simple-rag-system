import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createDemoDatabase, type DemoDatabase } from "./demo-database.ts";
import { PgChangeControl } from "./pg-change-control.ts";

// Passwords come from .env (compose demo-postgres); the test never prints them.
process.loadEnvFile();

let db: DemoDatabase;
let pool: pg.Pool;
let changeControl: PgChangeControl;

beforeAll(async () => {
  db = await createDemoDatabase(process.env);
  pool = new pg.Pool({ connectionString: db.agentUrl });
  changeControl = new PgChangeControl(pool);
});

afterAll(async () => {
  await pool?.end();
  await db?.drop();
});

// Change 2 of the demo: reminder fee level 2 goes from 5 to 7 EUR, level 3 from 10 to 15 EUR.
// Like the agent, the test derives both SQL texts from the current Definition (get_object),
// so revertSql restores it exactly.
const FEE = { kind: "function", name: "fn_poplatok_upomienky" } as const;
let reminderFeeProposal: {
  targets: { kind: "function"; name: string }[];
  forwardSql: string;
  revertSql: string;
  rationale: string;
  sourceChunkIds: string[];
};

let original: string;

beforeAll(async () => {
  const { rows } = await db.admin.query(
    "SELECT pg_get_functiondef('poistenie.fn_poplatok_upomienky'::regproc) AS definition",
  );
  original = rows[0].definition;
  reminderFeeProposal = {
    targets: [FEE],
    forwardSql: original
      .replace("WHEN 2 THEN 5", "WHEN 2 THEN 7")
      .replace("WHEN 3 THEN 10", "WHEN 3 THEN 15"),
    revertSql: original,
    rationale: "Zapisnica 12. 11. 2026: upomienka 2. stupna 7 EUR, 3. stupna 15 EUR",
    sourceChunkIds: ["doc-01:3"],
  };
});

const feeCases = [
  { label: "stupen 1", observe: "SELECT fn_poplatok_upomienky(1) AS poplatok" },
  { label: "stupen 2", observe: "SELECT fn_poplatok_upomienky(2) AS poplatok" },
];

describe("PgChangeControl", () => {
  describe("propose", () => {
    it("rejects forward SQL that Postgres cannot run, with the Postgres message", async () => {
      await expect(
        changeControl.propose({
          ...reminderFeeProposal,
          forwardSql: "CREATE OR REPLAC FUNCTION x",
        }),
      ).rejects.toThrow('SQL error: syntax error at or near "REPLAC"');
    });

    it("stores the Proposal with the target Definition before and after, leaving the database as it was", async () => {
      const stored = await changeControl.propose(reminderFeeProposal);

      expect(stored.proposalId).toBeGreaterThan(0);
      expect(stored.definitionsBefore).toEqual([
        { ...FEE, definition: expect.stringContaining("WHEN 2 THEN 5") },
      ]);
      expect(stored.definitionsAfter).toEqual([
        { ...FEE, definition: expect.stringContaining("WHEN 2 THEN 7") },
      ]);
      const fee = await db.admin.query("SELECT poistenie.fn_poplatok_upomienky(2) AS fee");
      expect(fee.rows).toEqual([{ fee: "5" }]);
    });
  });

  describe("dryRun", () => {
    it("compares the Test cases before and after the change and verifies a clean revert", async () => {
      const { proposalId } = await changeControl.propose(reminderFeeProposal);

      const result = await changeControl.dryRun(proposalId, feeCases);

      expect(result).toEqual({
        proposalId,
        verified: true,
        revertRestoredDefinitions: true,
        cases: [
          {
            label: "stupen 1",
            before: [{ poplatok: 0 }],
            after: [{ poplatok: 0 }],
            changed: false,
            revertRestored: true,
            truncated: false,
          },
          {
            label: "stupen 2",
            before: [{ poplatok: 5 }],
            after: [{ poplatok: 7 }],
            changed: true,
            revertRestored: true,
            truncated: false,
          },
        ],
      });
    });

    it("leaves the Proposal unverified when revertSql does not restore the Definition exactly", async () => {
      // Same results, different whitespace: the function body is stored verbatim, so it differs.
      const sloppyRevert = reminderFeeProposal.revertSql.replace("  SELECT CASE", "SELECT CASE");
      const { proposalId } = await changeControl.propose({
        ...reminderFeeProposal,
        revertSql: sloppyRevert,
      });

      const result = await changeControl.dryRun(proposalId, feeCases);

      expect(result.revertRestoredDefinitions).toBe(false);
      expect(result.verified).toBe(false);
      expect(result.cases.every((c) => "revertRestored" in c && c.revertRestored)).toBe(true);
    });

    it("leaves every Definition and row count as it was, even when a case writes", async () => {
      const before = await snapshot();
      const { proposalId } = await changeControl.propose(reminderFeeProposal);

      const result = await changeControl.dryRun(proposalId, [
        {
          label: "upomienky k 31. 12. 2026",
          run: "CALL sp_vytvor_upomienky(date '2026-12-31')",
          observe: `SELECT stupen, count(*)::int AS pocet, sum(poplatok) AS poplatky FROM upomienka
                     WHERE datum = date '2026-12-31' GROUP BY stupen ORDER BY stupen`,
        },
      ]);

      // The case wrote reminders and the new fee shows in them, so the rollback had work to undo.
      expect(result.cases[0]).toMatchObject({ changed: true, revertRestored: true });
      expect(await snapshot()).toEqual(before);
    });
  });

  describe("apply", () => {
    afterEach(restoreFeeFunction);

    it("refuses a Proposal that has not passed a Dry run", async () => {
      const { proposalId } = await changeControl.propose(reminderFeeProposal);

      await expect(changeControl.apply(proposalId)).rejects.toThrow(
        `Proposal ${proposalId} has not passed a Dry run`,
      );
    });

    it("refuses a Proposal whose Dry run failed", async () => {
      const { proposalId } = await changeControl.propose({
        ...reminderFeeProposal,
        revertSql: reminderFeeProposal.revertSql.replace("  SELECT CASE", "SELECT CASE"),
      });
      await changeControl.dryRun(proposalId, feeCases);

      await expect(changeControl.apply(proposalId)).rejects.toThrow(
        `Proposal ${proposalId} has not passed a Dry run`,
      );
    });

    it("changes the database after a passed Dry run", async () => {
      const { proposalId } = await changeControl.propose(reminderFeeProposal);
      await changeControl.dryRun(proposalId, feeCases);

      const change = await changeControl.apply(proposalId);

      expect(change).toEqual({ changeId: expect.any(Number), proposalId, targets: [FEE] });
      const fee = await db.admin.query("SELECT poistenie.fn_poplatok_upomienky(2) AS fee");
      expect(fee.rows).toEqual([{ fee: "7" }]);
    });

    it("refuses a Proposal whose target changed after it was proposed", async () => {
      const { proposalId } = await changeControl.propose(reminderFeeProposal);
      await changeControl.dryRun(proposalId, feeCases);
      await db.admin.query(original.replace("WHEN 1 THEN 0", "WHEN 1 THEN 1"));

      await expect(changeControl.apply(proposalId)).rejects.toThrow(
        `Proposal ${proposalId} is stale: function fn_poplatok_upomienky changed since it was proposed`,
      );
    });

    it("names an unknown Proposal", async () => {
      await expect(changeControl.apply(999_999)).rejects.toThrow("Unknown Proposal: 999999");
    });
  });

  describe("rollback", () => {
    afterEach(restoreFeeFunction);

    async function applyFeeChange(proposal = reminderFeeProposal) {
      const { proposalId } = await changeControl.propose(proposal);
      await changeControl.dryRun(proposalId, feeCases);
      return changeControl.apply(proposalId);
    }

    // A second Change of the same function, built on the Definition the first Change left.
    async function levelOneFeeProposal() {
      const { rows } = await db.admin.query(
        "SELECT pg_get_functiondef('poistenie.fn_poplatok_upomienky'::regproc) AS definition",
      );
      const current: string = rows[0].definition;
      return {
        ...reminderFeeProposal,
        forwardSql: current.replace("WHEN 1 THEN 0", "WHEN 1 THEN 1"),
        revertSql: current,
      };
    }

    it("restores the Definition with the Proposal's revert SQL", async () => {
      const applied = await applyFeeChange();

      const rolledBack = await changeControl.rollback(applied.changeId);

      expect(rolledBack).toEqual({
        changeId: expect.any(Number),
        proposalId: applied.proposalId,
        targets: [FEE],
      });
      expect(rolledBack.changeId).toBeGreaterThan(applied.changeId);
      const { rows } = await db.admin.query(
        "SELECT pg_get_functiondef('poistenie.fn_poplatok_upomienky'::regproc) AS definition",
      );
      expect(rows[0].definition).toBe(original);
    });

    it("refuses while a later Change touches the same target, then allows it in reverse order", async () => {
      const first = await applyFeeChange();
      const second = await applyFeeChange(await levelOneFeeProposal());

      await expect(changeControl.rollback(first.changeId)).rejects.toThrow(
        `Change ${second.changeId} touches function fn_poplatok_upomienky after this one; roll it back first`,
      );

      await changeControl.rollback(second.changeId);
      await changeControl.rollback(first.changeId);
      const fee = await db.admin.query("SELECT poistenie.fn_poplatok_upomienky(2) AS fee");
      expect(fee.rows).toEqual([{ fee: "5" }]);
    });

    it("refuses to roll back the same Change twice", async () => {
      const applied = await applyFeeChange();
      await changeControl.rollback(applied.changeId);

      await expect(changeControl.rollback(applied.changeId)).rejects.toThrow(
        `Change ${applied.changeId} is already rolled back`,
      );
    });

    it("names an unknown Change", async () => {
      await expect(changeControl.rollback(999_999)).rejects.toThrow("Unknown Change: 999999");
    });
  });
  describe("table targets", () => {
    async function applyAndRollBack(
      proposal: Omit<typeof reminderFeeProposal, "targets"> & {
        targets: { kind: "table"; name: string }[];
      },
      observe: string,
    ) {
      const stored = await changeControl.propose(proposal);
      const dryRun = await changeControl.dryRun(stored.proposalId, [{ label: "observe", observe }]);
      const applied = await changeControl.apply(stored.proposalId);
      const afterApply = (await db.admin.query(observe)).rows;
      await changeControl.rollback(applied.changeId);
      const afterRollback = (await db.admin.query(observe)).rows;
      return { stored, dryRun, afterApply, afterRollback };
    }

    it("applies and rolls back a lookup-data change (B10 coefficient 0.45)", async () => {
      const { stored, dryRun, afterApply, afterRollback } = await applyAndRollBack(
        {
          ...reminderFeeProposal,
          targets: [{ kind: "table", name: "bonus_malus_trieda" }],
          forwardSql: "UPDATE bonus_malus_trieda SET koeficient = 0.45 WHERE trieda = 'B10'",
          revertSql: "UPDATE bonus_malus_trieda SET koeficient = 0.50 WHERE trieda = 'B10'",
        },
        "SELECT koeficient::text FROM poistenie.bonus_malus_trieda WHERE trieda = 'B10'",
      );

      // Lookup rows are part of the table's Definition, so the diff shows the data change.
      expect(stored.definitionsBefore[0]?.definition).toContain(
        '"trieda": "B10", "poradie": 13, "koeficient": 0.50',
      );
      expect(stored.definitionsAfter[0]?.definition).toContain(
        '"trieda": "B10", "poradie": 13, "koeficient": 0.45',
      );
      expect(dryRun.verified).toBe(true);
      expect(afterApply).toEqual([{ koeficient: "0.45" }]);
      expect(afterRollback).toEqual([{ koeficient: "0.50" }]);
    });

    it("applies and rolls back a CHECK constraint change (claim status V_SETRENI)", async () => {
      const check = (states: string) =>
        `ALTER TABLE poistna_udalost DROP CONSTRAINT poistna_udalost_stav_check;
         ALTER TABLE poistna_udalost ADD CONSTRAINT poistna_udalost_stav_check CHECK (stav IN (${states}))`;
      const seedStates = "'NAHLASENA', 'V_LIKVIDACII', 'ZAMIETNUTA', 'UZAVRETA'";

      const { dryRun, afterApply, afterRollback } = await applyAndRollBack(
        {
          ...reminderFeeProposal,
          targets: [{ kind: "table", name: "poistna_udalost" }],
          forwardSql: check(`'NAHLASENA', 'V_SETRENI', 'V_LIKVIDACII', 'ZAMIETNUTA', 'UZAVRETA'`),
          revertSql: check(seedStates),
        },
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conname = 'poistna_udalost_stav_check'`,
      );

      expect(dryRun.verified).toBe(true);
      expect(afterApply[0].definition).toContain("V_SETRENI");
      expect(afterRollback[0].definition).not.toContain("V_SETRENI");
    });
  });
  describe("mcp_agent", () => {
    // ADR 0010: the database refuses every change that bypasses change_control.
    it.each([
      [
        "DDL on a routine",
        "CREATE OR REPLACE FUNCTION poistenie.fn_poplatok_upomienky(p_stupen int) RETURNS numeric LANGUAGE sql AS 'SELECT 0'",
      ],
      ["UPDATE of lookup data", "UPDATE poistenie.bonus_malus_trieda SET koeficient = 0.1"],
      ["a new object", "CREATE TABLE poistenie.tmp (id int)"],
      ["running SQL through the internal helper", "SELECT change_control.exec('SELECT 1')"],
      ["forging a verified Proposal", "UPDATE change_control.proposal SET status = 'verified'"],
    ])("gets permission denied for %s", async (_label, sql) => {
      await expect(pool.query(sql)).rejects.toMatchObject({ code: "42501" });
    });
  });
});

// Puts the seed's reminder-fee function back after a test changed it.
async function restoreFeeFunction(): Promise<void> {
  await db.admin.query(original);
}

// Every poistenie Definition and table row count, read as superuser.
async function snapshot(): Promise<unknown> {
  const { rows } = await db.admin.query(`
    SELECT 'routine' AS kind, p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS state
      FROM pg_proc p WHERE p.pronamespace = 'poistenie'::regnamespace
    UNION ALL
    SELECT 'view', c.relname, pg_get_viewdef(c.oid, true)
      FROM pg_class c WHERE c.relnamespace = 'poistenie'::regnamespace AND c.relkind = 'v'
    UNION ALL
    SELECT 'table', c.relname,
           (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM poistenie.%I', c.relname), false, true, '')))[1]::text
      FROM pg_class c WHERE c.relnamespace = 'poistenie'::regnamespace AND c.relkind = 'r'
    ORDER BY 1, 2`);
  return rows;
}
