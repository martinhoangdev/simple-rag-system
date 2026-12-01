import { type Logger, pino } from "pino";

// pino JSON with IDs, counts and durations only. Document text, chunks, prompts, queries and
// filenames stay out of logs (AGENTS.md, ingestion spec "Privacy").
export function createLogger(level: string): Logger {
  return pino({ level, base: { service: "simple-rag-system" } });
}
