#!/bin/sh
# Roles for the procedure-change MCP server (docs/specs/procedure-change-mcp.md).
# A shell script because the mcp_agent password comes from the container environment.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v db="$POSTGRES_DB" -v mcp_password="${DEMO_PG_MCP_PASSWORD:?set DEMO_PG_MCP_PASSWORD}" <<'SQL'
-- Owns every demo object; nobody logs in as it.
CREATE ROLE poistenie_owner NOLOGIN;
GRANT CREATE ON DATABASE :"db" TO poistenie_owner;

-- The MCP server's login: reads everything, changes only through change_control (05).
CREATE ROLE mcp_agent LOGIN PASSWORD :'mcp_password';
SQL
