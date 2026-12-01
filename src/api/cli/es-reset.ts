import { flushCorpus } from "../../ingestion/delete-documents.ts";
import { parseEnv } from "../../shared/env.ts";
import { createLogger } from "../../shared/logger.ts";
import { openInfrastructure, UPLOAD_TEMP_DIR } from "../compose.ts";

// `pnpm es:reset`: the same Flush as `DELETE /api/documents`.
const env = parseEnv(process.env);
const { corpus, queue, close } = await openInfrastructure(env, createLogger(env.LOG_LEVEL));
try {
  await flushCorpus({ corpus, queue, tempDir: UPLOAD_TEMP_DIR });
  console.log("Corpus flushed");
} finally {
  await close();
}
