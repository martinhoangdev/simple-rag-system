import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useApi } from "./api-provider.tsx";
import { ConfirmDialog, GHOST_BUTTON } from "./confirm-dialog.tsx";
import { DOCUMENTS_KEY } from "./use-documents.ts";

// The typed word matches the API's own confirm body (decision 10).
const CONFIRM_WORD = "flush";

export function FlushButton() {
  const api = useApi();
  const queryClient = useQueryClient();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");

  const flush = useMutation({
    mutationFn: () => api.flush(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: DOCUMENTS_KEY }),
  });

  function setDialogOpen(next: boolean) {
    setOpen(next);
    setTyped("");
  }

  return (
    <>
      <button type="button" className={GHOST_BUTTON} onClick={() => setDialogOpen(true)}>
        Flush
      </button>
      <ConfirmDialog
        open={open}
        onOpenChange={setDialogOpen}
        title="Flush every Document?"
        confirmLabel="Flush"
        confirmDisabled={typed !== CONFIRM_WORD}
        onConfirm={() => {
          flush.mutate();
          setDialogOpen(false);
        }}
      >
        <p className="mb-3">
          This removes every Document, every Chunk and every pending Ingestion job.
        </p>
        <label htmlFor={inputId} className="mb-1 block text-sm">
          Type <code className="text-lime">{CONFIRM_WORD}</code> to confirm
        </label>
        <input
          id={inputId}
          type="text"
          autoComplete="off"
          className="w-full rounded border border-ink bg-charcoal px-2 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-lime"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </ConfirmDialog>
    </>
  );
}
