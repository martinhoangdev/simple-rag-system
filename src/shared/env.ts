import { z } from "zod";
import { ConfigError } from "./errors.ts";

const positiveInt = z.coerce.number().int().positive();

const logLevelSchema = z
  .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
  .default("info");

const elasticEnvShape = {
  ES_URL: z.url(),
  ES_USERNAME: z.string().min(1),
  ES_PASSWORD: z.string().min(1),
};

const envSchema = z
  .object({
    ...elasticEnvShape,
    REDIS_URL: z.url(),
    REDIS_PASSWORD: z.string().min(1),
    AZURE_OPENAI_ENDPOINT: z.url(),
    AZURE_OPENAI_API_KEY: z.string().min(1),
    AZURE_OPENAI_API_VERSION: z.string().min(1),
    AZURE_OPENAI_EMBEDDING_DEPLOYMENT: z.string().min(1),
    EMBEDDING_DIMS: positiveInt,
    EMBEDDING_BATCH_SIZE: positiveInt.default(64),
    INGESTION_CONCURRENCY: positiveInt.default(2),
    CHUNK_SIZE_TOKENS: positiveInt.default(500),
    CHUNK_OVERLAP_TOKENS: z.coerce.number().int().nonnegative().default(75),
    AZURE_OPENAI_CHAT_DEPLOYMENT: z.string().min(1).default("gpt-6.1-sol"),
    ANSWER_CONTEXT_CHUNKS: positiveInt.default(8),
    ANSWER_MAX_OUTPUT_TOKENS: positiveInt.default(2000),
    // Provisional until the first `pnpm eval` sweep sets it from data (ADR 0008).
    SEARCH_MIN_SIMILARITY: z.coerce.number().min(-1).max(1).default(0.3),
    SEARCH_DEFAULT_K: positiveInt.max(20).default(8),
    PORT: positiveInt.default(3000),
    LOG_LEVEL: logLevelSchema,
  })
  .refine((env) => env.CHUNK_OVERLAP_TOKENS < env.CHUNK_SIZE_TOKENS, {
    path: ["CHUNK_OVERLAP_TOKENS"],
    message: "must be smaller than CHUNK_SIZE_TOKENS",
  });

export type Env = z.infer<typeof envSchema>;

// The only reader of configuration: the composition root passes process.env, tests pass a literal.
export function parseEnv(source: Readonly<Record<string, string | undefined>>): Env {
  return parseWith(envSchema, source);
}

const elasticEnvSchema = z.object(elasticEnvShape);
export type ElasticEnv = z.infer<typeof elasticEnvSchema>;

// For tools and integration tests that talk to Elasticsearch only and must not demand Azure keys.
export function parseElasticEnv(source: Readonly<Record<string, string | undefined>>): ElasticEnv {
  return parseWith(elasticEnvSchema, source);
}

const redisEnvSchema = z.object({ REDIS_URL: z.url(), REDIS_PASSWORD: z.string().min(1) });
export type RedisEnv = z.infer<typeof redisEnvSchema>;

// For integration tests that need the queue but no Azure keys.
export function parseRedisEnv(source: Readonly<Record<string, string | undefined>>): RedisEnv {
  return parseWith(redisEnvSchema, source);
}

const proceduresEnvSchema = z.object({
  PROCEDURES_PG_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  LOG_LEVEL: logLevelSchema,
});
export type ProceduresEnv = z.infer<typeof proceduresEnvSchema>;

// For the pg-procedures MCP server: the demo database only, no Elasticsearch, Redis or Azure.
// Kept out of parseEnv, so the HTTP server and simple-rag start without it.
export function parseProceduresEnv(
  source: Readonly<Record<string, string | undefined>>,
): ProceduresEnv {
  return parseWith(proceduresEnvSchema, source);
}

function parseWith<T extends z.ZodType>(
  schema: T,
  source: Readonly<Record<string, string | undefined>>,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;

  // Name the variables and the rule only: values may be secrets, so they never reach the message.
  const problems = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  throw new ConfigError(`Invalid environment: ${problems.join("; ")}`);
}
