import { useEffect, useRef, useState } from "react";
import type { Source } from "../shared/schemas/answer.ts";

const HIGHLIGHT_MS = 1500;

export function AnsweredResult({ answer, sources }: { answer: string; sources: Source[] }) {
  const ordered = [...sources].sort((a, b) => a.n - b.n);
  const cards = useRef(new Map<number, HTMLLIElement>());
  const [highlighted, setHighlighted] = useState<number | null>(null);

  useEffect(() => {
    if (highlighted === null) return;
    const timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlighted]);

  function showSource(n: number) {
    const card = cards.current.get(n);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    card.focus({ preventScroll: true });
    setHighlighted(n);
  }

  const cited = new Set(ordered.map((s) => s.n));

  return (
    <div className="mt-6">
      {/* Plain text only (decision 15): React escapes every string, so model output never
          becomes markup. */}
      <p className="whitespace-pre-wrap text-white">
        {splitCitations(answer).map((part, index) =>
          typeof part === "number" && cited.has(part) ? (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: parts are positional and never reorder
              key={index}
              type="button"
              aria-label={`Source ${part}`}
              className="text-lime underline"
              onClick={() => showSource(part)}
            >
              [{part}]
            </button>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: parts are positional and never reorder
            <span key={index}>{typeof part === "number" ? `[${part}]` : part}</span>
          ),
        )}
      </p>
      <h2 id="sources-heading" className="mt-6 mb-2 font-semibold text-lime">
        Sources
      </h2>
      <ol aria-labelledby="sources-heading" className="space-y-3">
        {ordered.map((source) => (
          <li
            key={source.n}
            ref={(el) => {
              if (el) cards.current.set(source.n, el);
              else cards.current.delete(source.n);
            }}
            // Focusable from a citation only, not part of the tab order.
            tabIndex={-1}
            className={`rounded bg-ink p-3 shadow transition-shadow focus:outline-none ${
              highlighted === source.n ? "ring-2 ring-lime" : ""
            }`}
          >
            <p className="text-sm">
              <span className="font-semibold text-lime">[{source.n}]</span> {source.filename}
              {location(source) && <span className="text-white/70"> · {location(source)}</span>}
            </p>
            <p className="mt-1 text-sm">{source.excerpt}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

// "a [1] b" -> ["a ", 1, " b"]: text stays text, each [n] marker becomes its number.
function splitCitations(answer: string): (string | number)[] {
  return answer
    .split(/\[(\d+)\]/)
    .map((part, index) => (index % 2 === 1 ? Number(part) : part))
    .filter((part) => part !== "");
}

// Page range for paged formats, heading path for Markdown (decision 16).
function location(source: Source): string | undefined {
  const { pageStart, pageEnd, headingPath } = source;
  if (pageStart !== undefined) {
    return pageEnd === undefined || pageEnd === pageStart
      ? `p. ${pageStart}`
      : `pp. ${pageStart}-${pageEnd}`;
  }
  if (headingPath && headingPath.length > 0) return headingPath.join(" > ");
  return undefined;
}
