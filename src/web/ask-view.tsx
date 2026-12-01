import { useEffect } from "react";
import { MAX_QUESTION_CHARS } from "../shared/schemas/answer.ts";
import { AnsweredResult } from "./answer-result.tsx";
import { ApiError } from "./api.ts";
import { UNANSWERABLE_MESSAGES } from "./messages.ts";
import { ScopePicker } from "./scope-picker.tsx";
import type { Asked, AskSession } from "./use-ask-session.ts";
import { useDocuments } from "./use-documents.ts";

// The counter shows only near the limit, so it stays out of the way for normal Questions.
const COUNTER_FROM = MAX_QUESTION_CHARS * 0.9;

export function AskView({ session }: { session: AskSession }) {
  const { question, setQuestion, scope, setScope, ask } = session;
  const { documents, loaded, hasMore, loadingMore, loadMore } = useDocuments();
  // Only ready Documents have Chunks to answer from (decision 8).
  const ready = documents.filter((d) => d.status === "ready");
  const noReadyDocuments = loaded && ready.length === 0;
  const filenames = new Map(documents.map((d) => [d.id, d.filename]));

  // Documents deleted or flushed since they were chosen leave the Scope (decision 13).
  useEffect(() => {
    if (!loaded) return;
    const listed = new Set(documents.map((d) => d.id));
    if (scope.some((id) => !listed.has(id))) setScope(scope.filter((id) => listed.has(id)));
  }, [loaded, documents, scope, setScope]);
  // The same rule the BFF applies: length after trim (decision 4).
  const trimmed = question.trim();
  const asking = ask.isPending;
  const locked = asking || noReadyDocuments;
  const canSubmit = !locked && trimmed.length > 0 && trimmed.length <= MAX_QUESTION_CHARS;

  return (
    <section>
      {noReadyDocuments && (
        <p className="mb-4">
          <a href="#/" className="text-lime underline">
            Upload documents first
          </a>
          , then ask about them here.
        </p>
      )}
      <ScopePicker
        documents={ready}
        scope={scope}
        onChange={setScope}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onLoadMore={() => void loadMore()}
      />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          // requestSubmit from Enter bypasses the disabled button, so the rule is checked here too.
          if (!canSubmit) return;
          // An empty Scope sends no documentIds, so the whole Corpus is searched (decision 9).
          ask.mutate({
            request: scope.length > 0 ? { question, documentIds: scope } : { question },
            scope: scope.map((id) => ({ id, filename: filenames.get(id) ?? id })),
          });
        }}
      >
        <label htmlFor="question" className="mb-2 block font-semibold text-lime">
          Question
        </label>
        <textarea
          id="question"
          className="w-full rounded bg-ink p-2 text-white"
          rows={3}
          value={question}
          disabled={locked}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            // Enter asks, Shift+Enter is a newline; Enter that confirms an IME composition is
            // neither.
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
        />
        {question.length >= COUNTER_FROM && (
          <p className="text-right text-sm">
            {question.length} / {MAX_QUESTION_CHARS}
          </p>
        )}
        <button
          type="submit"
          disabled={!canSubmit}
          className="mt-2 rounded bg-lime px-4 py-1 font-medium text-charcoal disabled:opacity-50"
        >
          Ask
        </button>
      </form>
      {asking && (
        <p role="status" className="mt-6">
          Searching your documents...
        </p>
      )}
      {ask.error && (
        <AskError error={ask.error} onRetry={() => ask.variables && ask.mutate(ask.variables)} />
      )}
      {ask.data && ask.variables && <ScopeLine scope={ask.variables.scope} />}
      {ask.data?.outcome === "answered" && (
        <AnsweredResult answer={ask.data.answer} sources={ask.data.sources} />
      )}
      {ask.data?.outcome === "unanswerable" && (
        // An outcome, not an error: neutral styling, no warning colour (decision 17).
        <p className="mt-6 rounded border border-ink bg-ink p-4 text-white">
          {UNANSWERABLE_MESSAGES[ask.data.reason]}
        </p>
      )}
    </section>
  );
}

function ScopeLine({ scope }: { scope: Asked["scope"] }) {
  if (scope.length === 0) return <p className="mt-6 text-sm">Asked across all documents</p>;
  return (
    <details className="mt-6 text-sm">
      <summary className="cursor-pointer">
        Asked across {scope.length === 1 ? "1 document" : `${scope.length} documents`}
      </summary>
      <ul className="mt-1 list-inside list-disc">
        {scope.map((d) => (
          <li key={d.id}>{d.filename}</li>
        ))}
      </ul>
    </details>
  );
}

function AskError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 404) {
    return (
      <p role="alert" className="mt-6 rounded border border-lavender p-4">
        Some documents no longer exist and were removed from the Scope. Ask again to search the
        rest.
      </p>
    );
  }
  if (status === 503 || status === 504) {
    return (
      <div role="alert" className="mt-6 flex items-center gap-4 rounded border border-lavender p-4">
        <p>Answering is temporarily unavailable. Try again in a moment.</p>
        <button type="button" className="rounded border border-white px-3 py-1" onClick={onRetry}>
          Retry
        </button>
      </div>
    );
  }
  // 400, 500, 502 and network failures: nothing the user can fix, and server detail stays out.
  return (
    <p role="alert" className="mt-6 rounded border border-lavender p-4">
      Something went wrong and we could not answer this question. Please try again later.
    </p>
  );
}
