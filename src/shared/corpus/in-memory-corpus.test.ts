import { describeCorpusContract } from "./corpus-contract.ts";
import { InMemoryCorpus } from "./in-memory-corpus.ts";

describeCorpusContract("InMemoryCorpus", async ({ dims, now }) => ({
  corpus: new InMemoryCorpus({ dims, now }),
  dispose: async () => {},
}));
