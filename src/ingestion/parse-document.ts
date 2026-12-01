import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { getDocumentProxy } from "unpdf";
import type { DocumentFormat } from "../shared/schemas/document.ts";
import { IngestionFailure } from "./ingestion-failure.ts";

// PDF pages keep their order: pages[0] is page 1, so Chunks can cite page ranges.
export type ParsedDocument =
  | { format: "pdf"; pages: string[] }
  | { format: "md"; text: string }
  | { format: "txt"; text: string };

// Throws IngestionFailure with no_text_layer, invalid_encoding, parse_error or empty_document.
export async function parseDocument(
  bytes: Uint8Array,
  format: DocumentFormat,
): Promise<ParsedDocument> {
  if (format === "pdf") return { format, pages: await parsePdf(bytes) };
  return { format, text: decodeUtf8(bytes) };
}

async function parsePdf(bytes: Uint8Array): Promise<string[]> {
  // pdf.js takes ownership of the buffer it is given, so it gets a copy.
  const pdf = await getDocumentProxy(new Uint8Array(bytes)).catch((cause: unknown) => {
    throw new IngestionFailure("parse_error", { cause });
  });
  try {
    if (pdf.numPages === 0) throw new IngestionFailure("empty_document");
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      pages.push(await pageText(pdf, pageNumber));
      // Yield so a long PDF cannot block the event loop past BullMQ's lock renewal.
      await yieldToEventLoop();
    }
    if (pages.every((page) => page.trim() === "")) throw new IngestionFailure("no_text_layer");
    return pages;
  } catch (cause) {
    if (cause instanceof IngestionFailure) throw cause;
    throw new IngestionFailure("parse_error", { cause });
  } finally {
    await pdf.loadingTask.destroy();
  }
}

type PdfProxy = Awaited<ReturnType<typeof getDocumentProxy>>;

// Same joining as unpdf's extractText: item strings, with a newline where pdf.js saw a line end.
async function pageText(pdf: PdfProxy, pageNumber: number): Promise<string> {
  const content = await (await pdf.getPage(pageNumber)).getTextContent();
  return content.items
    .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
    .join("");
}

// ADR 0005: UTF-8 only. A wrong charset guess would silently garble diacritics.
function decodeUtf8(bytes: Uint8Array): string {
  let text: string;
  try {
    // TextDecoder strips a leading BOM by default.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (cause) {
    throw new IngestionFailure("invalid_encoding", { cause });
  }
  if (text.trim() === "") throw new IngestionFailure("empty_document");
  return text;
}
