# Web UI: Ask view

Status: ready. The answering backend in [`retrieval.md`](retrieval.md) is merged; the Ask view ships as a separate PR on a `feat/ask-view` branch, written test-first. It extends [`web-ui.md`](web-ui.md), whose look, build and test decisions still apply. Terms are defined in [`GLOSSARY.md`](../../GLOSSARY.md).

## Decisions

### Navigation and state

| # | Decision |
|---|---|
| 1 | The header toggle "Documents \| Ask" becomes a real view switch (replaces web-ui decision 3). The active view lives in the URL hash: `#/ask` shows Ask, anything else shows Documents. No router library. |
| 2 | One **Question** and its result at a time. Submitting replaces the previous result; earlier **Questions** are not kept, so the view never looks like a chat that remembers context. |
| 3 | The **Scope**, the last **Question** and the last result live in memory above the view switch: they survive switching views, not a reload. |

### Asking

| # | Decision |
|---|---|
| 4 | A textarea. Enter submits, Shift+Enter inserts a newline. A character counter appears near `MAX_QUESTION_CHARS` (2000). Submit is disabled while the trimmed text is empty, over the limit, or a request is in flight. |
| 5 | The **Question** stays in the textarea after submit so it can be edited and asked again. |
| 6 | No cancel button; the backend gives up after 30 s. |
| 7 | While a request is in flight the previous result is replaced by a loading state ("Searching your documents...") and the input is disabled. |
| 8 | When the **Corpus** has no `ready` **Document**, the view shows "Upload documents first" with a link to `#/` and the input is disabled. `empty_corpus` from the backend still has a message, for the race where **Documents** vanish between load and submit. |

### Scope picker

| # | Decision |
|---|---|
| 9 | A button labelled "All documents" (empty **Scope**) or "N documents" opens a searchable checklist. Chosen **Documents** show as removable chips. An empty **Scope** sends no `documentIds`, so the whole **Corpus** is searched. |
| 10 | Only `ready` **Documents** are listed; `queued`, `processing` and `failed` ones are hidden because they contribute no **Chunks**. |
| 11 | The picker reuses the paged `GET /api/documents` query (50 per page, "Load more"), filters to `ready` on the client and searches the loaded pages only. No backend status filter yet. |
| 12 | At most 10 **Documents** per **Scope**. At the cap, unchecked rows are disabled and a note says so. The limit is `MAX_QUESTION_DOCUMENT_IDS` in `shared/schemas/answer.ts`, lowered from 100 to 10 and no longer derived from `MAX_DELETE_IDS`, so the BFF rejects an 11th ID with 400 and the picker reads the same constant. |
| 13 | IDs that vanish from the list after a refetch (deleted, **Flush**) are pruned from the **Scope**. |

### Showing results

| # | Decision |
|---|---|
| 14 | Every result carries a line naming the **Scope** it was asked with: "Asked across all documents" or "Asked across N documents", with the filenames on expand. It reflects the **Scope** at submit time, not the picker's current state. |
| 15 | The **Answer** renders as plain text, never as Markdown or HTML, so model output cannot inject markup. Each `[n]` marker becomes a link that scrolls to and briefly highlights **Source** card `n`. |
| 16 | **Source** cards list below the **Answer** in `n` order: filename, page range (`pageStart`-`pageEnd`, one number when equal) or `headingPath` joined with " > ", and the excerpt. |
| 17 | **Unanswerable** shows a neutral panel, styled as an outcome, not an error. Text comes from `UNANSWERABLE_MESSAGES: Record<UnanswerableReason, string>` in `src/web/messages.ts`, so a new reason fails `tsc` until it has a message. The backend `message` is not shown. |
| 18 | Errors show inline in the Ask view, not in the global banner. 404 (a **Document** in the **Scope** was deleted meanwhile): remove the unknown IDs from the **Scope** and say so. 503 and 504: "temporarily unavailable" with a retry button that resends the same **Question** and **Scope**. 502, 400, 500 and network errors: a generic message. |

### Build and tests

| # | Decision |
|---|---|
| 19 | `src/web/api.ts` gains `askQuestion({ question, documentIds? })` over `client.api.answers.$post`, parsing the response with `answerResponseSchema`. Calls go through TanStack Query (`useMutation`). |
| 20 | Tests, written test-first in the `web` Vitest project against the existing fake BFF: hash switching between views; submit rules (empty, over limit, in flight, Enter vs Shift+Enter); empty **Scope** sends no `documentIds`; picker lists `ready` only, searches, caps at 10 and prunes vanished IDs; citation links target their cards; each `UnanswerableReason` renders its message; the 404, 503/504 and generic error paths; the no-ready-Documents hint. |
| 21 | Backend: a route test that 11 `documentIds` return 400. `retrieval.md` states the 1 to 10 limit. |
