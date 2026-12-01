# Web UI: document management

Status: ready. The ingestion backend in [`ingestion.md`](ingestion.md) is merged; the UI ships as a separate PR on a `feat/web-ui` branch, written test-first. Terms are defined in [`GLOSSARY.md`](../../GLOSSARY.md).

## Decisions

### Scope and behaviour

| # | Decision |
|---|---|
| 1 | Scope: upload, a live list of every **Document** (status, chunk count, failure reason), per-row delete, bulk delete and **Flush**. |
| 2 | Built against the real BFF routes and `hc<AppType>`, no mock layer. |
| 3 | Header has a segmented control "Documents \| Ask". "Ask" is disabled with a "Coming soon" tooltip until retrieval exists; later it becomes routing between two views. |
| 4 | One drop zone (drag-and-drop or picker), up to 10 files, uploads immediately on drop. Each file shows its outcome: `accepted`, `duplicate`, `replaced_failed`, or `rejected` with its code. |
| 5 | The browser pre-validates extension, file count and size with the upload limit constants and `validateUploadFile` from `shared/schemas`. The server validates again. |
| 6 | The list polls `GET /api/documents` every 2 s via a TanStack Query `refetchInterval` function, only while some **Document** is `queued` or `processing`. |
| 7 | Pagination: 50 rows, then "Load more" on the cursor (`useInfiniteQuery`). Polling refreshes the first page only, so rows on later pages update on the next "Load more" or reload. |
| 8 | Upload progress: a spinner per in-flight batch, no byte progress, so uploads stay on the typed `hc` call. |
| 9 | Failure display: a failed row shows a short message for its `failureReason` plus "re-upload to retry". |
| 10 | Confirmations: single delete without a dialog; bulk delete with a "Delete N documents?" dialog; **Flush** requires typing `flush`, matching the API's confirm body. |
| 11 | Bulk selection holds IDs and covers loaded rows only, capped at 100 (the bulk-delete API limit) with a note when capped. IDs that vanish after a refetch are pruned from the selection. |
| 12 | UI text in English, no i18n layer. `src/web/messages.ts` maps every failure reason, rejection code, `duplicate` and `replaced_failed` to a message, typed as a `Record` over the code unions so a new backend code fails `tsc` until it has a message. |
| 13 | Client errors: `src/web/api.ts` wraps `hc`, checks `res.ok`, parses `{ error: { code, message } }` with zod and throws a typed `ApiError` that TanStack Query surfaces. The error body schema lives in `shared/schemas/error.ts` and the server's `onError` uses it too. Request-level failures (400, 500, network) show as one dismissable banner under the header; per-file outcomes stay in the drop zone. |

### Look

| # | Decision |
|---|---|
| 14 | Plain Tailwind with a few Radix primitives (tooltip, dialog). |
| 15 | Theme: dark only, following the ableneo brand ratio. Charcoal `#1D2024` (about 45%): page background and table body. Lime `#CDDE00` (about 40%): a full-width header bar (title and the "Documents \| Ask" toggle in charcoal on lime), section headings, the table header row with charcoal text, the drop zone border that fills solid lime on drag-over, primary buttons, checkboxes and focus rings. White `#FFFFFF` (about 10%): body text and table cells. `#272D35` (about 5%): row dividers, card shadows, dialog overlay. The ratio is a target for the visible chrome; with a full table charcoal dominates. The header shows a text title until a logo asset is provided. |
| 16 | Status badges use only palette colors, each with an icon and a text label so color is never the only signal: `ready` lime, `queued` slate `#49576A`, `processing` light blue `#C3D3FD` with a pulse, `failed` lavender `#B6B0F2` with a warning icon. No red: destructive buttons (delete, bulk delete, **Flush**) are white-outlined ghost buttons, and the danger signal comes from the confirmations in #10. |
| 17 | Layout: one centered column, max about 1000 px: header, drop zone with last-batch outcomes, then the table (checkbox, filename, format, size, status, chunks, pages, uploaded at, delete). Below about 640 px the table scrolls horizontally inside its container; no separate mobile layout. |

### Build and tests

| # | Decision |
|---|---|
| 18 | Single `package.json`, Vite rooted at `src/web`. `pnpm dev` runs Hono (`node --watch`) and Vite with `concurrently`; Vite proxies `/api` to `127.0.0.1:3000`, so the browser stays same-origin. Separate `tsconfig.server.json` (Node types, no DOM) and `tsconfig.web.json` (DOM, JSX, no Node types); `pnpm check` runs `tsc -b` over both. Production serving waits for the containerization ADR. |
| 19 | Import boundary: `web` imports `AppType` (type only) from `api/http/app.ts` and types and values from `shared/schemas`, nothing else; a Biome `noRestrictedImports` rule enforces it. `shared/schemas/upload.ts` is split so the browser-safe part (constants and `validateUploadFile`) does not import `shared/errors.ts`. |
| 20 | Tests: Vitest + Testing Library in a third Vitest project `web` (jsdom, `src/web/**/*.test.tsx`), written test-first: drop zone validation, outcome rendering, status badges, disabled toggle, selection cap and pruning, `ApiError` mapping. No browser e2e yet. |
