/**
 * separatorPage.ts
 * Generates a single A4 separator page for an order using pdf-lib.
 *
 * Layout:
 *   - White background
 *   - Student name in small grey text, vertically centred in the top 70%
 *   - Token in large bold text, centred in the bottom 30% of the page
 */

import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

const A4_WIDTH  = 595.28;  // points
const A4_HEIGHT = 841.89;  // points

const BOTTOM_BAND_FRACTION = 0.30; // 30 % of page height for the token

export async function buildSeparatorPage(
  token: string,
  studentName: string,
): Promise<Uint8Array> {
  const doc  = await PDFDocument.create();
  const page = doc.addPage([A4_WIDTH, A4_HEIGHT]);

  const boldFont   = await doc.embedFont(StandardFonts.HelveticaBold);
  const regularFont = await doc.embedFont(StandardFonts.Helvetica);

  // ── Token — large, centred in the bottom 30 % band ──────────────────────
  const bandHeight = A4_HEIGHT * BOTTOM_BAND_FRACTION; // ~252 pt
  const bandY      = 0;                                // bottom of page

  // Fit token text to ~80 % of the band height
  const maxTokenHeight = bandHeight * 0.80;
  const tokenFontSize  = Math.min(maxTokenHeight, 180); // cap at 180 pt

  const tokenWidth = boldFont.widthOfTextAtSize(token, tokenFontSize);
  const tokenX     = (A4_WIDTH - tokenWidth) / 2;
  const tokenY     = bandY + (bandHeight - tokenFontSize) / 2;

  page.drawText(token, {
    x:    tokenX,
    y:    tokenY,
    size: tokenFontSize,
    font: boldFont,
    color: rgb(0.1, 0.1, 0.1),
  });

  // ── Thin dividing line between the two zones ─────────────────────────────
  page.drawLine({
    start: { x: 40,              y: bandHeight },
    end:   { x: A4_WIDTH - 40,  y: bandHeight },
    thickness: 1,
    color: rgb(0.8, 0.8, 0.8),
  });

  // ── Student name — small, centred just above the dividing line ───────────
  const nameFontSize = 18;
  const nameText     = studentName;
  const nameWidth    = regularFont.widthOfTextAtSize(nameText, nameFontSize);
  const nameX        = (A4_WIDTH - nameWidth) / 2;
  const nameY        = bandHeight + 20; // 20 pt above the line

  page.drawText(nameText, {
    x:    nameX,
    y:    nameY,
    size: nameFontSize,
    font: regularFont,
    color: rgb(0.45, 0.45, 0.45),
  });

  // ── "CampusPrint" watermark, top-right corner ────────────────────────────
  const watermarkSize = 11;
  const watermark     = 'CampusPrint';
  const wmWidth       = regularFont.widthOfTextAtSize(watermark, watermarkSize);
  page.drawText(watermark, {
    x:    A4_WIDTH - wmWidth - 20,
    y:    A4_HEIGHT - 24,
    size: watermarkSize,
    font: regularFont,
    color: rgb(0.75, 0.75, 0.75),
  });

  return doc.save();
}
