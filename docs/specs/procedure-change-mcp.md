# Procedure-change MCP server

A local MCP server, `pg-procedures`, over the synthetic demo database in `demo/procedure-change/`. It finds **Database objects**, stores **Proposals**, runs **Dry runs** and applies or rolls back **Changes**. The approval flow around it lives in the `change-procedure` Claude Code skill, kept at user level outside the repo; this server makes the flow enforceable: the database changes only through a **Proposal** that passed a **Dry run**, and every **Change** is recorded and reversible ([ADR 0010](../adr/0010-change-control-in-the-database.md)). Terms are defined in [`GLOSSARY.md`](../../GLOSSARY.md).

## Scope

In scope: a stdio MCP server with seven tools, a `change_control` schema in the demo database that holds the **Proposal** state machine, two database roles, and the seed changes they need.

Out of scope: other database engines, an approval UI in the web app, Streamable HTTP, auth, several concurrent users, objects outside the `poistenie` schema, restoring sequence values after a **Dry run**.

Data rule: the demo database holds synthetic data only. The server is not pointed at any client database.

## Running

- `docker compose --profile demo up -d demo-postgres` (the database, `127.0.0.1:5434`).
- `pnpm mcp:procedures` runs `node --env-file=.env src/api/mcp/procedures-server.ts` over stdio.
- `.mcp.json` registers it as `pg-procedures`.
- `.claude/settings.json` allows `find_objects`, `get_object`, `get_table`, `propose_change` and `dry_run` without a prompt. `apply_change` and `rollback_change` stay unlisted, so Claude Code asks before each call.
- stdout carries the protocol only; pino writes to stderr.

## Database

### Roles

| Role | Login | Rights |
|---|---|---|
| `poistenie_owner` | no | owns every object in `poistenie` and `change_control`; the seed runs as this role (`SET ROLE`) |
| `mcp_agent` | yes, password `DEMO_PG_MCP_PASSWORD` | `USAGE` on `poistenie`, `SELECT` on its tables and views, `EXECUTE` on the `change_control` functions; no `CREATE`, owns nothing |

The server connects as `mcp_agent`. It can read everything and change nothing directly; the `change_control` functions are `SECURITY DEFINER`, owned by `poistenie_owner`, with a pinned `search_path` and `statement_timeout = 10s`.

### Seed changes

- `00-roles.sh` creates both roles; it is a shell script because it reads `DEMO_PG_MCP_PASSWORD` from the container environment. `compose.yaml` passes the variable.
- `01` to `04` start with `SET ROLE poistenie_owner`.
- `05-change-control.sql` creates the `change_control` schema below.

### `change_control` schema

```
proposal(
  id serial, created_at timestamptz,
  status text,                 -- proposed | verified | applied | rolled_back
  targets jsonb,               -- [{ kind, name }]
  forward_sql text,            -- the change, one or more statements
  revert_sql text,             -- undoes forward_sql
  rationale text,
  source_chunk_ids text[],
  definitions_before jsonb,    -- target definitions when proposed
  definitions_after jsonb,     -- target definitions with forward_sql applied
  verified_at timestamptz
)
change_log(
  id serial, proposal_id int, action text,   -- apply | rollback
  at timestamptz, definitions jsonb          -- target definitions after the action
)
```

A **Proposal** is immutable after creation; a different change is a new **Proposal**.

**Definition** of a target, used for diffs, staleness and revert checks:

| `kind` | Definition |
|---|---|
| `function`, `procedure` | `pg_get_functiondef` |
| `view` | `CREATE OR REPLACE VIEW` built from `pg_get_viewdef` |
| `table` | columns, types, constraints (`pg_get_constraintdef`), and all rows ordered by primary key when the table has at most 200 rows |
| absent object | `null` (a target created by the **Proposal**) |

Functions:

Each function returns `jsonb` and signals refusals with its own SQLSTATE (`CC001` unknown **Proposal**, `CC002` to `CC004` refused step, `CC005` unknown **Change**, `CC010` agent SQL error), which the adapter maps to `AppError` subclasses. Only these four entry points are executable, and only by `mcp_agent`; the helpers are revoked from `PUBLIC`.

1. `propose(targets, forward_sql, revert_sql, rationale, source_chunk_ids) -> { proposalId, definitionsBefore, definitionsAfter }`: records `definitions_before`, runs `forward_sql` in a subtransaction, records `definitions_after`, rolls the subtransaction back. A SQL error rejects the **Proposal** and returns the Postgres message.
2. `dry_run(id, cases) -> jsonb`: in one subtransaction that is always rolled back:
   1. run every **Test case** and record `before`,
   2. run `forward_sql`, run every case, record `after`,
   3. run `revert_sql`, run every case, record `reverted`, and compare the target definitions with `definitions_before`.

   Each case runs inside its own savepoint, so cases do not see each other's writes. When every case ran and the revert restored both the definitions and the `before` results, the **Proposal** becomes `verified`.
3. `apply(id) -> { changeId, proposalId, targets }`: only from `verified`, and only when the current target definitions still equal `definitions_before`. Runs `forward_sql` and logs the result.
4. `rollback(change_id) -> { changeId, proposalId, targets }`: only for an `apply` entry not rolled back yet, whose targets no later `apply` that is still applied touched. Runs `revert_sql` and logs the result.

## Tools

Outputs go to `structuredContent` with a declared `outputSchema`, and to a text block for clients that read only text.

### `find_objects`

Input: `{ terms: string[] /* 1 to 10, each 1 to 100 chars */; kinds?: Kind[]; limit?: number /* 1 to 30, default 10 */ }`.

Searches `poistenie` case-insensitively in object names, routine bodies, view definitions, column names and constraint definitions. Score: 2 per term in the name, 1 per term elsewhere, highest first.

Output: `{ objects: [{ kind, name, signature?, score, matches: [{ line, text }] /* up to 3 */ }] }`.

### `get_object`

Input: `{ kind: "function" | "procedure" | "view"; name: string }`.

Output: `{ kind, name, definition, references: string[], referencedBy: string[] }`. `referencedBy` for a view comes from `pg_depend`; for routines both lists come from matching `poistenie` object names in the definition text, because Postgres does not track references inside PL/pgSQL bodies.

### `get_table`

Input: `{ name: string; sampleRows?: number /* 0 to 50, default 10 */ }`.

Output: `{ name, rowCount, columns: [{ name, type, nullable, default? }], constraints: [{ name, definition }], rows }`.

### `propose_change`

Input:

```ts
{
  targets: { kind: Kind; name: string }[];   // 1 to 5
  forwardSql: string;                        // 1 to 20 000 chars
  revertSql: string;                         // 1 to 20 000 chars
  rationale: string;                         // 1 to 2 000 chars
  sourceChunkIds: string[];                  // 1 to 20, from the simple-rag `search` tool
}
```

Output: `{ proposalId, diff }`. `diff` is a unified diff of `definitions_before` and `definitions_after` per target, built in `src/procedure-change/`.

### `dry_run`

Input:

```ts
{
  proposalId: number;
  cases: {                    // 1 to 30
    label: string;            // 1 to 200 chars
    run?: string;             // optional statement executed first, e.g. a CALL
    observe: string;          // a SELECT whose rows are compared
  }[];
}
```

Output:

```json
{
  "proposalId": 12,
  "verified": true,
  "revertRestoredDefinitions": true,
  "cases": [
    {
      "label": "vek 70",
      "before": [{ "fn_koeficient_veku": 1.10 }],
      "after": [{ "fn_koeficient_veku": 1.25 }],
      "changed": true,
      "revertRestored": true,
      "truncated": false
    }
  ]
}
```

At most 50 rows per `observe`; `truncated` says when more existed. A case that fails carries `error` with the Postgres message instead of rows, and the **Proposal** stays `proposed`.

The text block renders one row per case: label, before, after, and a mark for changed cases.

### `apply_change`

Input: `{ proposalId: number }`. Output: `{ changeId, proposalId, targets }`.

### `rollback_change`

Input: `{ changeId: number }`. Output: `{ changeId /* the rollback entry */, proposalId, targets }`.

### Errors

Tool errors return `isError: true` with a one-line message:

| Case | Message |
|---|---|
| Invalid input | the zod issue, from the SDK |
| Unknown object or **Proposal** | `Unknown <kind>: <name>` / `Unknown Proposal: <id>` |
| SQL error in `forwardSql`, `revertSql` or a case | `SQL error: <Postgres message>` |
| Apply without a passed **Dry run** | `Proposal <id> has not passed a Dry run` |
| Target changed since the **Proposal** | `Proposal <id> is stale: <targets> changed since it was proposed` |
| Rollback blocked by a later **Change** | `Change <id> touches <targets> after this one; roll it back first` |
| Rollback of a rolled-back **Change** | `Change <id> is already rolled back` |
| Unknown **Change** | `Unknown Change: <id>` |
| Any other failure | `Procedure change failed; see server logs.` |

Postgres messages are returned because the database is synthetic and the agent needs them to fix its SQL.

## Configuration

| Variable | Note |
|---|---|
| `PROCEDURES_PG_URL` | `postgres://mcp_agent:...@127.0.0.1:5434/poistovna`; required by `procedures-server.ts` only |
| `DEMO_PG_MCP_PASSWORD` | `mcp_agent` password, read by `compose.yaml` |
| `DEMO_PG_PASSWORD` | superuser password, used by `compose.yaml` and integration tests |

`env.ts` reads `PROCEDURES_PG_URL` in its own `parseProceduresEnv` (with `LOG_LEVEL`), so the HTTP server and `simple-rag` start without it; `procedures-server.ts` fails at startup when it is missing or when the database refuses the login.

## Code placement

| Concern | Location |
|---|---|
| Roles, `change_control` schema and functions | `demo/procedure-change/db/` |
| `ProcedureCatalog` and `ChangeControl` ports, diff, case schema | `src/procedure-change/` |
| `PgProcedureCatalog`, `PgChangeControl`; the only code importing `pg` (they fit the ports structurally) | `src/shared/postgres/` |
| MCP server, tool schemas, error mapping, text rendering | `src/api/mcp/procedures-mcp-server.ts`, `procedures-server.ts` |
| Env | `src/shared/env.ts`, `.env.example` |

`AGENTS.md` gains the two new modules in its layout. Imports flow `api -> procedure-change -> shared`; `procedure-change` does not import `ingestion` or `retrieval`, and the link to the Corpus is only the `sourceChunkIds` the agent passes.

## Privacy

Logs carry the tool name, `proposalId`, `changeId`, counts and durations. SQL text and case results stay out of logs.

## Tests

- Unit: diff rendering; case and target schemas; the MCP adapter over the SDK's in-memory transport with fake ports: output schemas, text blocks, every error row above.
- Integration (`*.int.test.ts`, compose `demo-postgres`): each test file creates its own database, runs the seed into it and drops it afterwards.
  - `find_objects` finds `fn_poplatok_upomienky` by `upomienk`.
  - `propose_change` with a syntax error is rejected with the Postgres message; a valid one returns the diff.
  - `dry_run` of the reminder-fee change shows level 2 going from 5 to 7, level 1 unchanged, and becomes `verified`.
  - A `revertSql` that does not restore the definition leaves the **Proposal** `proposed`.
  - After a **Dry run** the database is identical: definitions and row counts match the seed.
  - `apply_change` without a **Dry run** fails; after one it changes the definition; after the target changed elsewhere it fails as stale.
  - `rollback_change` restores the definition; it fails when a later **Change** touched the same target.
  - Data and constraint changes: the B10 coefficient update and the new claim status apply and roll back.
  - `mcp_agent` gets `permission denied` on direct DDL and on `UPDATE`.
- `pnpm eval` does not apply: retrieval is unchanged.
