import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseProceduresEnv } from "../../shared/env.ts";
import { createLogger } from "../../shared/logger.ts";
import { openProcedurePorts } from "../compose.ts";
import { createProceduresMcpServer } from "./procedures-mcp-server.ts";

// `pnpm mcp:procedures`: the pg-procedures MCP server over stdio (docs/specs/procedure-change-mcp.md).
// stdout carries the MCP protocol, so every log line goes to stderr.
const logger = createLogger("info", 2);

try {
  const env = parseProceduresEnv(process.env);
  logger.level = env.LOG_LEVEL;
  const { catalog, changeControl, close } = await openProcedurePorts(env);
  const server = createProceduresMcpServer({ catalog, changeControl, logger });
  await server.connect(new StdioServerTransport());
  logger.info("pg-procedures mcp server listening on stdio");

  const shutdown = async () => {
    await server.close();
    await close();
    process.exit(0);
  };
  process.stdin.once("close", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
} catch (error) {
  logger.fatal({ error: error instanceof Error ? error.message : String(error) }, "startup failed");
  process.exit(1);
}
