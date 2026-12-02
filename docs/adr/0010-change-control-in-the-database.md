# Change control lives in the database, behind our own thin MCP server

The procedure-change demo lets an agent change Postgres routines, views and lookup data, and a person must approve each step. We put the **Proposal** state machine (propose, **Dry run**, apply, rollback) into `SECURITY DEFINER` functions in a `change_control` schema, and give the MCP server a role that can read but not write. The database then refuses any change that did not pass a **Dry run**, whatever the agent or the server code does. On top sits our own MCP server with one tool per action, so Claude Code can allow reads silently and ask before every `apply_change` and `rollback_change`.

## Considered Options

- **A ready-made Postgres MCP server** (e.g. Postgres MCP Pro) over the same `change_control` functions: no server code, but every action is the same `execute_sql` tool, so the permission prompt cannot tell a read from an apply.
- **A ready-made server with write access and the gates only in the skill:** the approval would rest on the agent following its prompt.
- **The state machine in TypeScript:** easier to unit-test, but a bug or a direct SQL call could bypass it; in the database the guarantee holds for any client.

## Consequences

- Agent-written case SQL runs as the object owner inside a transaction that is always rolled back. Effects outside transactions (sequence values) persist. Acceptable on synthetic data only.
- Moving to SQL Server or Oracle means rewriting `change_control` for that engine.
