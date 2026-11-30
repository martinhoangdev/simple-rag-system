# Upload formats: PDF, Markdown and plain text only, UTF-8, no OCR

The MVP accepts `.pdf`, `.md` and `.txt` (extension and MIME type must agree, max 20 MB per file, 10 files per request). PDFs are parsed with `unpdf`, and a PDF without a text layer fails with `no_text_layer` instead of being OCRed. `.md` and `.txt` must be UTF-8 and fail with `invalid_encoding` otherwise, even though Slovak and Czech text files are often Windows-1250, because a clear failure is cheaper than silently garbled diacritics from a wrong charset guess.

## Considered Options

- **DOCX, XLSX, HTML**: deferred until real uploads ask for them.
- **OCR for scanned PDFs**: adds a heavy dependency or another vendor for a case the MVP does not need.
- **Charset detection (`chardet` + `iconv-lite`)**: the planned fix if Windows-1250 uploads turn out to be common.
