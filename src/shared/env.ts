import { z } from "zod";
import { ConfigError } from "./errors.ts";

const positiveInt = z.coerce.number().int().positive();

const envSchema = z
  .object({
    ES_URL: z.url(),
    ES_USERNAME: z.string().min(1),
    ES_PASSWORD: z.string().min(1),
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
  })
  .refine((env) => env.CHUNK_OVERLAP_TOKENS < env.CHUNK_SIZE_TOKENS, {
    path: ["CHUNK_OVERLAP_TOKENS"],
    message: "must be smaller than CHUNK_SIZE_TOKENS",
  });

export type Env = z.infer<typeof envSchema>;

// The only reader of configuration: the composition root passes process.env, tests pass a literal.
export function parseEnv(source: Readonly<Record<string, string | undefined>>): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;

  // Name the variables and the rule only: values may be secrets, so they never reach the message.
  const problems = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  throw new ConfigError(`Invalid environment: ${problems.join("; ")}`);
}
