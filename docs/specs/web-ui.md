# Web UI: document management (parked)

Status: parked until the ingestion backend in [`ingestion.md`](ingestion.md) is merged. The UI ships as a separate PR on top of it. Terms are defined in [`GLOSSARY.md`](../../GLOSSARY.md).

## Settled

| # | Decision |
|---|---|
| 1 | Scope: upload, a live list of every **Document** (status, chunk count, failure reason), per-row delete, bulk delete and **Flush**. |
| 2 | Built against the real BFF routes and `hc<AppType>`, no mock layer. |
| 3 | Header has a segmented control "Documents \| Ask". "Ask" is disabled with a "Coming soon" tooltip until retrieval exists; later it becomes routing between two views. |
| 4 | One drop zone (drag-and-drop or picker), up to 10 files, uploads immediately on drop. Each file shows its outcome: `accepted`, `duplicate`, `replaced_failed`, or `rejected` with its code. |
| 5 | The browser pre-validates extension, file count and size with the upload limit constants from `shared/schemas`. The server validates again. |
| 6 | The list polls `GET /api/documents` every 2 s via a TanStack Query `refetchInterval` function, only while some **Document** is `queued` or `processing`. |
| 7 | UI text in English, no i18n layer. Codes map to messages in one file. |
| 8 | Plain Tailwind with a few Radix primitives (tooltip, dialog). ableneo brand colors: `#1D2024` charcoal, `#CDDE00` lime accent, `#FFFFFF` text, `#272D35` dividers; secondary `#B6B0F2`, `#C3D3FD`, `#49576A` for statuses and data. |
| 9 | In dev, Vite serves the UI and proxies `/api` to Hono, so the browser stays same-origin. Production serving waits for the containerization ADR. |
| 10 | Vitest + Testing Library in jsdom, written test-first: drop zone validation, outcome rendering, status badges, disabled toggle. No browser e2e yet. |

## Open

Recommended answers; confirm before the UI work starts.

| # | Question | Recommendation |
|---|---|---|
| 12 | Theme | Dark only: charcoal page, `#272D35` cards and dividers, white text, lime for the primary button, active toggle segment, focus rings and drop zone hover. |
| 13 | Status colors | `ready` lime, `queued` slate, `processing` light blue with a pulse, `failed` one non-brand error red, also used for destructive buttons. |
| 14 | Layout | One centered column, max about 1000 px: header, drop zone with last-batch outcomes, then the table (checkbox, filename, format, size, status, chunks, pages, uploaded at, delete). |
| 15 | Failure display | A failed row shows its `failureReason` as a short message plus "re-upload to retry"; one code-to-message map covers failure and rejection codes. |
| 16 | Confirmations | Single delete without a dialog; bulk delete with a count confirm; **Flush** requires typing `flush`. |
| 17 | Bulk selection | Select-all covers loaded rows, capped at 100 (the API limit), with a note when capped. |
| 18 | Pagination | 50 rows, then "Load more" on the cursor; polling refreshes the first page only. |
| 19 | Upload progress | A spinner per in-flight batch, no byte progress. |
| 20 | Package layout | Single `package.json`, Vite rooted at `src/web`, `pnpm dev` runs Hono and Vite with `concurrently`, separate server and web `tsconfig` projects. |
