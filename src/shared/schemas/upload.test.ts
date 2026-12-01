import { describe, expect, it } from "vitest";
import { ValidationError } from "../errors.ts";
import { assertUploadFileCount, validateUploadFile } from "./upload.ts";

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
});

describe("assertUploadFileCount", () => {
  it("allows 1 to 10 files per request", () => {
    expect(() => assertUploadFileCount(1)).not.toThrow();
    expect(() => assertUploadFileCount(10)).not.toThrow();
  });

  it.each([0, 11])("refuses %i files as a ValidationError", (count) => {
    expect(() => assertUploadFileCount(count)).toThrow(ValidationError);
  });
});
