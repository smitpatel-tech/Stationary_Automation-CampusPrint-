/**
 * filePipeline.ts — upload validation, page counting, image→PDF conversion.
 *
 * Magic-byte checks guarantee type safety regardless of filename/MIME.
 * Images are converted to A4 PDF using pdf-lib (landscape-aware).
 *
 * Storage layout (relative keys — never absolute paths):
 *   shops/<shopId>/<orderId>/<fileId>-original.<ext>   (raw upload)
 *   shops/<shopId>/<orderId>/<fileId>.pdf               (print-ready PDF)
 *
 * These keys are stored in order_files.storage_key and order_files.pdf_key.
 */

import { PDFDocument } from 'pdf-lib';
import { storage }     from './storage.js';

export type FileType = 'pdf' | 'jpg' | 'png';

// ─── Magic-byte detection ─────────────────────────────────────────────────────

export function detectFileType(bytes: Buffer): FileType | null {
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'pdf';
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF)                       return 'jpg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47)  return 'png';
  return null;
}

// ─── Page counting ────────────────────────────────────────────────────────────

export async function countPages(type: FileType, bytes: Buffer): Promise<number> {
  if (type === 'pdf') {
    try {
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      return doc.getPageCount();
    } catch {
      throw new Error('PDF file appears to be corrupt or password-protected');
    }
  }
  return 1; // images are always 1 page
}

// ─── Image → PDF conversion ───────────────────────────────────────────────────

const A4_W = 595.28;
const A4_H = 841.89;

export async function imageToPdf(
  type:        'jpg' | 'png',
  bytes:       Buffer,
  orientation: 'portrait' | 'landscape',
): Promise<Buffer> {
  const doc = await PDFDocument.create();

  // Safeguard: pdf-lib's JpegEmbedder inspects imageData.buffer directly with DataView
  // ignoring byteOffset. Ensure we pass an independent ArrayBuffer with byteOffset = 0.
  const imageBytes = new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

  const img = type === 'jpg'
    ? await doc.embedJpg(imageBytes)
    : await doc.embedPng(imageBytes);

  const { width: imgW, height: imgH } = img.scale(1);
  const [pageW, pageH] = orientation === 'landscape' ? [A4_H, A4_W] : [A4_W, A4_H];
  const page = doc.addPage([pageW, pageH]);

  const margin = 24;
  const scale  = Math.min((pageW - margin * 2) / imgW, (pageH - margin * 2) / imgH);
  const drawW  = imgW * scale;
  const drawH  = imgH * scale;

  page.drawImage(img, {
    x:      (pageW - drawW) / 2,
    y:      (pageH - drawH) / 2,
    width:  drawW,
    height: drawH,
  });

  return Buffer.from(await doc.save());
}

// ─── Main pipeline ────────────────────────────────────────────────────────────

export interface SavedFile {
  storageKey: string;  // raw original (e.g. shops/<shopId>/<orderId>/<fileId>-original.pdf)
  pdfKey:     string;  // print-ready PDF (e.g. shops/<shopId>/<orderId>/<fileId>.pdf)
  fileType:   FileType;
  pageCount:  number;
  filename:   string;
  sizeBytes:  number;
}

export async function processUpload(
  shopId:       string,
  orderId:      string,
  fileId:       string,
  originalName: string,
  bytes:        Buffer,
  orientation:  'portrait' | 'landscape' = 'portrait',
): Promise<SavedFile> {
  const type = detectFileType(bytes);
  if (!type) {
    throw new Error(
      `"${originalName}" is not a supported file type. Please upload PDF, JPG, or PNG only.`
    );
  }

  const storageKey = `shops/${shopId}/${orderId}/${fileId}-original.${type}`;
  await storage.put(storageKey, bytes);

  let pdfKey: string;
  if (type === 'pdf') {
    pdfKey = storageKey;
  } else {
    const pdfBytes = await imageToPdf(type as 'jpg' | 'png', bytes, orientation);
    pdfKey = `shops/${shopId}/${orderId}/${fileId}.pdf`;
    await storage.put(pdfKey, pdfBytes);
  }

  const pageCount = await countPages(type, bytes);

  return {
    storageKey,
    pdfKey,
    fileType:  type,
    pageCount,
    filename:  originalName,
    sizeBytes: bytes.length,
  };
}
