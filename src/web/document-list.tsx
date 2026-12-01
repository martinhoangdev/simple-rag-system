import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { MAX_DELETE_IDS } from "../shared/schemas/document.ts";
import { useApi } from "./api-provider.tsx";
import { ConfirmDialog, GHOST_BUTTON } from "./confirm-dialog.tsx";
import { FlushButton } from "./flush-button.tsx";
import { formatBytes, formatTimestamp } from "./format.ts";
import { FAILURE_MESSAGES } from "./messages.ts";
import { StatusBadge } from "./status-badge.tsx";
import { DOCUMENTS_KEY, useDocuments } from "./use-documents.ts";

export function DocumentList() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { documents, hasMore, loadMore, loadingMore } = useDocuments();

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirmingBulk, setConfirmingBulk] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: DOCUMENTS_KEY });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteDocument(id),
    onSettled: refresh,
  });
  const removeMany = useMutation({
    mutationFn: (ids: string[]) => api.deleteDocuments(ids),
    onSuccess: () => setSelected(new Set()),
    onSettled: refresh,
  });

  // A refetch can drop rows (deleted elsewhere, flushed); their IDs must not linger in the
  // selection and count against the cap (decision 11).
  useEffect(() => {
    const loaded = new Set(documents.map((d) => d.id));
    setSelected((current) => {
      const kept = [...current].filter((id) => loaded.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [documents]);

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id) && next.size < MAX_DELETE_IDS) next.add(id);
      return next;
    });
  }

  // Selection covers loaded rows only and stops at the bulk-delete API limit (decision 11).
  const allSelectable = Math.min(documents.length, MAX_DELETE_IDS);
  const allSelected = allSelectable > 0 && selected.size === allSelectable;
  const atCap = selected.size >= MAX_DELETE_IDS;

  function toggleAll() {
    setSelected(
      allSelected ? new Set() : new Set(documents.slice(0, MAX_DELETE_IDS).map((d) => d.id)),
    );
  }

  return (
    <section>
      <div className="mb-3 flex items-center gap-3">
        <button
          type="button"
          className={GHOST_BUTTON}
          disabled={selected.size === 0}
          onClick={() => setConfirmingBulk(true)}
        >
          Delete selected
        </button>
        {atCap && (
          <p className="text-sm">Selection is capped at {MAX_DELETE_IDS} documents per delete.</p>
        )}
        <div className="ml-auto">
          <FlushButton />
        </div>
      </div>
      <ConfirmDialog
        open={confirmingBulk}
        onOpenChange={setConfirmingBulk}
        title={`Delete ${selected.size} ${selected.size === 1 ? "document" : "documents"}?`}
        confirmLabel="Delete"
        onConfirm={() => {
          removeMany.mutate([...selected]);
          setConfirmingBulk(false);
        }}
      />
      {/* Below about 640 px the table scrolls inside its container (decision 17). */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[800px] text-left text-sm [&_td]:px-2 [&_td]:py-2 [&_th]:px-2 [&_th]:py-2">
          <thead className="bg-lime text-charcoal">
            <tr>
              <th scope="col">
                <input
                  type="checkbox"
                  aria-label="Select all loaded"
                  className="accent-lime"
                  checked={allSelected}
                  onChange={toggleAll}
                />
              </th>
              <th scope="col">Filename</th>
              <th scope="col">Format</th>
              <th scope="col">Size</th>
              <th scope="col">Status</th>
              <th scope="col">Chunks</th>
              <th scope="col">Pages</th>
              <th scope="col">Uploaded</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {documents.map((document) => (
              <tr key={document.id} className="border-b border-ink">
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Select ${document.filename}`}
                    className="accent-lime"
                    checked={selected.has(document.id)}
                    disabled={atCap && !selected.has(document.id)}
                    onChange={() => toggle(document.id)}
                  />
                </td>
                <td>{document.filename}</td>
                <td>{document.format.toUpperCase()}</td>
                <td>{formatBytes(document.sizeBytes)}</td>
                <td>
                  <StatusBadge status={document.status} />
                  {document.status === "failed" && (
                    <p className="text-sm">
                      {FAILURE_MESSAGES[document.failureReason]} Re-upload to retry.
                    </p>
                  )}
                </td>
                <td>{document.status === "ready" ? document.chunkCount : ""}</td>
                <td>{document.status === "ready" ? (document.pageCount ?? "") : ""}</td>
                <td>{formatTimestamp(document.uploadedAt)}</td>
                <td>
                  <button
                    type="button"
                    aria-label={`Delete ${document.filename}`}
                    className={GHOST_BUTTON}
                    onClick={() => remove.mutate(document.id)}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hasMore && (
        <button
          type="button"
          className={`${GHOST_BUTTON} mt-4`}
          disabled={loadingMore}
          onClick={() => loadMore()}
        >
          Load more
        </button>
      )}
    </section>
  );
}
