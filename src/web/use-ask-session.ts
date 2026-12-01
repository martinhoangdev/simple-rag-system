import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { AnswerRequest } from "../shared/schemas/answer.ts";
import { ApiError } from "./api.ts";
import { useApi } from "./api-provider.tsx";
import { DOCUMENTS_KEY } from "./use-documents.ts";

// What one submit sent, plus the Scope's filenames as they were then: the result names the
// Scope it was asked with, not the picker's current state (decision 14).
// Marks a mutation whose errors its own view renders, so the global banner skips them.
export const INLINE_ERROR = "inlineError";

export type Asked = { request: AnswerRequest; scope: { id: string; filename: string }[] };

// The Scope, the last Question and its result, held above the view switch so they survive
// switching views but not a reload (docs/specs/ask-view.md, decision 3).
export function useAskSession() {
  const api = useApi();
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState("");
  const [scope, setScope] = useState<string[]>([]);
  const ask = useMutation({
    mutationFn: (asked: Asked) => api.askQuestion(asked.request),
    // The Ask view shows its own errors, next to the Question (decision 18).
    meta: { [INLINE_ERROR]: true },
    onError: (error) => {
      // A Document in the Scope was deleted meanwhile. Refetching the list lets the Ask view
      // prune it (decision 13) without parsing IDs out of the error message.
      if (error instanceof ApiError && error.status === 404) {
        void queryClient.invalidateQueries({ queryKey: DOCUMENTS_KEY });
      }
    },
  });
  return { question, setQuestion, scope, setScope, ask };
}

export type AskSession = ReturnType<typeof useAskSession>;
