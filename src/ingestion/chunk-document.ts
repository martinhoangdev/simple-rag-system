import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { getEncoding } from "js-tiktoken";
import type { ParsedDocument } from "./parse-document.ts";

// ADR 0004: token-sized Chunks with overlap, split on paragraph, then sentence, then word, then
// token boundaries. PDF Chunks flow across pages and record the page range; Markdown is split on
// headings first and never mixes sections.

export type ChunkDraft = {
  text: string;
  tokenCount: number;
  pageStart?: number;
  pageEnd?: number;
  headingPath?: string[];
};

export type ChunkOptions = { sizeTokens: number; overlapTokens: number };

// cl100k_base is the text-embedding-3-* tokenizer, so budgets match what the Embedder sees.
const tokenizer = getEncoding("cl100k_base");

// No special tokens: document text that spells "<|endoftext|>" is plain text, not a control token.
function encode(text: string): number[] {
  return tokenizer.encode(text, [], []);
}

function countTokens(text: string): number {
  return encode(text).length;
}

type Pages = { pageStart: number; pageEnd: number };

// The smallest piece the packer moves; `separator` goes before it when it follows another Unit.
type Unit = { text: string; separator: string; tokens: number; pages?: Pages };

const YIELD_EVERY_UNITS = 200;

export async function chunkDocument(
  parsed: ParsedDocument,
  options: ChunkOptions,
): Promise<ChunkDraft[]> {
  switch (parsed.format) {
    case "txt":
      return pack(splitBlock(parsed.text, options.sizeTokens), options);
    case "pdf": {
      const units: Unit[] = [];
      for (const [index, page] of parsed.pages.entries()) {
        const pages = { pageStart: index + 1, pageEnd: index + 1 };
        units.push(...splitBlock(page, options.sizeTokens).map((unit) => ({ ...unit, pages })));
        await yieldToEventLoop();
      }
      return pack(units, options);
    }
    case "md": {
      const chunks: ChunkDraft[] = [];
      for (const section of markdownSections(parsed.text)) {
        const drafts = await pack(splitBlock(section.text, options.sizeTokens), options);
        chunks.push(...drafts.map((draft) => ({ ...draft, headingPath: section.headingPath })));
        await yieldToEventLoop();
      }
      return chunks;
    }
  }
}

// --- Splitting: each level only runs on pieces too big for the budget -------------------------

const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

function splitBlock(text: string, size: number): Unit[] {
  return text
    .split(/\n[ \t]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "")
    .flatMap((paragraph) => splitPiece(paragraph, "\n\n", size, 0));
}

const LEVELS = [
  (text: string) => [...sentenceSegmenter.segment(text)].map((s) => s.segment.trim()),
  (text: string) => text.split(/\s+/),
] as const;

function splitPiece(text: string, separator: string, size: number, level: number): Unit[] {
  const tokens = fitsCheaply(text, size) ? countTokens(text) : Number.POSITIVE_INFINITY;
  if (tokens <= size) return [{ text, separator, tokens }];

  const split = LEVELS[level];
  if (!split) return splitByTokens(text, separator, size);
  const pieces = split(text).filter((piece) => piece !== "");
  if (pieces.length <= 1) return splitPiece(text, separator, size, level + 1);
  return pieces.flatMap((piece, i) =>
    splitPiece(piece, i === 0 ? separator : " ", size, level + 1),
  );
}

// Tokens never exceed characters, but encoding a multi-megabyte paragraph just to learn it is too
// big would block the event loop; treating it as too big only means splitting it finer.
function fitsCheaply(text: string, size: number): boolean {
  return text.length <= size * 10;
}

function splitByTokens(text: string, separator: string, size: number): Unit[] {
  const tokens = encode(text);
  const units: Unit[] = [];
  let start = 0;
  while (start < tokens.length) {
    let end = Math.min(start + size, tokens.length);
    // A slice that cuts a multi-byte character decodes to U+FFFD; shorten it to a clean boundary.
    while (end - start > 1 && tokenizer.decode(tokens.slice(start, end)).includes("�")) end--;
    const piece = tokenizer.decode(tokens.slice(start, end));
    units.push({ text: piece, separator: start === 0 ? separator : "", tokens: end - start });
    start = end;
  }
  return units;
}

// --- Packing: greedy fill up to the budget, each Chunk opening with the previous one's tail ------

async function pack(units: readonly Unit[], options: ChunkOptions): Promise<ChunkDraft[]> {
  const chunks: ChunkDraft[] = [];
  let current: Unit[] = [];
  let budgetUsed = 0;

  for (const [i, unit] of units.entries()) {
    // One extra token per join keeps the estimate at or above the real count.
    const cost = current.length === 0 ? unit.tokens : unit.tokens + 1;
    if (budgetUsed + cost > options.sizeTokens && current.length > 0) {
      const draft = toDraft(current);
      chunks.push(draft);
      const overlapBudget = Math.min(options.overlapTokens, options.sizeTokens - unit.tokens - 1);
      current = overlapOf(draft, current, overlapBudget);
      budgetUsed = current[0]?.tokens ?? 0;
    }
    budgetUsed += current.length === 0 ? unit.tokens : unit.tokens + 1;
    current.push(unit);
    if (i % YIELD_EVERY_UNITS === YIELD_EVERY_UNITS - 1) await yieldToEventLoop();
  }
  if (current.length > 0) chunks.push(toDraft(current));
  return chunks;
}

function toDraft(units: readonly Unit[]): ChunkDraft {
  const text = units.map((unit, i) => (i === 0 ? unit.text : unit.separator + unit.text)).join("");
  const draft: ChunkDraft = { text, tokenCount: countTokens(text) };
  const pageStart = units[0]?.pages?.pageStart;
  const pageEnd = units.at(-1)?.pages?.pageEnd;
  if (pageStart !== undefined && pageEnd !== undefined) {
    draft.pageStart = pageStart;
    draft.pageEnd = pageEnd;
  }
  return draft;
}

// The longest whole-word suffix of the finished Chunk within the budget, kept verbatim so the
// overlap reads exactly as it did, as one Unit carrying the pages it came from.
function overlapOf(draft: ChunkDraft, units: readonly Unit[], budget: number): Unit[] {
  if (budget <= 0) return [];
  let best: { text: string; tokens: number; offset: number } | undefined;
  for (const match of [...draft.text.matchAll(/\s+/g)].reverse()) {
    const offset = match.index + match[0].length;
    const text = draft.text.slice(offset);
    const tokens = countTokens(text);
    if (tokens > budget) break;
    best = { text, tokens, offset };
  }
  if (!best) return [];

  const overlap: Unit = { text: best.text, separator: "", tokens: best.tokens };
  const pageStart = unitAtOffset(units, best.offset)?.pages?.pageStart;
  const pageEnd = units.at(-1)?.pages?.pageEnd;
  if (pageStart !== undefined && pageEnd !== undefined) overlap.pages = { pageStart, pageEnd };
  return [overlap];
}

function unitAtOffset(units: readonly Unit[], offset: number): Unit | undefined {
  let position = 0;
  for (const [i, unit] of units.entries()) {
    position += (i === 0 ? 0 : unit.separator.length) + unit.text.length;
    if (offset < position) return unit;
  }
  return units.at(-1);
}

// --- Markdown sections ----------------------------------------------------------------------

type Section = { headingPath: string[]; text: string };

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^[ \t]*(```|~~~)/;

// A section is a heading line plus its body; heading-only sections are dropped because the next
// section's path already names that heading.
function markdownSections(text: string): Section[] {
  const sections: Section[] = [];
  const stack: { level: number; title: string }[] = [];
  let heading: string | undefined;
  let body: string[] = [];
  let inFence = false;

  const close = () => {
    if (body.join("\n").trim() === "") return;
    const lines = heading === undefined ? body : [heading, ...body];
    sections.push({ headingPath: stack.map((h) => h.title), text: lines.join("\n").trim() });
  };

  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) inFence = !inFence;
    const match = inFence ? null : HEADING.exec(line);
    if (!match) {
      body.push(line);
      continue;
    }
    close();
    const level = match[1]?.length ?? 1;
    while ((stack.at(-1)?.level ?? 0) >= level) stack.pop();
    stack.push({ level, title: match[2] ?? "" });
    heading = line;
    body = [];
  }
  close();
  return sections;
}
