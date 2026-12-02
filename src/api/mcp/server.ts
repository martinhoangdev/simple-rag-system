import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseEnv } from "../../shared/env.ts";
import { createLogger } from "../../shared/logger.ts";
import { createEmbedder, openCorpus } from "../compose.ts";
import { createMcpServer } from "./mcp-server.ts";

// `pnpm mcp`: the read-only MCP server over stdio (docs/specs/mcp.md, ADR 0009).
const env = parseEnv(process.env);
// stdout carries the MCP protocol, so every log line goes to stderr.
const logger = createLogger(env.LOG_LEVEL, 2);

try {
  const { corpus, close } = await openCorpus(env);
  const server = createMcpServer({
    corpus,
    embedder: createEmbedder(env),
    minSimilarity: env.SEARCH_MIN_SIMILARITY,
    defaultK: env.SEARCH_DEFAULT_K,
    logger,
  });
  await server.connect(new StdioServerTransport());
  logger.info("mcp server listening on stdio");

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
