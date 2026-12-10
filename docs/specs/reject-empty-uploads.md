# Reject empty uploads

Issue: https://github.com/martinhoangdev/simple-rag-system/issues/6

A 0-byte file is accepted on upload today: it gets a **Document**, a temp file and a queue job, and only the worker fails it later as `empty_document`. Reject it at upload instead, in the browser and in the BFF, with its own rejection code, so nothing is stored or queued for it.

## Acceptance criteria

- **AC1 Validation.** `validateUploadFile` returns `{ ok: false, code: "empty_file" }` for a file of 0 bytes with a supported extension and matching MIME type. Existing checks keep their order and win first: an empty `.exe` is still `unsupported_format`; an empty `.pdf` sent as `text/plain` is still `mime_mismatch`.
- **AC2 Upload.** `POST /api/documents` with an empty `.txt` and a non-empty `.md` answers 202. The `.txt` result is `{ outcome: "rejected", error: { code: "empty_file" } }`, the `.md` result is `accepted`, and no **Document**, temp file or queue job exists for the empty file.
- **AC3 Browser.** Dropping an empty `.txt` in the web UI shows "The file is empty." for it and does not send it to the server. Other files dropped with it are still uploaded.
- **AC4 Unchanged path.** A `.txt` holding only whitespace is still accepted on upload and fails as `empty_document`, as today.
- **AC5 Docs.** `docs/specs/ingestion.md` lists `empty_file` among the upload checks and the rejection codes.

## Plan

- [ ] Add validation coverage for `empty_file` and its precedence (AC1).
- [ ] Add mixed-batch upload coverage and prove the empty file creates no **Document**, temp file or queue job (AC2).
- [ ] Add browser coverage for mixed dropped files and the empty-file message (AC3).
- [ ] Preserve whitespace-only upload acceptance and `empty_document` worker failure (AC4).
- [ ] Document the upload check and rejection code (AC5).
