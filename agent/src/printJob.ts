/**
 * printJob.ts — Core print-job executor.
 *
 * Given an Order and a Printer:
 *   1. Generates the separator page.
 *   2. Downloads each file's PDF from the backend via GET /api/agent/files/:fileId.
 *   3. Builds a merged PDF (separator + all order files).
 *   4. Always writes the merged PDF + sidecar JSON as an audit record.
 *   5. If printer.dryRun=false and osPrinterName is set, also sends to the OS spooler.
 *
 * File download design:
 *   - The agent no longer reads from the backend's local filesystem.
 *   - All PDFs are fetched over HTTP(S) from GET /api/agent/files/:fileId.
 *   - This works identically in local dev (localhost) and production (remote VPS).
 *   - Downloaded temp files are always deleted in the finally block.
 */

import { PDFDocument } from 'pdf-lib';
import fs              from 'node:fs';
import https           from 'node:https';
import http            from 'node:http';
import os              from 'node:os';
import path            from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSeparatorPage } from './separatorPage.js';
import { sendToPrinter }      from './realPrint.js';
import type { Order, OrderFile, Printer } from './types.js';

const __dirname   = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_ROOT = path.resolve(__dirname, '..', 'printed');

// ─── HTTP file download ───────────────────────────────────────────────────────

/**
 * Downloads the PDF for a single order file from the backend.
 * Saves it to the OS temp directory and returns the temp file path.
 *
 * Security note: The fileId is sent as a URL segment to /api/agent/files/:fileId.
 * The backend resolves the actual disk path via DB lookup — the agent never
 * constructs or touches a server filesystem path.
 *
 * The caller MUST delete the returned temp file after use (done in printJob's finally block).
 */
async function downloadFilePdf(
  file:     OrderFile,
  apiBase:  string,
  agentKey: string,
): Promise<string> {
  const url     = `${apiBase}/files/${file.id}`;
  const tmpPath = path.join(os.tmpdir(), `campusprint-${file.id}-${Date.now()}.pdf`);

  await new Promise<void>((resolve, reject) => {
    const protocol = url.startsWith('https') ? https : http;
    const req = protocol.get(url, { headers: { 'X-Agent-Key': agentKey } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume(); // drain the response so the socket can be reused
        return reject(
          new Error(
            `Failed to download file "${file.filename}" (id: ${file.id}): ` +
            `HTTP ${res.statusCode}`
          )
        );
      }
      const out = fs.createWriteStream(tmpPath);
      res.pipe(out);
      out.on('finish', resolve);
      out.on('error', reject);
    });
    req.on('error', reject);
  });

  return tmpPath;
}

// ─── Main export ──────────────────────────────────────────────────────────────
export interface PrintJobResult {
  outputPath:  string;
  sidecarPath: string;
  totalPages:  number;
  printerName: string;
  dryRun:      boolean;
}

/**
 * @param order    Order to print (files contain id/filename/pageCount but NOT server paths).
 * @param printer  Printer configuration.
 * @param apiBase  Backend API base URL (e.g. "http://127.0.0.1:3001/api/agent").
 * @param agentKey Secret sent as X-Agent-Key header when downloading files.
 */
export async function printJob(
  order:    Order,
  printer:  Printer,
  apiBase:  string,
  agentKey: string,
): Promise<PrintJobResult> {
  const isDryRun  = printer.dryRun || !printer.osPrinterName;
  const tmpFiles: string[] = []; // track temp files so we can always clean up

  try {
    // 1. Separator page
    const sepBytes  = await buildSeparatorPage(order.token, order.studentName);
    const sepDoc    = await PDFDocument.load(sepBytes);

    // 2. Merged PDF
    const merged    = await PDFDocument.create();
    const [sepPage] = await merged.copyPages(sepDoc, [0]);
    merged.addPage(sepPage);

    let totalPages = 1; // separator = 1 physical sheet

    for (const file of order.files) {
      // Download this file's PDF from the backend over HTTP(S)
      const tmpPath = await downloadFilePdf(file, apiBase, agentKey);
      tmpFiles.push(tmpPath); // register for cleanup

      const fileBytes = fs.readFileSync(tmpPath);
      const fileDoc   = await PDFDocument.load(fileBytes);
      const indices   = fileDoc.getPageIndices();
      const pages     = await merged.copyPages(fileDoc, indices);

      for (let c = 0; c < file.copies; c++) {
        pages.forEach(p => merged.addPage(p));
      }
      totalPages += file.pageCount * file.copies;
    }

    const mergedBytes = await merged.save();

    // 3. Always write audit copy
    const outDir      = path.join(OUTPUT_ROOT, printer.name);
    fs.mkdirSync(outDir, { recursive: true });

    const outputPath  = path.join(outDir, `${order.token}.pdf`);
    const sidecarPath = path.join(outDir, `${order.token}.json`);

    fs.writeFileSync(outputPath, mergedBytes);
    fs.writeFileSync(sidecarPath, JSON.stringify({
      token:          order.token,
      studentName:    order.studentName,
      orderId:        order.id,
      printerId:      printer.id,
      printerName:    printer.name,
      osPrinterName:  printer.osPrinterName,
      dryRun:         isDryRun,
      requiresColor:  order.requiresColor,
      requiresDuplex: order.requiresDuplex,
      files: order.files.map(f => ({
        filename:  f.filename,
        pageCount: f.pageCount,
        color:     f.color,
        duplex:    f.duplex,
        copies:    f.copies,
      })),
      totalPages,
      printedAt: new Date().toISOString(),
    }, null, 2));

    // 4. Real print (dry_run=false + osPrinterName set)
    console.log(`[printJob] dryRun=${printer.dryRun}, osPrinterName="${printer.osPrinterName}", isDryRun=${isDryRun}`);
    if (!isDryRun && printer.osPrinterName) {
      await sendToPrinter({
        printerName: printer.osPrinterName,
        pdfPath:     outputPath,
        color:       order.requiresColor,
        duplex:      order.requiresDuplex,
      });
      console.log(`[print] ✅ Sent ${order.token} → "${printer.osPrinterName}"`);
    } else {
      console.log(`[print] 📄 DRY_RUN — wrote ${outputPath}`);
    }

    return { outputPath, sidecarPath, totalPages, printerName: printer.name, dryRun: isDryRun };

  } finally {
    // Always clean up temp files — even if printing fails mid-way.
    // This prevents temp file accumulation if the agent crashes or a download fails.
    for (const tmp of tmpFiles) {
      try { fs.unlinkSync(tmp); } catch { /* ignore — file may not exist if download failed */ }
    }
  }
}
