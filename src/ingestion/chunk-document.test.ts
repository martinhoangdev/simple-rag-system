import { getEncoding } from "js-tiktoken";
import { describe, expect, it } from "vitest";
import { chunkDocument } from "./chunk-document.ts";

const tokenizer = getEncoding("cl100k_base");
const small = { sizeTokens: 30, overlapTokens: 8 };

function sentences(count: number, label = "Clause"): string {
  return Array.from({ length: count }, (_, i) => `${label} ${i + 1} covers water damage.`).join(
    " ",
  );
}

describe("chunkDocument", () => {
  it("keeps a short text as one Chunk with its cl100k token count", async () => {
    expect(await chunkDocument({ format: "txt", text: "hello world" }, small)).toEqual([
      { text: "hello world", tokenCount: 2 },
    ]);
  });

  it("keeps every Chunk within the token budget and every sentence in order", async () => {
    const text = sentences(40);

    const chunks = await chunkDocument({ format: "txt", text }, small);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(30);
      expect(chunk.tokenCount).toBe(tokenizer.encode(chunk.text).length);
    }
    const positions = Array.from({ length: 40 }, (_, i) =>
      chunks.findIndex((chunk) => chunk.text.includes(`Clause ${i + 1} covers`)),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("starts each Chunk with up to overlapTokens of the previous Chunk's ending", async () => {
    const chunks = await chunkDocument({ format: "txt", text: sentences(40) }, small);

    for (const [previous, next] of chunks.slice(0, -1).map((c, i) => [c, chunks[i + 1]] as const)) {
      const shared = longestSuffixPrefix(previous.text, next?.text ?? "");
      expect(shared.trim().length).toBeGreaterThan(0);
      expect(tokenizer.encode(shared.trim()).length).toBeLessThanOrEqual(8);
    }
  });

  it("breaks between paragraphs rather than inside one when both cannot fit", async () => {
    const first = sentences(3, "Alpha");
    const second = sentences(3, "Beta");

    const chunks = await chunkDocument({ format: "txt", text: `${first}\n\n${second}` }, small);

    expect(chunks[0]?.text).toBe(first);
    expect(chunks.at(-1)?.text.endsWith(second)).toBe(true);
  });

  it("splits a single token run longer than the budget", async () => {
    const chunks = await chunkDocument(
      { format: "txt", text: "x".repeat(400) },
      { sizeTokens: 10, overlapTokens: 0 },
    );

    expect(chunks.map((chunk) => chunk.text).join("")).toBe("x".repeat(400));
    expect(chunks.every((chunk) => chunk.tokenCount <= 10)).toBe(true);
  });

  it("treats special-token text such as <|endoftext|> as plain text", async () => {
    expect(await chunkDocument({ format: "txt", text: "a <|endoftext|> b" }, small)).toHaveLength(
      1,
    );
  });

  it("records the page range of each PDF Chunk, skipping empty pages", async () => {
    const pages = ["Page one text.", "", "Page three text.", sentences(10, "Page four")];

    const chunks = await chunkDocument({ format: "pdf", pages }, small);

    // Chunks flow across page breaks, so a clause split by a break stays in one Chunk.
    expect(chunks[0]).toMatchObject({ pageStart: 1 });
    expect(chunks[0]?.pageEnd).toBeGreaterThanOrEqual(3);
    expect(chunks.at(-1)).toMatchObject({ pageStart: 4, pageEnd: 4 });
    expect(chunks.some((chunk) => chunk.pageStart === 2)).toBe(false);
  });

  it("splits Markdown on headings and records each Chunk's heading path", async () => {
    const text = [
      "Preamble line.",
      "# Policy",
      "Intro to the policy.",
      "## Claims",
      "How to file a claim.",
      "```",
      "# not a heading",
      "```",
      "## Exclusions",
      "### Floods",
      "Floods are excluded.",
    ].join("\n");

    const chunks = await chunkDocument(
      { format: "md", text },
      { sizeTokens: 200, overlapTokens: 20 },
    );

    expect(chunks.map((chunk) => chunk.headingPath)).toEqual([
      [],
      ["Policy"],
      ["Policy", "Claims"],
      ["Policy", "Exclusions", "Floods"],
    ]);
    expect(chunks[2]?.text).toContain("# not a heading");
    expect(chunks[3]?.text).toBe("### Floods\nFloods are excluded.");
  });
});

function longestSuffixPrefix(a: string, b: string): string {
  for (let length = Math.min(a.length, b.length); length > 0; length--) {
    if (a.endsWith(b.slice(0, length))) return b.slice(0, length);
  }
  return "";
}
