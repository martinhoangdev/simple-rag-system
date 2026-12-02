import type pg from "pg";
import { z } from "zod";
import { UnknownObjectError } from "../errors.ts";

const SCHEMA = "poistenie";
const MAX_MATCHES = 3;

const kindSchema = z.enum(["function", "procedure", "view", "table"]);
type Kind = z.infer<typeof kindSchema>;

// One searchable Database object: its name plus the text that is not its name
// (routine body, view query, or a table's columns and constraints).
const searchableRowSchema = z.object({
  kind: kindSchema,
  name: z.string(),
  signature: z.string().nullable(),
  body: z.string(),
});

const SEARCHABLE_SQL = `
  SELECT CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END AS kind,
         p.proname AS name,
         pg_get_function_identity_arguments(p.oid) AS signature,
         p.prosrc AS body
    FROM pg_proc p
   WHERE p.pronamespace = $1::regnamespace AND p.prokind IN ('f', 'p')
  UNION ALL
  SELECT 'view', c.relname, NULL, pg_get_viewdef(c.oid, true)
    FROM pg_class c
   WHERE c.relnamespace = $1::regnamespace AND c.relkind = 'v'
  UNION ALL
  SELECT 'table', c.relname, NULL,
         concat_ws(E'\\n',
           (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod), E'\\n' ORDER BY a.attnum)
              FROM pg_attribute a
             WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped),
           (SELECT string_agg('CONSTRAINT ' || k.conname || ' ' || pg_get_constraintdef(k.oid), E'\\n' ORDER BY k.conname)
              FROM pg_constraint k
             WHERE k.conrelid = c.oid))
    FROM pg_class c
   WHERE c.relnamespace = $1::regnamespace AND c.relkind = 'r'
`;

type SearchableRow = z.infer<typeof searchableRowSchema>;

const DEFINITION_SQL = `
  SELECT CASE WHEN $2::text = 'view' THEN
           (SELECT format(E'CREATE OR REPLACE VIEW %s.%I AS\\n%s', $1::text, c.relname, pg_get_viewdef(c.oid, true))
              FROM pg_class c
             WHERE c.relnamespace = $1::regnamespace AND c.relname = $3::text AND c.relkind = 'v')
         ELSE
           (SELECT string_agg(pg_get_functiondef(p.oid), E'\\n' ORDER BY pg_get_function_identity_arguments(p.oid))
              FROM pg_proc p
             WHERE p.pronamespace = $1::regnamespace AND p.proname = $3::text
               AND p.prokind = CASE $2::text WHEN 'procedure' THEN 'p' ELSE 'f' END)
         END AS definition
`;

const DEPENDENT_VIEWS_SQL = `
  SELECT DISTINCT dependent.relname AS name
    FROM pg_depend d
    JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
    JOIN pg_class dependent ON dependent.oid = r.ev_class
   WHERE d.refobjid = to_regclass(format('%I.%I', $1::text, $2::text))
     AND dependent.oid <> d.refobjid
   ORDER BY 1
`;

const TABLE_SQL = `
  SELECT c.oid::regclass::text AS relation,
         coalesce((SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY array_position(i.indkey::int2[], a.attnum))
                     FROM pg_index i
                     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
                    WHERE i.indrelid = c.oid AND i.indisprimary), '1') AS "order",
         (SELECT json_agg(json_build_object(
                   'name', a.attname,
                   'type', format_type(a.atttypid, a.atttypmod),
                   'nullable', NOT a.attnotnull,
                   'default', pg_get_expr(d.adbin, d.adrelid)) ORDER BY a.attnum)
            FROM pg_attribute a
            LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
           WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
         coalesce((SELECT json_agg(json_build_object('name', k.conname, 'definition', pg_get_constraintdef(k.oid))
                                   ORDER BY k.conname)
                     FROM pg_constraint k
                    WHERE k.conrelid = c.oid), '[]') AS constraints
    FROM pg_class c
   WHERE c.relnamespace = $1::regnamespace AND c.relname = $2 AND c.relkind = 'r'
`;

const tableRowSchema = z.object({
  relation: z.string(),
  order: z.string(),
  columns: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      nullable: z.boolean(),
      default: z.string().nullable(),
    }),
  ),
  constraints: z.array(z.object({ name: z.string(), definition: z.string() })),
});

type ObjectKind = "function" | "procedure" | "view";

export type ObjectDetail = {
  kind: ObjectKind;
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

export type FoundObject = {
  kind: Kind;
  name: string;
  signature?: string;
  score: number;
  matches: { line: number; text: string }[];
};

// Reads the demo schema as mcp_agent; the only reader of Postgres catalogs for procedure-change.
export class PgProcedureCatalog {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async getObject(kind: ObjectKind, name: string): Promise<ObjectDetail> {
    const { rows } = await this.pool.query(DEFINITION_SQL, [SCHEMA, kind, name]);
    const definition = z.object({ definition: z.string().nullable() }).parse(rows[0]).definition;
    if (definition === null) throw new UnknownObjectError(kind, name);

    const objects = await this.searchable();
    const self = objects.filter((object) => object.name === name);
    const others = objects.filter((object) => object.name !== name);
    const ownText = self.map((object) => object.body).join("\n");

    // Postgres does not track references inside PL/pgSQL bodies, so routines match names in text.
    const references = others.filter((object) => namesObject(ownText, object.name));
    const referencedBy = others.filter(
      (object) => object.kind !== "table" && namesObject(object.body, name),
    );
    const dependentViews = kind === "view" ? await this.dependentViews(name) : [];

    return {
      kind,
      name,
      definition,
      references: uniqueSorted(references.map((object) => object.name)),
      referencedBy: uniqueSorted([...referencedBy.map((object) => object.name), ...dependentViews]),
    };
  }

  async getTable(name: string, sampleRows: number): Promise<TableDetail> {
    const { rows } = await this.pool.query(TABLE_SQL, [SCHEMA, name]);
    const table = tableRowSchema.nullable().parse(rows[0] ?? null);
    if (table === null) throw new UnknownObjectError("table", name);

    // relation and order come from quote_ident/regclass in TABLE_SQL, so they are safe to splice.
    const count = await this.pool.query(`SELECT count(*)::int AS n FROM ${table.relation}`);
    const sample = await this.pool.query(
      `SELECT to_jsonb(t) AS row FROM ${table.relation} t ORDER BY ${table.order} LIMIT $1`,
      [sampleRows],
    );

    return {
      name,
      rowCount: z.object({ n: z.number() }).parse(count.rows[0]).n,
      columns: table.columns.map((column) => ({
        name: column.name,
        type: column.type,
        nullable: column.nullable,
        ...(column.default !== null && { default: column.default }),
      })),
      constraints: table.constraints,
      rows: z
        .array(z.object({ row: z.record(z.string(), z.unknown()) }))
        .parse(sample.rows)
        .map((r) => r.row),
    };
  }

  private async searchable(): Promise<SearchableRow[]> {
    const { rows } = await this.pool.query(SEARCHABLE_SQL, [SCHEMA]);
    return z.array(searchableRowSchema).parse(rows);
  }

  private async dependentViews(name: string): Promise<string[]> {
    const { rows } = await this.pool.query(DEPENDENT_VIEWS_SQL, [SCHEMA, name]);
    return z
      .array(z.object({ name: z.string() }))
      .parse(rows)
      .map((row) => row.name);
  }

  async findObjects(query: {
    terms: string[];
    kinds?: Kind[];
    limit: number;
  }): Promise<FoundObject[]> {
    const terms = query.terms.map((term) => term.toLowerCase());

    return (await this.searchable())
      .filter((row) => !query.kinds || query.kinds.includes(row.kind))
      .map((row) => scoreObject(row, terms))
      .filter((found) => found.score > 0)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .slice(0, query.limit);
  }
}

// 2 per term in the name, 1 per term anywhere else (spec: find_objects).
function scoreObject(row: SearchableRow, terms: string[]): FoundObject {
  const name = row.name.toLowerCase();
  const body = row.body.toLowerCase();
  const score = terms.reduce(
    (sum, term) => sum + (name.includes(term) ? 2 : 0) + (body.includes(term) ? 1 : 0),
    0,
  );
  const matches = row.body
    .split("\n")
    .map((text, index) => ({ line: index + 1, text: text.trim() }))
    .filter(({ text }) => terms.some((term) => text.toLowerCase().includes(term)))
    .slice(0, MAX_MATCHES);

  return {
    kind: row.kind,
    name: row.name,
    ...(row.signature !== null && { signature: row.signature }),
    score,
    matches,
  };
}

// Whole identifier only: predpis must not match inside fn_zostatok_predpisu.
function namesObject(text: string, name: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`, "i").test(text);
}

function uniqueSorted(names: string[]): string[] {
  return [...new Set(names)].sort();
}
