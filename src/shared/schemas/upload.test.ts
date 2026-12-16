import { describe, expect, it } from "vitest";
import { isUploadFileCountAllowed, validateUploadFile } from "./upload.ts";

const MB = 1024 * 1024;

describe("validateUploadFile", () => {
  it.each([
    ["report.pdf", "application/pdf", "pdf"],
    ["notes.md", "text/markdown", "md"],
    ["notes.md", "text/x-markdown", "md"],
    ["notes.md", "text/plain", "md"],
    ["notes.txt", "text/plain", "txt"],
    ["notes.txt", "text/plain; charset=utf-8", "txt"],
    ["REPORT.PDF", "Application/PDF", "pdf"],
  ])("accepts %s sent as %s as format %s", (filename, mimeType, format) => {
    expect(validateUploadFile({ filename, mimeType, sizeBytes: 1000 })).toEqual({
      ok: true,
      format,
    });
  });

  it.each([
    ["contract.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["no-extension", "text/plain"],
    ["archive.pdf.zip", "application/zip"],
  ])("rejects %s as unsupported_format", (filename, mimeType) => {
    expect(validateUploadFile({ filename, mimeType, sizeBytes: 1000 })).toEqual({
      ok: false,
      code: "unsupported_format",
    });
  });

  it.each([
    ["report.pdf", "text/plain"],
    ["notes.txt", "application/pdf"],
    ["notes.txt", "text/markdown"],
    ["notes.md", ""],
  ])("rejects %s sent as %s as mime_mismatch", (filename, mimeType) => {
    expect(validateUploadFile({ filename, mimeType, sizeBytes: 1000 })).toEqual({
      ok: false,
      code: "mime_mismatch",
    });
  });

  it("accepts a file of exactly 20 MB and rejects one byte more as file_too_large", () => {
    const file = { filename: "big.pdf", mimeType: "application/pdf" };
    expect(validateUploadFile({ ...file, sizeBytes: 20 * MB }).ok).toBe(true);
    expect(validateUploadFile({ ...file, sizeBytes: 20 * MB + 1 })).toEqual({
      ok: false,
      code: "file_too_large",
    });
  });

  it("rejects a supported 0-byte file as empty_file", () => {
    expect(
      validateUploadFile({ filename: "notes.txt", mimeType: "text/plain", sizeBytes: 0 }),
    ).toEqual({
      ok: false,
      code: "empty_file",
    });
  });

  it("keeps existing validation checks ahead of empty_file", () => {
    expect(
      validateUploadFile({
        filename: "empty.exe",
        mimeType: "application/octet-stream",
        sizeBytes: 0,
      }),
    ).toEqual({
      ok: false,
      code: "unsupported_format",
    });
    expect(
      validateUploadFile({ filename: "empty.pdf", mimeType: "text/plain", sizeBytes: 0 }),
    ).toEqual({
      ok: false,
      code: "mime_mismatch",
    });
  });
});

describe("isUploadFileCountAllowed", () => {
  it.each([1, 10])("allows %i files per request", (count) => {
    expect(isUploadFileCountAllowed(count)).toBe(true);
  });

  it.each([0, 11])("refuses %i files", (count) => {
    expect(isUploadFileCountAllowed(count)).toBe(false);
  });
});
