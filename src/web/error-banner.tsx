import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { INLINE_ERROR } from "./use-ask-session.ts";

// One banner for request-level failures from any query or mutation (decision 13); per-file
// upload outcomes stay in the drop zone.
export function ErrorBanner() {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const show = (error: unknown) => {
      if (error instanceof Error) setMessage(error.message);
    };
    const unsubscribeQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "error") show(event.action.error);
    });
    const unsubscribeMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "error") return;
      if (event.mutation.meta?.[INLINE_ERROR] === true) return;
      show(event.action.error);
    });
    return () => {
      unsubscribeQueries();
      unsubscribeMutations();
    };
  }, [queryClient]);

  if (message === null) return null;
  return (
    <div
      role="alert"
      className="mb-6 flex items-start justify-between gap-4 rounded border border-lavender px-4 py-3"
    >
      <span>{message}</span>
      <button
        type="button"
        className="rounded border border-white px-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-lime"
        onClick={() => setMessage(null)}
      >
        Dismiss
      </button>
    </div>
  );
}
