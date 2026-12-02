import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { z } from "zod";

const SEED_DIR = join(import.meta.dirname, "../../../demo/procedure-change/db");

const demoEnvSchema = z.object({
  DEMO_PG_PASSWORD: z.string().min(1),
  DEMO_PG_MCP_PASSWORD: z.string().min(1),
});

export type DemoDatabase = {
  // Connection string for mcp_agent, the role the MCP server uses.
  agentUrl: string;
  // Superuser connection to the same database, for arranging state the agent cannot.
  admin: pg.Client;
  drop: () => Promise<void>;
};

// Integration tests only: a fresh copy of the demo database seeded from demo/procedure-change/db,
// so each test file works on its own data. The roles come from 00-roles.sh in the compose container.
export async function createDemoDatabase(
  source: Readonly<Record<string, string | undefined>>,
): Promise<DemoDatabase> {
  const env = demoEnvSchema.parse(source);
  const name = `poistovna_test_${randomUUID().replaceAll("-", "")}`;
  const url = (user: string, password: string, db: string) =>
    `postgres://${user}:${encodeURIComponent(password)}@127.0.0.1:5434/${db}`;

  const server = new pg.Client(url("postgres", env.DEMO_PG_PASSWORD, "postgres"));
  await server.connect();
  await server.query(`CREATE DATABASE ${name}`);
  await server.query(`GRANT CREATE ON DATABASE ${name} TO poistenie_owner`);

  const admin = new pg.Client(url("postgres", env.DEMO_PG_PASSWORD, name));
  await admin.connect();
  const files = (await readdir(SEED_DIR)).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files) {
    await admin.query(await readFile(join(SEED_DIR, file), "utf8"));
    await admin.query("RESET ROLE; RESET search_path");
  }

  return {
    agentUrl: url("mcp_agent", env.DEMO_PG_MCP_PASSWORD, name),
    admin,
    drop: async () => {
      await admin.end();
      await server.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await server.end();
    },
  };
}
