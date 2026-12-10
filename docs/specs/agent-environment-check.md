# Spec: check the Copilot agent environment

[Issue #4](https://github.com/martinhoangdev/simple-rag-system/issues/4)

Check that the Copilot cloud agent's environment can do what real spec work will need: reach the compose containers, call Azure OpenAI for embeddings and generation, and talk to the local MCP server. Nothing gets built. The output is a report.

## Scope

In scope: running checks and recording their results.

Out of scope: production code, tests, changes to config or CI. When a check fails, record what happened and go on; do not fix it.

Data rule: never print, log or commit a secret value (`AZURE_OPENAI_API_KEY`, passwords). Report a secret only as "set" or "empty". `.env` stays uncommitted.

## Acceptance criteria

- **AC1 Containers.** Elasticsearch answers `_cluster/health` with status green or yellow, using the credentials in `.env`. Redis answers `PING` with `PONG`. The demo Postgres answers `pg_isready`.
- **AC2 Configuration.** `.env` has a non-empty `AZURE_OPENAI_API_KEY`, and `AZURE_OPENAI_ENDPOINT` is not the `.env.example` placeholder.
- **AC3 Embeddings.** `pnpm smoke:embed` prints `dims=1536`.
- **AC4 Generation.** One chat completion against `AZURE_OPENAI_CHAT_DEPLOYMENT`, prompt "Reply with the single word OK", returns a non-empty answer. Use the endpoint, API version and deployment from `.env`.
- **AC5 MCP over stdio.** `pnpm --silent mcp` accepts an MCP `initialize` followed by `tools/list` on stdin, and the tool list contains `search` and `list_documents`.
- **AC6 MCP as a tool.** If a `simple-rag` MCP server is available to you as a tool, call `list_documents` and report the count. If it is not available, report that.
- **AC7 Suites.** `pnpm check`, `pnpm test` and `pnpm test:int` pass.

## Plan

- [x] Containers (AC1)
- [x] Configuration (AC2)
- [x] Embeddings (AC3)
- [x] Generation (AC4)
- [x] MCP over stdio (AC5)
- [x] MCP as a tool (AC6)
- [ ] Suites (AC7)

## Report

In the pull request description, add a table `AC | Command | Result (pass/fail) | Evidence`. Evidence is a short excerpt of the output with secrets removed, or the error message for a failure. For a failure, add one line on the likely cause, for example a firewall block, a missing secret or a container that did not start.
