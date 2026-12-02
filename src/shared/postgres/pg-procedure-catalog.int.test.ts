import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDemoDatabase, type DemoDatabase } from "./demo-database.ts";
import { PgProcedureCatalog } from "./pg-procedure-catalog.ts";

// Passwords come from .env (compose demo-postgres); the test never prints them.
process.loadEnvFile();

let db: DemoDatabase;
let pool: pg.Pool;
let catalog: PgProcedureCatalog;

beforeAll(async () => {
  db = await createDemoDatabase(process.env);
  pool = new pg.Pool({ connectionString: db.agentUrl });
  catalog = new PgProcedureCatalog(pool);
});

afterAll(async () => {
  await pool?.end();
  await db?.drop();
});

describe("PgProcedureCatalog", () => {
  it("finds the reminder-fee function by a word stem from a document", async () => {
    const objects = await catalog.findObjects({ terms: ["upomienk"], limit: 10 });

    expect(objects).toContainEqual(
      expect.objectContaining({
        kind: "function",
        name: "fn_poplatok_upomienky",
        signature: "p_stupen integer",
        score: 2,
      }),
    );
    // The procedure also inserts into upomienka, so it scores for both its name and its body.
    expect(objects[0]).toMatchObject({ kind: "procedure", name: "sp_vytvor_upomienky", score: 3 });
  });

  describe("getObject", () => {
    it("returns a routine's Definition with the objects its body names, both ways", async () => {
      const procedure = await catalog.getObject("procedure", "sp_vytvor_upomienky");

      expect(procedure.definition).toContain(
        "CREATE OR REPLACE PROCEDURE poistenie.sp_vytvor_upomienky",
      );
      expect(procedure.references).toEqual([
        "fn_poplatok_upomienky",
        "fn_zostatok_predpisu",
        "predpis",
        "upomienka",
      ]);

      const fee = await catalog.getObject("function", "fn_poplatok_upomienky");
      expect(fee.referencedBy).toEqual(["sp_vytvor_upomienky"]);
    });

    it("returns the views that depend on a view", async () => {
      const view = await catalog.getObject("view", "v_prehlad_sprostredkovatelov");

      expect(view.definition).toMatch(
        /^CREATE OR REPLACE VIEW poistenie\.v_prehlad_sprostredkovatelov AS\n/,
      );
      expect(view.referencedBy).toEqual(["v_top_sprostredkovatelia"]);
    });

    it("names an unknown object", async () => {
      await expect(catalog.getObject("function", "sp_vytvor_upomienky")).rejects.toThrow(
        "Unknown function: sp_vytvor_upomienky",
      );
    });
  });

  describe("getTable", () => {
    it("returns columns, constraints and sample rows in primary-key order", async () => {
      const table = await catalog.getTable("bonus_malus_trieda", 2);

      expect(table).toEqual({
        name: "bonus_malus_trieda",
        rowCount: 13,
        columns: [
          { name: "trieda", type: "text", nullable: false },
          { name: "poradie", type: "integer", nullable: false },
          { name: "koeficient", type: "numeric(4,2)", nullable: false },
        ],
        constraints: [
          { name: "bonus_malus_trieda_pkey", definition: "PRIMARY KEY (trieda)" },
          { name: "bonus_malus_trieda_poradie_key", definition: "UNIQUE (poradie)" },
        ],
        rows: [
          { trieda: "B1", poradie: 4, koeficient: 0.95 },
          { trieda: "B10", poradie: 13, koeficient: 0.5 },
        ],
      });
    });

    it("names an unknown table", async () => {
      await expect(catalog.getTable("v_dlznici", 0)).rejects.toThrow("Unknown table: v_dlznici");
    });
  });
});
