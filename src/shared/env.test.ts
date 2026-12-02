import { describe, expect, it } from "vitest";
import { parseElasticEnv, parseEnv, parseProceduresEnv } from "./env.ts";
import { ConfigError } from "./errors.ts";

const complete = {
  ES_URL: "http://127.0.0.1:9200",
  ES_USERNAME: "elastic",
  ES_PASSWORD: "es-secret-value",
  REDIS_URL: "redis://127.0.0.1:6379",
  REDIS_PASSWORD: "redis-secret-value",
  AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
  AZURE_OPENAI_API_KEY: "azure-secret-value",
  AZURE_OPENAI_API_VERSION: "2024-10-21",
  AZURE_OPENAI_EMBEDDING_DEPLOYMENT: "text-embedding-3-small",
  EMBEDDING_DIMS: "1536",
};

describe("parseEnv", () => {
  it("coerces numbers and applies the ingestion defaults from the spec", () => {
    const env = parseEnv(complete);

    expect(env.EMBEDDING_DIMS).toBe(1536);
    expect(env.EMBEDDING_BATCH_SIZE).toBe(64);
    expect(env.INGESTION_CONCURRENCY).toBe(2);
    expect(env.CHUNK_SIZE_TOKENS).toBe(500);
    expect(env.CHUNK_OVERLAP_TOKENS).toBe(75);
    expect(env.PORT).toBe(3000);
    expect(env.LOG_LEVEL).toBe("info");
  });

  it("ignores variables it does not define", () => {
    const env = parseEnv({ ...complete, HOME: "/home/someone" });

    expect(env).not.toHaveProperty("HOME");
  });

  it("names every invalid variable without echoing any value", () => {
    const { ES_PASSWORD: _, ...missingPassword } = complete;
    const source = { ...missingPassword, EMBEDDING_DIMS: "not-a-number" };

    const error = captureError(() => parseEnv(source));

    expect(error).toBeInstanceOf(ConfigError);
    expect(error.message).toContain("ES_PASSWORD");
    expect(error.message).toContain("EMBEDDING_DIMS");
    expect(error.message).not.toContain("not-a-number");
    expect(error.message).not.toContain("secret-value");
  });

  it("rejects a chunk overlap that is not smaller than the chunk size", () => {
    const error = captureError(() =>
      parseEnv({ ...complete, CHUNK_SIZE_TOKENS: "100", CHUNK_OVERLAP_TOKENS: "100" }),
    );

    expect(error).toBeInstanceOf(ConfigError);
    expect(error.message).toContain("CHUNK_OVERLAP_TOKENS");
  });
});

describe("parseElasticEnv", () => {
  it("reads the Elasticsearch connection without requiring the other variables", () => {
    const env = parseElasticEnv({
      ES_URL: "http://127.0.0.1:9200",
      ES_USERNAME: "elastic",
      ES_PASSWORD: "es-secret-value",
    });

    expect(env).toEqual({
      ES_URL: "http://127.0.0.1:9200",
      ES_USERNAME: "elastic",
      ES_PASSWORD: "es-secret-value",
    });
  });
});

describe("parseProceduresEnv", () => {
  const url = "postgres://mcp_agent:pg-secret-value@127.0.0.1:5434/poistovna";

  it("reads the demo database URL without requiring the other variables", () => {
    const env = parseProceduresEnv({ PROCEDURES_PG_URL: url });

    expect(env).toEqual({ PROCEDURES_PG_URL: url, LOG_LEVEL: "info" });
  });

  it("fails naming PROCEDURES_PG_URL when it is missing or not a Postgres URL", () => {
    for (const source of [{}, { PROCEDURES_PG_URL: "http://pg-secret-value@host" }]) {
      const error = captureError(() => parseProceduresEnv(source));

      expect(error).toBeInstanceOf(ConfigError);
      expect(error.message).toContain("PROCEDURES_PG_URL");
      expect(error.message).not.toContain("pg-secret-value");
    }
  });

  it("is not needed by the main server", () => {
    expect(() => parseEnv(complete)).not.toThrow();
  });
});

function captureError(fn: () => unknown): Error {
  try {
    fn();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("expected an error");
}
