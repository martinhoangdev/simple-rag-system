import { describe, expect, it } from "vitest";
import { IngestionFailure } from "./ingestion-failure.ts";
import { parseDocument } from "./parse-document.ts";
import {
  makeImageOnlyPdf,
  makePdf,
  utf8,
  utf8WithBom,
  windows1250Sample,
} from "./test-fixtures.ts";

async function failureReasonOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof IngestionFailure)) throw new Error("expected an IngestionFailure");
  return error.reason;
}

describe("parseDocument", () => {
  it("returns the text of each PDF page in order", async () => {
    const bytes = await makePdf(["Policy terms on page one", "Claims process on page two"]);

    const parsed = await parseDocument(bytes, "pdf");

    expect(parsed.format).toBe("pdf");
    expect(parsed.format === "pdf" && parsed.pages.map((page) => page.trim())).toEqual([
      "Policy terms on page one",
      "Claims process on page two",
    ]);
  });

  it("fails a PDF without a text layer as no_text_layer", async () => {
    expect(await failureReasonOf(parseDocument(await makeImageOnlyPdf(), "pdf"))).toBe(
      "no_text_layer",
    );
  });

  it("fails bytes that are not a PDF as parse_error", async () => {
    expect(await failureReasonOf(parseDocument(utf8("not a pdf"), "pdf"))).toBe("parse_error");
  });

  it.each(["md", "txt"] as const)("decodes %s as UTF-8 and strips the BOM", async (format) => {
    expect(await parseDocument(utf8WithBom("Žltý kôň"), format)).toEqual({
      format,
      text: "Žltý kôň",
    });
  });

  it.each(["md", "txt"] as const)("fails Windows-1250 %s as invalid_encoding", async (format) => {
    expect(await failureReasonOf(parseDocument(windows1250Sample(), format))).toBe(
      "invalid_encoding",
    );
  });

  it.each(["md", "txt"] as const)(
    "fails a whitespace-only %s as empty_document",
    async (format) => {
      expect(await failureReasonOf(parseDocument(utf8(" \n\t\n"), format))).toBe("empty_document");
    },
  );
});
