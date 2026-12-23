// Flattened PDF export: the marked JPEGs are the only content. No text layer, no form
// fields, no metadata (no Producer/Creator/dates) that could identify the tool or time.

import { PDFArray, PDFDocument, PDFName, PDFNumber, PDFRawStream, type PDFImage } from 'pdf-lib';
import type { PdfPage } from './protocol';

const MM = 72 / 25.4;
/** ISO/IEC 7810 ID-1, in PDF points. */
export const ID1 = { w: 85.6 * MM, h: 53.98 * MM } as const;
const A4 = { w: 210 * MM, h: 297 * MM } as const;

type Box = { w: number; h: number };

/** Card box in the image's own orientation (portrait IDs exist). */
function cardBox(img: PDFImage): Box {
  return img.width >= img.height ? ID1 : { w: ID1.h, h: ID1.w };
}

/** Contain-fit `img` into `box` placed at (x, y). */
function fit(img: PDFImage, box: Box, x: number, y: number) {
  const s = Math.min(box.w / img.width, box.h / img.height);
  const width = img.width * s;
  const height = img.height * s;
  return { x: x + (box.w - width) / 2, y: y + (box.h - height) / 2, width, height };
}

export async function buildPdf(pages: PdfPage[], layout: 'card' | 'a4'): Promise<Blob> {
  if (pages.length === 0) throw new Error('nothing to export');
  const doc = await PDFDocument.create({ updateMetadata: false });
  const images = await Promise.all(pages.map(async (p) => doc.embedJpg(new Uint8Array(await p.jpeg.arrayBuffer()))));

  if (layout === 'card') {
    for (const img of images) {
      const box = cardBox(img);
      doc.addPage([box.w, box.h]).drawImage(img, fit(img, box, 0, 0));
    }
  } else {
    // Both sides stacked at true size, so a printout can be measured against the real card.
    const page = doc.addPage([A4.w, A4.h]);
    let top = A4.h - 30 * MM;
    for (const img of images) {
      const box = cardBox(img);
      top -= box.h;
      page.drawImage(img, fit(img, box, (A4.w - box.w) / 2, top));
      top -= 12 * MM;
    }
  }

  const bytes = await doc.save({ useObjectStreams: true });
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
}

const MAX_PDF_BYTES = 60 * 1024 * 1024;
const MAX_PDF_IMAGES = 12;

/**
 * The JPEG images embedded in a PDF, byte for byte (DCTDecode streams are stored as-is).
 * That is exactly what waxseal exported, so the hidden ID survives intact, which a
 * screenshot of the page would not preserve. No rendering, no text, no scripts.
 */
export async function pdfImages(file: Blob): Promise<Blob[]> {
  if (file.size > MAX_PDF_BYTES) throw new Error('el PDF es demasiado grande');
  const doc = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { ignoreEncryption: true, updateMetadata: false });
  const out: { blob: Blob; area: number }[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    const filter = d.lookup(PDFName.of('Filter'));
    const dct = PDFName.of('DCTDecode');
    const isJpeg = filter === dct || (filter instanceof PDFArray && filter.size() === 1 && filter.lookup(0) === dct);
    if (!isJpeg) continue;
    const w = d.lookup(PDFName.of('Width'));
    const h = d.lookup(PDFName.of('Height'));
    const area = w instanceof PDFNumber && h instanceof PDFNumber ? w.asNumber() * h.asNumber() : 0;
    if (area > 0 && area < 120 * 75) continue; // thumbnails, logos
    out.push({ blob: new Blob([obj.contents.slice()], { type: 'image/jpeg' }), area });
  }
  return out
    .sort((a, b) => b.area - a.area)
    .slice(0, MAX_PDF_IMAGES)
    .map((x) => x.blob);
}
