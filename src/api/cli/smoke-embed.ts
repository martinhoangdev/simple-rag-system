import { parseEnv } from "../../shared/env.ts";
import { createEmbedder } from "../compose.ts";

// `pnpm smoke:embed`: one real Azure OpenAI call, to check credentials and dims by hand.
const embedder = createEmbedder(parseEnv(process.env));
const [vector] = await embedder.embed(["Synthetic smoke test sentence."]);
console.log(`model=${embedder.model} dims=${vector?.length ?? 0}`);
