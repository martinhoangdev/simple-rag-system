import { type Logger, pino } from "pino";

// pino JSON with IDs, counts and durations only. Document text, chunks, prompts, queries and
// filenames stay out of logs (AGENTS.md, ingestion spec "Privacy").
// `fd` 2 is for the MCP server, whose stdout carries the protocol only.
export function createLogger(level: string, fd: 1 | 2 = 1): Logger {
  return pino({ level, base: { service: "simple-rag-system" } }, pino.destination(fd));
}
