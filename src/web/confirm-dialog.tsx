import * as Dialog from "@radix-ui/react-dialog";
import type { ReactNode } from "react";

export const GHOST_BUTTON =
  "rounded border border-white px-3 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-lime disabled:opacity-40";
export const PRIMARY_BUTTON =
  "rounded bg-lime px-3 py-1 font-medium text-charcoal focus:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40";

// Destructive actions take their danger signal from this confirmation, not from red (decision 16).
export function ConfirmDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  confirmLabel: string;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-ink/80" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 w-[min(90vw,420px)] -translate-x-1/2 -translate-y-1/2 rounded bg-charcoal p-6 text-white shadow-lg shadow-ink"
        >
          <Dialog.Title className="mb-4 text-lg font-semibold text-lime">
            {props.title}
          </Dialog.Title>
          {props.children}
          <div className="mt-6 flex justify-end gap-3">
            <Dialog.Close className={GHOST_BUTTON}>Cancel</Dialog.Close>
            <button
              type="button"
              className={PRIMARY_BUTTON}
              disabled={props.confirmDisabled}
              onClick={props.onConfirm}
            >
              {props.confirmLabel}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
