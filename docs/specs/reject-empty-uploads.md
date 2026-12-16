# Reject empty uploads

Issue: https://github.com/martinhoangdev/simple-rag-system/issues/6

A 0-byte file must be rejected during upload, before it creates a **Document**, temp file or **Ingestion job**.

The existing upload validation order remains unchanged: unsupported extension, MIME mismatch, file size, then 0-byte check. Files that are not 0 bytes, including whitespace-only text, keep the existing worker path and may fail as `empty_document`.

## Acceptance criteria

- **AC1 Validation.** `validateUploadFile` returns `{ ok: false, code: "empty_file" }` for a 0-byte file with a supported extension and matching MIME type. Existing checks win first.
- **AC2 Upload.** A mixed batch containing an empty `.txt` and a non-empty `.md` gets 202 results; the `.txt` is rejected with `empty_file`, the `.md` is accepted, and no empty-file **Document**, temp file or queue job exists.
- **AC3 Browser.** Dropping an empty `.txt` shows "The file is empty." and does not send it to the server; other dropped files are still uploaded.
- **AC4 Unchanged path.** A `.txt` containing only whitespace is accepted on upload and may fail later as `empty_document`.
- **AC5 Docs.** `docs/specs/ingestion.md` lists `empty_file` among upload checks and per-file rejection codes.

## Plan

- [x] Add `empty_file` validation and server rejection, preserving validation order (AC1, AC2)
- [ ] Add browser rejection and user message (AC3)
- [ ] Add coverage proving whitespace-only files keep the upload path (AC4)
- [ ] Update ingestion documentation (AC5)
