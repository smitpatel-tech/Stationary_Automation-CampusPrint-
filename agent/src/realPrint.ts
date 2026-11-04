/**
 * realPrint.ts — Cross-platform OS printer integration.
 *
 * On Windows (Electron): uses Electron's built-in webContents.print() via a
 *              hidden BrowserWindow. This uses Chromium's PDF renderer which
 *              works with ALL Windows printer drivers (USB, LAN, etc.).
 * On macOS   : uses `lp` (CUPS).
 * On Linux   : uses `lp` (CUPS).
 *
 * Returns a Promise that resolves when the print job is accepted by the OS
 * spooler. Throws on error so the caller can set the order to NEEDS_REVIEW.
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { BrowserWindow } from 'electron';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

/** Runs a PowerShell command asynchronously — never blocks the event loop. */
function runPowerShell(args: string[], timeoutMs = 10000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('powershell', args, { encoding: 'utf8', timeout: timeoutMs }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout as string);
    });
  });
}

export interface PrintOptions {
  printerName: string;   // exact OS printer name
  pdfPath:     string;   // absolute path to the PDF to send
  color:       boolean;  // true = color, false = monochrome
  duplex:      boolean;  // true = duplex (long-edge), false = simplex
  copies?:     number;   // default 1
}

export async function sendToPrinter(opts: PrintOptions): Promise<void> {
  const copies = Math.max(1, opts.copies ?? 1);
  if (process.platform === 'win32') {
    await printWithElectron(opts, copies);
  } else {
    await printCups(opts, copies);
  }
}


// ── Windows spooler helpers ───────────────────────────────────────────────────

interface SpoolerJob { id: number; jobStatus: string; }

/** Async snapshot of live print jobs for a given printer — never blocks the event loop. */
async function getSpoolerJobs(printerName: string): Promise<SpoolerJob[]> {
  try {
    const safe = printerName.replace(/'/g, "''");
    const cmd  =
      `$j=Get-PrintJob -PrinterName '${safe}' -ErrorAction SilentlyContinue;` +
      `if($j){$j|Select-Object Id,JobStatus|ConvertTo-Json -Compress}else{'[]'}`;
    const raw    = await runPowerShell(['-NonInteractive', '-Command', cmd], 8000);
    const parsed = JSON.parse(raw.trim() || '[]');
    const items  = Array.isArray(parsed) ? parsed : [parsed];
    return items.filter(j => j?.Id != null)
                .map(j => ({ id: Number(j.Id), jobStatus: String(j.JobStatus ?? '') }));
  } catch { return []; }
}

/**
 * Polls the Windows spooler until our job finishes.
 * Resolves on: job gone from queue, status contains "Printed" or "Complete".
 * Rejects  on: status contains "Error", "Offline", or "UserIntervention".
 * Resolves after timeoutMs (ceiling) with a warning — same ceiling real
 * print-management software uses. Post-spooler jams need the manager dashboard
 * "mark failed / reprint" button.
 */
async function pollSpoolerUntilDone(
  printerName: string,
  knownIds: Set<number>,
  timeoutMs = 120_000,
): Promise<void> {
  const deadline   = Date.now() + timeoutMs;
  let ourJobSeen   = false;

  while (Date.now() < deadline) {
    await new Promise<void>(r => setTimeout(r, 2000));

    const jobs    = await getSpoolerJobs(printerName);   // ← now properly async
    const ourJobs = jobs.filter(j => !knownIds.has(j.id));

    if (ourJobs.length > 0) ourJobSeen = true;

    if (ourJobSeen && ourJobs.length === 0) {
      console.log(`[realPrint] ✅ Spooler: job cleared (printed successfully)`);
      return;
    }

    for (const job of ourJobs) {
      const s = job.jobStatus.toLowerCase();
      console.log(`[realPrint] Spooler job #${job.id}: "${job.jobStatus}"`);
      if (s.includes('error') || s.includes('offline') || s.includes('userintervention')) {
        throw new Error(`Print job failed in spooler: "${job.jobStatus}"`);
      }
      if (s.includes('printed') || s.includes('complete')) {
        console.log(`[realPrint] ✅ Spooler: job #${job.id} → ${job.jobStatus}`);
        return;
      }
    }
  }

  console.warn(`[realPrint] ⚠️  Spooler poll timed out — treating as success`);
}

// ── Windows: Electron built-in PDF printing ───────────────────────────────────
async function printWithElectron(opts: PrintOptions, copies: number): Promise<void> {
  // 1. Snapshot BEFORE submit — async so it never blocks the event loop
  const knownIds = new Set((await getSpoolerJobs(opts.printerName)).map(j => j.id));
  console.log(`[realPrint] Spooler snapshot: ${knownIds.size} existing job(s) for "${opts.printerName}"`);

  const fileUrl = pathToFileURL(opts.pdfPath).href;
  console.log(`[realPrint] Loading PDF: ${fileUrl}`);
  console.log(`[realPrint] Printing to: "${opts.printerName}"`);

  // 2. Only the callback-based webContents.print() is wrapped in a Promise
  await new Promise<void>((resolve, reject) => {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true },
    });

    win.loadURL(fileUrl);

    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        win.webContents.print(
          {
            silent:          true,
            printBackground: false,
            deviceName:      opts.printerName,
            color:           opts.color,
            copies:          copies,
            duplexMode:      opts.duplex ? 'longEdge' : 'simplex',
            margins:         { marginType: 'none' },
          },
          (success, failureReason) => {
            win.close();
            if (!success) {
              console.error(`[realPrint] ❌ Spooler rejected job: ${failureReason}`);
              reject(new Error(`Print failed: ${failureReason}`));
              return;
            }
            console.log(`[realPrint] ✅ Spooler accepted job — polling for completion...`);
            resolve();
          }
        );
      }, 1500);
    });

    win.webContents.once('did-fail-load', (_event, code, desc) => {
      win.close();
      reject(new Error(`Failed to load PDF: ${desc} (${code})`));
    });
  });

  // 3. Poll spooler OUTSIDE the Promise — properly async, doesn't block anything
  await pollSpoolerUntilDone(opts.printerName, knownIds);
}

// ── macOS / Linux (CUPS) ──────────────────────────────────────────────────────
function printCups(opts: PrintOptions, copies: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('lp', [
      '-d', opts.printerName,
      '-n', String(copies),
      '-o', opts.color  ? 'ColorModel=Color'         : 'ColorModel=Gray',
      '-o', opts.duplex ? 'sides=two-sided-long-edge' : 'sides=one-sided',
      opts.pdfPath,
    ], (err) => { if (err) reject(err); else resolve(); });
  });
}

export interface OsPrinterInfo {
  name:     string;
  isOnline: boolean;  // false = driver installed but device not connected/off
}

/** Lists OS-installed printers WITH their real online status.
 *
 * Strategy (Windows):
 *   1. Get all printer names from Win32_Printer (the authoritative name list).
 *   2. Get physical device presence from Get-PnpDevice -Class Printer.
 *      PnP queries the actual hardware tree — Present=false means USB is unplugged.
 *   3. Cross-reference: a printer is online only if its PnP device is Present=true AND Status=OK.
 *   4. Printers with no PnP entry (e.g. virtual/network) are assumed online.
 */
export async function listOsPrinters(): Promise<OsPrinterInfo[]> {
  try {
    if (process.platform === 'win32') {
      // Pass multi-line script as a single PowerShell -Command argument (no shell quoting issues)
      const script =
        '$printers = Get-CimInstance Win32_Printer | Select-Object -ExpandProperty Name; ' +
        '$pnp = Get-PnpDevice -Class Printer -ErrorAction SilentlyContinue | Select-Object FriendlyName,Status,Present; ' +
        '$result = foreach ($name in $printers) { ' +
        '  $match = $pnp | Where-Object { $_.FriendlyName -like "*$($name.Trim())*" -or $name -like "*$($_.FriendlyName.Trim())*" } | Select-Object -First 1; ' +
        '  $online = if ($match) { $match.Present -eq $true -and $match.Status -eq "OK" } else { $true }; ' +
        '  [PSCustomObject]@{ Name=$name; IsOnline=$online } ' +
        '}; ' +
        '$result | ConvertTo-Json -Compress';

      const raw = await runPowerShell(
        ['-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        15000
      );

      const parsed: { Name: string; IsOnline: boolean }[] = JSON.parse(raw.trim());
      const items = Array.isArray(parsed) ? parsed : [parsed];
      return items
        .filter(p => p?.Name)
        .map(p => ({ name: p.Name.trim(), isOnline: p.IsOnline === true }));
    } else {
      // macOS/Linux: lpstat (async via execFile)
      return new Promise((resolve) => {
        execFile('lpstat', ['-p'], { encoding: 'utf8' }, (err, stdout) => {
          if (err) { resolve([]); return; }
          resolve(
            (stdout as string).split(/\r?\n/)
              .filter(l => l.startsWith('printer '))
              .map(l => ({ name: l.split(/\s+/)[1] ?? '', isOnline: !l.includes('disabled') }))
              .filter(p => p.name)
          );
        });
      });
    }
  } catch { return []; }
}
