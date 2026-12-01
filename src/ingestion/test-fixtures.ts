import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

// Synthetic fixtures built in memory, so no real client document and no binary file enters the
// repo. Standard PDF fonts cannot encode diacritics, so PDF text stays ASCII.

export async function makePdf(pages: readonly string[]): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = pdf.addPage([595, 842]);
    text.split("\n").forEach((line, i) => {
      page.drawText(line, { x: 50, y: 790 - i * 16, size: 11, font });
    });
  }
  return new Uint8Array(await pdf.save());
}

// A "scan": pages with only vector shapes, no text layer.
export async function makeImageOnlyPdf(): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  page.drawRectangle({ x: 50, y: 400, width: 300, height: 200, color: rgb(0.2, 0.2, 0.2) });
  return new Uint8Array(await pdf.save());
}

export function utf8(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text);
}

export function utf8WithBom(text: string): Uint8Array {
  return new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(text)]);
}

// "Žltý kôň" in Windows-1250, the encoding Slovak and Czech text files often use.
export function windows1250Sample(): Uint8Array {
  return new Uint8Array([0x8e, 0x6c, 0x74, 0xfd, 0x20, 0x6b, 0xf4, 0xf2]);
}
