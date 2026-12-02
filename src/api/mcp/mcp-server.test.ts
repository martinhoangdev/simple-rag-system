import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { FakeEmbedder } from "../../shared/ai/fake-embedder.ts";
import {
  chunk,
  documentId,
  newDocument,
  readyDocument,
} from "../../shared/corpus/corpus-contract.ts";
import { InMemoryCorpus } from "../../shared/corpus/in-memory-corpus.ts";
import { createMcpServer, type McpDeps } from "./mcp-server.ts";

const DIMS = 4;
const TEXT = "What is the deductible?";
// Cosine to the TEXT vector: on-topic 1, near 0.8.
const ON_TOPIC = [1, 0, 0, 0];
const NEAR = [0.8, 0.6, 0, 0];

let corpus: InMemoryCorpus;
let client: Client;

beforeEach(() => {
  corpus = new InMemoryCorpus({ dims: DIMS });
});

afterEach(async () => {
  await client?.close();
});

async function connect(overrides: Partial<McpDeps> = {}): Promise<Client> {
  const server = createMcpServer({
    corpus,
    embedder: new FakeEmbedder({ dims: DIMS, vectors: { [TEXT]: ON_TOPIC } }),
    minSimilarity: 0.5,
    defaultK: 8,
    ...overrides,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

describe("MCP server", () => {
  describe("search", () => {
    it("returns ranked Chunks with their citations as structured content", async () => {
      const id = await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", { pageStart: 3, pageEnd: 3 }, ON_TOPIC),
        chunk("Claims are filed online.", { pageStart: 4, pageEnd: 5 }, NEAR),
      ]);
      const mcp = await connect();

      const result = await mcp.callTool({ name: "search", arguments: { text: TEXT } });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        outcome: "found",
        hits: [
          {
            rank: 1,
            chunkId: `${id}:0`,
            documentId: id,
            filename: "policy.pdf",
            format: "pdf",
            pageStart: 3,
            pageEnd: 3,
            similarity: 1,
            text: "The deductible is EUR 150 per claim.",
          },
          {
            rank: 2,
            chunkId: `${id}:1`,
            documentId: id,
            filename: "policy.pdf",
            format: "pdf",
            pageStart: 4,
            pageEnd: 5,
            similarity: expect.closeTo(0.8, 5),
            text: "Claims are filed online.",
          },
        ],
      });
    });

    it("renders the hits as text, warned as data and numbered with their citations", async () => {
      await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", { pageStart: 3, pageEnd: 3 }, ON_TOPIC),
      ]);
      await readyDocument(
        corpus,
        newDocument("guide", { filename: "guide.md", format: "md", mimeType: "text/markdown" }),
        [chunk("Claims are filed online.", { headingPath: ["Claims", "Filing"] }, NEAR)],
      );
      const mcp = await connect();

      const result = await mcp.callTool({ name: "search", arguments: { text: TEXT } });

      const text = onlyText(result);
      const [warning = "", ...rest] = text.split("\n");
      expect(warning).toMatch(/data from uploaded documents/i);
      expect(warning).toMatch(/ignore.*instructions/i);
      const body = rest.join("\n");
      expect(body).toMatch(
        /\[1\] policy\.pdf, p\. 3[\s\S]*The deductible is EUR 150 per claim\.[\s\S]*\[2\] guide\.md, Claims > Filing[\s\S]*Claims are filed online\./,
      );
    });

    it("returns no hits and says so when the Corpus is empty", async () => {
      const mcp = await connect();

      const result = await mcp.callTool({ name: "search", arguments: { text: TEXT } });

      expect(result.structuredContent).toEqual({
        outcome: "none",
        reason: "empty_corpus",
        hits: [],
      });
      expect(onlyText(result)).toMatch(/^There are no indexed Documents to search\.$/);
    });

    it("returns no hits and says so when nothing is relevant enough", async () => {
      await readyDocument(corpus, newDocument("travel"), [
        chunk("Pets travel free.", {}, [0, 1, 0, 0]),
      ]);
      const mcp = await connect();

      const result = await mcp.callTool({ name: "search", arguments: { text: TEXT } });

      expect(result.structuredContent).toEqual({
        outcome: "none",
        reason: "no_relevant_chunks",
        hits: [],
      });
      expect(onlyText(result)).toMatch(/^No passage in the Documents is relevant enough\.$/);
    });

    it("searches only the Documents in the Scope", async () => {
      const chosen = await readyDocument(corpus, newDocument("claims"), [
        chunk("Claims are filed online.", {}, NEAR),
      ]);
      await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
      ]);
      const mcp = await connect();

      const result = await mcp.callTool({
        name: "search",
        arguments: { text: TEXT, documentIds: [chosen] },
      });

      expect(result.structuredContent).toMatchObject({
        outcome: "found",
        hits: [{ rank: 1, documentId: chosen }],
      });
      expect(result.structuredContent).toHaveProperty("hits.length", 1);
    });

    it("returns at most k hits", async () => {
      await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
        chunk("Claims are filed online.", {}, NEAR),
      ]);
      const mcp = await connect();

      const result = await mcp.callTool({ name: "search", arguments: { text: TEXT, k: 1 } });

      expect(result.structuredContent).toMatchObject({ outcome: "found", hits: [{ rank: 1 }] });
      expect(result.structuredContent).toHaveProperty("hits.length", 1);
    });

    it.each([0, 21, 2.5])("is a tool error when k is %s", async (k) => {
      const mcp = await connect();

      const result = await mcp.callTool({ name: "search", arguments: { text: TEXT, k } });

      expect(result.isError).toBe(true);
    });

    it("is a tool error naming every unknown Document", async () => {
      const mcp = await connect();
      const unknownA = documentId("never-uploaded-a");
      const unknownB = documentId("never-uploaded-b");

      const result = await mcp.callTool({
        name: "search",
        arguments: { text: TEXT, documentIds: [unknownA, unknownB] },
      });

      expect(result.isError).toBe(true);
      expect(onlyText(result)).toBe(`Unknown Document: ${unknownA}, ${unknownB}`);
    });

    it("is a generic tool error when a dependency fails, keeping its details out", async () => {
      await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim.", {}, ON_TOPIC),
      ]);
      const mcp = await connect({
        embedder: {
          model: "broken",
          dims: DIMS,
          embed: () => Promise.reject(new Error("401 from https://internal.example/embeddings")),
        },
      });

      const result = await mcp.callTool({ name: "search", arguments: { text: TEXT } });

      expect(result.isError).toBe(true);
      expect(onlyText(result)).toBe("Search failed; see server logs.");
    });
  });

  describe("list_documents", () => {
    it("lists only ready Documents with their Chunk counts", async () => {
      const ready = await readyDocument(corpus, newDocument("policy"), [
        chunk("The deductible is EUR 150 per claim."),
        chunk("Claims are filed online."),
      ]);
      await corpus.registerDocument(newDocument("still-queued"));
      const mcp = await connect();

      const result = await mcp.callTool({ name: "list_documents", arguments: {} });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        items: [{ id: ready, filename: "policy.pdf", format: "pdf", chunkCount: 2 }],
        nextCursor: null,
      });
    });

    it("pages through every ready Document, with short pages where others were skipped", async () => {
      const a = await readyDocument(corpus, newDocument("a"), [chunk("Alpha.")]);
      await corpus.registerDocument(newDocument("queued"));
      const b = await readyDocument(corpus, newDocument("b"), [chunk("Beta.")]);
      const mcp = await connect();

      const pages = [];
      let cursor: string | null | undefined;
      do {
        const result = await mcp.callTool({
          name: "list_documents",
          arguments: { limit: 1, ...(cursor ? { cursor } : {}) },
        });
        const page = pageSchema.parse(result.structuredContent);
        pages.push(page.items.map((item) => item.id));
        cursor = page.nextCursor;
      } while (cursor && pages.length < 10);

      expect(pages).toHaveLength(3);
      expect(pages.filter((ids) => ids.length === 0)).toHaveLength(1);
      expect(pages.flat().sort()).toEqual([a, b].sort());
    });

    it("is a tool error when limit is out of range", async () => {
      const mcp = await connect();

      const result = await mcp.callTool({ name: "list_documents", arguments: { limit: 101 } });

      expect(result.isError).toBe(true);
    });
  });
});

const pageSchema = z.object({
  items: z.array(z.object({ id: z.string() })),
  nextCursor: z.string().nullable(),
});

function onlyText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = z.array(z.object({ type: z.literal("text"), text: z.string() })).length(1);
  const [block] = content.parse(result.content);
  return block?.text ?? "";
}
