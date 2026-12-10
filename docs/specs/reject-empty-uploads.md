# Reject empty uploads

Source: [martinhoangdev/simple-rag-system#6](https://github.com/martinhoangdev/simple-rag-system/issues/6)

A 0-byte file is accepted on upload today: it gets a **Document**, a temp file and a queue job, and only the worker fails it later as `empty_document`. Reject it at upload instead, in the browser and in the BFF, with its own rejection code, so nothing is stored or queued for it.

In scope: a new upload rejection code `empty_file` in `src/shared/schemas/upload.ts`, its use on the server (`src/ingestion/upload-documents.ts`) and in the web drop zone, its user message, and the ingestion spec.

Out of scope: files that are not 0 bytes but hold only whitespace. They keep today's path and fail as `empty_document` in the worker.

## Acceptance criteria

- **AC1 Validation.** `validateUploadFile` returns `{ ok: false, code: "empty_file" }` for a file of 0 bytes with a supported extension and matching MIME type. The existing checks keep their order and win first: an empty `.exe` is still `unsupported_format`, an empty `.pdf` sent as `text/plain` is still `mime_mismatch`.
- **AC2 Upload.** `POST /api/documents` with an empty `.txt` and a non-empty `.md` answers 202. The `.txt` result is `{ outcome: "rejected", error: { code: "empty_file" } }`, the `.md` result is `accepted`, and no **Document**, temp file or queue job exists for the empty file.
- **AC3 Browser.** Dropping an empty `.txt` in the web UI shows "The file is empty." for it and does not send it to the server. Other files dropped with it are still uploaded.
- **AC4 Unchanged path.** A `.txt` holding only whitespace is still accepted on upload and fails as `empty_document`, as today.
- **AC5 Docs.** `docs/specs/ingestion.md` lists `empty_file` among the upload checks and the rejection codes.

## Plan

- [x] Reject zero-byte files with `empty_file` after format and MIME validation (AC1)
- [x] Reject zero-byte server uploads before storage while preserving whitespace-only uploads (AC2, AC4)
- [x] Reject zero-byte browser drops, show the message, and upload other files (AC3)
- [x] Document `empty_file` in the ingestion upload checks and rejection codes (AC5)

## Acceptance criterion | Test

| Acceptance criterion | Test |
|---|---|
| AC1 | `src/shared/schemas/upload.test.ts` — "checks %s by format and MIME type before size" |
| AC2 | `src/api/http/app.test.ts` — "answers 202 with empty_file while accepting the non-empty file in the batch"; `src/ingestion/upload-documents.test.ts` — "rejects an empty file before storing or queueing it while accepting the rest of the batch" |
| AC3 | `src/web/app.test.tsx` — "rejects an empty file without sending it and still uploads other dropped files" |
| AC4 | `src/ingestion/upload-documents.test.ts` — "still accepts a whitespace-only text file for worker parsing"; `src/ingestion/parse-document.test.ts` — "fails a whitespace-only %s as empty_document" |
| AC5 | `docs/specs/ingestion.md` — upload flow and per-file rejection codes list `empty_file` |
