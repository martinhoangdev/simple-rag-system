import { useState } from "react";
import { MAX_QUESTION_DOCUMENT_IDS } from "../shared/schemas/answer.ts";
import type { Document } from "../shared/schemas/document.ts";

type Props = {
  // Ready Documents only: the others have no Chunks to search (decision 10).
  documents: readonly Document[];
  scope: readonly string[];
  onChange: (scope: string[]) => void;
  // The same paged list as the Documents view (decision 11).
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
};

// Chooses the Scope of the next Question; an empty Scope searches the whole Corpus (decision 9).
export function ScopePicker({
  documents,
  scope,
  onChange,
  hasMore,
  loadingMore,
  onLoadMore,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  // Searches the loaded pages only; there is no server-side search yet (decision 11).
  const needle = search.trim().toLowerCase();
  const listed = needle
    ? documents.filter((d) => d.filename.toLowerCase().includes(needle))
    : documents;
  const filenames = new Map(documents.map((d) => [d.id, d.filename]));
  const chosen = new Set(scope);
  // The BFF rejects more, so the picker stops at the same constant (decision 12).
  const atCap = scope.length >= MAX_QUESTION_DOCUMENT_IDS;

  function toggle(id: string) {
    onChange(chosen.has(id) ? scope.filter((s) => s !== id) : [...scope, id]);
  }

  return (
    <div className="mb-4">
      <button
        type="button"
        aria-expanded={open}
        className="rounded border border-lime px-3 py-1 text-sm text-lime"
        onClick={() => setOpen(!open)}
      >
        {scopeLabel(scope.length)}
      </button>
      {scope.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-2">
          {scope.map((id) => (
            <li key={id} className="flex items-center gap-1 rounded bg-ink px-2 py-0.5 text-sm">
              {filenames.get(id)}
              <button
                type="button"
                aria-label={`Remove ${filenames.get(id)} from Scope`}
                onClick={() => toggle(id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <fieldset aria-label="Scope" className="mt-2 rounded bg-ink p-3">
          <input
            type="search"
            aria-label="Search documents"
            placeholder="Search documents"
            className="mb-2 w-full rounded bg-charcoal px-2 py-1 text-sm text-white"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {atCap && (
            <p className="mb-2 text-sm">
              A Question can cover at most {MAX_QUESTION_DOCUMENT_IDS} documents.
            </p>
          )}
          {listed.map((d) => (
            <label key={d.id} className="flex items-center gap-2 py-0.5 text-sm">
              <input
                type="checkbox"
                className="accent-lime"
                checked={chosen.has(d.id)}
                disabled={atCap && !chosen.has(d.id)}
                onChange={() => toggle(d.id)}
              />
              {d.filename}
            </label>
          ))}
          {hasMore && (
            <button
              type="button"
              className="mt-2 rounded border border-white px-3 py-1 text-sm"
              disabled={loadingMore}
              onClick={onLoadMore}
            >
              Load more
            </button>
          )}
        </fieldset>
      )}
    </div>
  );
}

function scopeLabel(count: number): string {
  if (count === 0) return "All documents";
  return count === 1 ? "1 document" : `${count} documents`;
}
