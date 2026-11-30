import { Client } from "@elastic/elasticsearch";
import type { ElasticEnv } from "../env.ts";

export function createElasticClient(env: ElasticEnv): Client {
  return new Client({
    node: env.ES_URL,
    auth: { username: env.ES_USERNAME, password: env.ES_PASSWORD },
  });
}
