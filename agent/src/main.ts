import { app, BrowserWindow, Tray, Menu, ipcMain, shell } from 'electron';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listOsPrinters } from './realPrint.js';
import { printJob } from './printJob.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ─── Config ──────────────────────────────────────────────────────────────────
// API_BASE points to the full backend base URL (no /api/agent suffix).
// The agent's raw key is stored in safeStorage — never in env vars.
const API_BASE  = (process.env.API_BASE || 'http://127.0.0.1:3001').replace(/\/$/, '');
const POLL_MS   = 2000;
const SYNC_MS   = 10000;

let agentKey: string | null = null;   // raw key loaded from safeStorage at startup

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

// ─── State ───────────────────────────────────────────────────────────────────
interface WorkerState {
  id: string;
  osPrinterName: string;
  displayName: string;
  enabled: boolean;
  supportsColor: boolean;
  supportsDuplex: boolean;
  isOnline: boolean;

  isPrinting: boolean;
  printingToken: string | null;
  error: string | null;
  abortController: AbortController | null;
}

const workers   = new Map<string, WorkerState>();
let isPaused    = false;
let isConnected = false;
let jobsToday   = 0;
let errorsToday = 0;
let isPaired    = false;   // true once agentKey is loaded

// ─── API Helpers ─────────────────────────────────────────────────────────────
async function agentApi(method: string, endpoint: string, body?: unknown) {
  if (!agentKey) throw new Error('Not paired — no agent key');

  const headers: Record<string, string> = {
    'Authorization': `Bearer ${agentKey}`,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${API_BASE}/api/agent${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${endpoint} → ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

// ─── Pairing ─────────────────────────────────────────────────────────────────
async function pair(code: string, agentName: string): Promise<string> {
  // Use the student/session auth — pairing takes a one-time code via POST /api/agent/pair.
  // This endpoint only needs the code, not an existing agent key.
  const res = await fetch(`${API_BASE}/api/agent/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name: agentName }),
  });
  const json = await res.json().catch(() => ({})) as { key?: string; agentId?: string; error?: string };
  if (!res.ok) throw new Error(json.error ?? `Pairing failed: ${res.status}`);
  if (!json.key) throw new Error('Pairing response missing key');
  return json.key;
}

function loadKey(): string | null {
  const { safeStorage } = require('electron') as typeof import('electron');
  if (!safeStorage.isEncryptionAvailable()) return null;
  try {
    const keyPath = path.join(app.getPath('userData'), 'agent.key');
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const enc = readFileSync(keyPath);
    return safeStorage.decryptString(enc);
  } catch { return null; }
}

function saveKey(raw: string): void {
  const { safeStorage } = require('electron') as typeof import('electron');
  const enc = safeStorage.encryptString(raw);
  const keyPath = path.join(app.getPath('userData'), 'agent.key');
  const { writeFileSync } = require('node:fs') as typeof import('node:fs');
  writeFileSync(keyPath, enc);
}

// ─── UI Updates ──────────────────────────────────────────────────────────────
function broadcastState() {
  if (!mainWindow) return;
  const printers = Array.from(workers.values()).map(w => ({
    id: w.id,
    osPrinterName: w.osPrinterName,
    displayName: w.displayName,
    enabled: w.enabled,
    isOnline: w.isOnline,
    error: w.error,
    printingToken: w.printingToken,
  }));

  mainWindow.webContents.send('status-update', {
    connected: isConnected,
    paired: isPaired,
    jobsToday,
    errorsToday,
    printers,
  });

  if (tray) {
    const hasError = printers.some(p => p.enabled && (p.error || p.isOnline === false));
    const iconPath = path.join(__dirname, hasError ? '../ui/red.png' : '../ui/green.png');
    try { tray.setImage(iconPath); } catch { /* icon missing */ }
    tray.setToolTip(`CampusPrint Agent\n${hasError ? 'Printer offline or error' : 'All good'}`);
  }
}

// ─── Worker Loop ─────────────────────────────────────────────────────────────
async function workerLoop(printerId: string, signal: AbortSignal) {
  let lastHeartbeat = 0;
  while (!signal.aborted) {
    await new Promise(r => setTimeout(r, POLL_MS));
    if (signal.aborted) return;
    if (isPaused || !agentKey) continue;

    const w = workers.get(printerId);
    if (!w || !w.enabled) continue;

    try {
      if (Date.now() - lastHeartbeat > 10000) {
        if (w.isOnline) {
          await agentApi('POST', '/heartbeat', { printerId }).catch(() => {});
        }
        lastHeartbeat = Date.now();
      }

      if (!w.isOnline) {
        await new Promise(r => setTimeout(r, POLL_MS * 5));
        continue;
      }

      // 1. Test print job first
      const testRes = await agentApi('GET', `/test-print/pending?printer_id=${printerId}`);
      if (testRes.job) {
        await processJob(w, testRes.job, true);
        continue;
      }

      // 2. Normal queue
      const claimRes = await agentApi('POST', '/claim', { printerId });
      if (claimRes.claimed && claimRes.order) {
        await processJob(w, claimRes, false);
      } else {
        w.error = null;
        broadcastState();
      }
    } catch {
      isConnected = false;
      broadcastState();
    }
  }
}

async function processJob(w: WorkerState, jobData: Record<string, unknown>, isTest: boolean) {
  w.isPrinting = true;
  const job = isTest ? jobData : (jobData.order as Record<string, unknown>);
  w.printingToken = isTest ? 'TEST' : job.token as string;
  w.error = null;
  broadcastState();

  try {
    if (isTest) {
      await agentApi('POST', `/test-print/${job.id as string}/claim`);

      const { PDFDocument, StandardFonts } = await import('pdf-lib');
      const os = await import('node:os');
      const fs = await import('node:fs');
      const doc  = await PDFDocument.create();
      const page = doc.addPage([595, 842]);
      const font = await doc.embedFont(StandardFonts.HelveticaBold);
      page.drawText('TEST PAGE', { x: 50, y: 700, size: 50, font });
      const pdfBytes = await doc.save();
      const tmpPath  = path.join(os.tmpdir(), `test-${Date.now()}.pdf`);
      fs.writeFileSync(tmpPath, pdfBytes);

      const { sendToPrinter } = await import('./realPrint.js');
      try {
        await sendToPrinter({ printerName: w.osPrinterName, pdfPath: tmpPath, color: w.supportsColor, duplex: w.supportsDuplex });
      } finally {
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      }

      await agentApi('POST', `/test-print/${job.id as string}/complete`);
      jobsToday++;
    } else {
      const order = {
        ...job,
        studentName:    (job.student as Record<string, unknown>)?.name ?? '',
        requiresColor:  job.requires_color === 1 || job.requires_color === true,
        requiresDuplex: job.requires_duplex === 1 || job.requires_duplex === true,
        files: ((jobData.files as unknown[]) || []).map((f: unknown) => {
          const fObj = f as Record<string, unknown>;
          return { ...fObj, orderId: fObj.order_id, pageCount: fObj.page_count };
        }),
      };
      const printer = {
        id: w.id, displayName: w.displayName, osPrinterName: w.osPrinterName,
        supportsColor: w.supportsColor, supportsDuplex: w.supportsDuplex,
        enabled: w.enabled, name: w.displayName,
      };

      const result = await printJob(
        order as Parameters<typeof printJob>[0],
        printer as Parameters<typeof printJob>[1],
        `${API_BASE}/api/agent`,
        agentKey!,
      );
      await agentApi('POST', '/complete', { printerId: w.id, orderId: job.id as string, outputPath: result.outputPath });
      jobsToday++;
    }
  } catch (err: unknown) {
    w.error = err instanceof Error ? err.message : String(err);
    errorsToday++;
    if (isTest) {
      await agentApi('POST', `/test-print/${job.id as string}/fail`, { error: w.error });
    } else {
      await agentApi('POST', '/fail', { printerId: w.id, orderId: job.id as string, error: w.error });
    }
  } finally {
    w.isPrinting    = false;
    w.printingToken = null;
    broadcastState();
  }
}

// ─── Sync Loop ───────────────────────────────────────────────────────────────
async function syncLoop() {
  while (true) {
    if (agentKey) {
      try {
        const osPrinters = await listOsPrinters();
        await agentApi('POST', '/printers/report', {
          printers: osPrinters.map(p => ({
            os_printer_name: p.name,
            is_online:       p.isOnline,
          })),
        });

        const configRes = await agentApi('GET', '/config');
        isConnected = true;

        const remotePrinters: Record<string, unknown>[] = configRes.printers || [];
        const remoteIds = new Set<string>();
        const osPrinterMap = new Map(osPrinters.map(p => [p.name, p.isOnline]));

        for (const rp of remotePrinters) {
          const rpId = rp.printer_id as string;
          remoteIds.add(rpId);
          const enabled  = rp.enabled === true || rp.enabled === 1;
          const isOnline = osPrinterMap.get(rp.os_printer_name as string) ?? false;

          let w = workers.get(rpId);
          if (!w) {
            w = {
              id:             rpId,
              osPrinterName:  rp.os_printer_name as string,
              displayName:    (rp.display_name as string) || (rp.os_printer_name as string),
              enabled,
              supportsColor:  rp.supports_color === true || rp.supports_color === 1,
              supportsDuplex: rp.supports_duplex === true || rp.supports_duplex === 1,
              isOnline,
              isPrinting:     false,
              printingToken:  null,
              error:          null,
              abortController: enabled ? new AbortController() : null,
            };
            workers.set(rpId, w);
            if (enabled) workerLoop(rpId, w.abortController!.signal);
          } else {
            w.osPrinterName  = rp.os_printer_name as string;
            w.displayName    = (rp.display_name as string) || (rp.os_printer_name as string);
            w.supportsColor  = rp.supports_color === true || rp.supports_color === 1;
            w.supportsDuplex = rp.supports_duplex === true || rp.supports_duplex === 1;
            w.isOnline       = isOnline;

            if (enabled && !w.enabled) {
              w.enabled = true;
              w.abortController = new AbortController();
              workerLoop(rpId, w.abortController.signal);
            } else if (!enabled && w.enabled) {
              w.enabled = false;
              w.abortController?.abort();
              w.abortController = null;
            }
          }
        }

        for (const [id, w] of workers.entries()) {
          if (!remoteIds.has(id)) {
            w.abortController?.abort();
            workers.delete(id);
          }
        }

        broadcastState();
      } catch {
        isConnected = false;
        broadcastState();
      }
    }

    await new Promise(r => setTimeout(r, SYNC_MS));
  }
}

// ─── IPC — pairing & control ─────────────────────────────────────────────────
ipcMain.handle('pair', async (_evt, { code, name }: { code: string; name: string }) => {
  try {
    const key = await pair(code, name);
    saveKey(key);
    agentKey  = key;
    isPaired  = true;
    broadcastState();
    syncLoop(); // start loops now that we have a key
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
});

ipcMain.handle('get-state', () => ({
  paired:     isPaired,
  connected:  isConnected,
  jobsToday,
  errorsToday,
  printers:   Array.from(workers.values()).map(w => ({
    id: w.id, osPrinterName: w.osPrinterName, displayName: w.displayName,
    enabled: w.enabled, isOnline: w.isOnline, error: w.error, printingToken: w.printingToken,
  })),
}));

ipcMain.handle('unpair', () => {
  agentKey = null;
  isPaired = false;
  const { unlinkSync } = require('node:fs') as typeof import('node:fs');
  try { unlinkSync(path.join(app.getPath('userData'), 'agent.key')); } catch { /* ignore */ }
  for (const [, w] of workers) w.abortController?.abort();
  workers.clear();
  broadcastState();
});

// ─── Electron App ────────────────────────────────────────────────────────────
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  if (process.platform === 'win32') {
    app.setLoginItemSettings({
      openAtLogin: true,
      path: app.getPath('exe'),
      args: ['--hidden'],
    });
  }

  mainWindow = new BrowserWindow({
    width: 520,
    height: 640,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration:  true,
      contextIsolation: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '../ui/index.html'));

  mainWindow.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) mainWindow!.show();
    broadcastState();
  });

  mainWindow.on('close', e => {
    if (!(app as unknown as Record<string, unknown>).isQuitting) {
      e.preventDefault();
      mainWindow!.hide();
    }
  });

  tray = new Tray(path.join(__dirname, '../ui/green.png'));
  const contextMenu = Menu.buildFromTemplate([
    { label: 'Open Dashboard', click: () => { shell.openExternal(`${API_BASE.replace('/api/agent', '')}/manager`); } },
    { type: 'separator' },
    { label: 'Pause All', type: 'checkbox', checked: isPaused, click: i => { isPaused = i.checked; broadcastState(); } },
    { type: 'separator' },
    { label: 'Quit', click: () => { (app as unknown as Record<string, unknown>).isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(contextMenu);
  tray.on('click', () => { mainWindow?.show(); });

  // Load stored key
  agentKey = loadKey();
  isPaired = !!agentKey;
  broadcastState();

  // Only start loops if already paired
  if (isPaired) syncLoop();
});

app.on('window-all-closed', () => { /* stay in tray */ });
