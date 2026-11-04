# Print Agent

## Overview

The CampusPrint Agent is an **Electron desktop application** that runs on the shop PC (Windows primary target). It:
1. Reports OS-installed printers to the backend.
2. Fetches per-printer configuration (enabled, capabilities).
3. Runs one polling worker per enabled printer.
4. Claims QUEUED orders, downloads PDFs over HTTPS, merges them, sends to the OS spooler.
5. Reports success (`READY`) or failure (`NEEDS_REVIEW`) back to the backend.

**Key constraint**: The agent makes only **outbound HTTP calls** to the backend. No inbound ports, no public IP, no port forwarding required.

## Source Files

| File | Purpose |
|------|---------|
| [`agent/src/main.ts`](../agent/src/main.ts) | Electron main process: lifecycle, tray, sync loop, worker loop, IPC |
| [`agent/src/printJob.ts`](../agent/src/printJob.ts) | Downloads files, builds separator page + merged PDF, calls `sendToPrinter` |
| [`agent/src/realPrint.ts`](../agent/src/realPrint.ts) | OS-level printing: Electron `webContents.print()` (Windows) or `lp` (macOS/Linux) |
| [`agent/src/separatorPage.ts`](../agent/src/separatorPage.ts) | A4 separator page PDF with token + student name |
| [`agent/src/listPrinters.ts`](../agent/src/listPrinters.ts) | Lists OS printers (PowerShell on Windows, `lpstat` on macOS/Linux) |
| [`agent/src/types.ts`](../agent/src/types.ts) | `Order`, `OrderFile`, `Printer` TypeScript interfaces |
| [`agent/ui/index.html`](../agent/ui/index.html) | Renderer window HTML — pairing view + operational view |
| [`agent/ui/renderer.js`](../agent/ui/renderer.js) | Renderer JS — IPC-only; handles pairing form, status display, unpair |

## Configuration & Pairing — ✅ Implemented (Stage 6 / Stage 7)

The agent uses a **pairing flow** — not environment variables — for configuration.

### Pairing Flow

1. **Generate code** — shop owner goes to manager dashboard → Settings → "Generate pairing code".
   - `POST /api/shops/:slug/pairing-codes` (owner-only).
   - Returns an 8-char alphanumeric `code` (TTL 10 min).
   - Stored as `sha256(code)` in `agent_pairing_codes`.
2. **Enter code in the agent UI** — on first launch the agent shows the pairing view (`#pairView`).
   - Operator enters the 8-char code and a friendly name (e.g. `"Front Counter PC"`).
   - Renderer calls `ipcRenderer.invoke('pair', { code, name })`.
3. **Main process pairs** — `ipcMain.handle('pair')`:
   - `POST /api/agent/pair { code, name }` — `auth_consume_pairing_code()` atomically:
     - Deletes the pairing code (one-time use, TTL enforced).
     - Creates an `agents` row with `key_hash = sha256(newKey)`.
     - Returns the raw key **once**.
   - Key is persisted with Electron `safeStorage` (OS credential store — DPAPI on Windows, Keychain on macOS). Never written to disk in plaintext.
   - `isPaired = true`; `syncLoop()` starts.
   - `broadcastState()` → renderer switches to operational view (`#mainView`).
4. **Subsequent launches** — main process loads `agent.key` from `safeStorage` on startup. If found, `isPaired = true` and `syncLoop()` starts immediately; the pairing view is never shown.

### Unpairing

- The renderer's **Unpair** button calls `ipcRenderer.invoke('unpair')`.
- Main process: clears `agentKey`, aborts all workers, deletes `agent.key` from disk.
- Renderer returns to the pairing view on the next `status-update` broadcast.

### Authentication Header

All agent → backend API calls use `Authorization: Bearer <rawKey>`.  
`agentGuard` middleware verifies `sha256(rawKey)` against `agents.key_hash`.

## Renderer UI Views

The renderer (`renderer.js`) manages two mutually exclusive views:

| View | Shown when | Key elements |
|------|-----------|-------------|
| `#pairView` | `state.paired === false` | Code input, agent name input, Pair button, error/success messages |
| `#mainView` | `state.paired === true` | Stats (jobs today, errors), per-printer status |

The connection badge in the header shows:
- **Not paired** (grey) — before pairing
- **Reconnecting…** (amber) — paired but not yet connected to backend
- **Connected** (green) — sync loop successfully called backend

The **Unpair** button is visible only when `#mainView` is shown.

On load, the renderer calls `ipcRenderer.invoke('get-state')` to immediately render the correct view without waiting for the first `status-update` broadcast.

## Timing Constants

| Constant | Value | Purpose |
|----------|-------|---------|
| `POLL_MS` | 2000 ms | Worker loop interval (claim + heartbeat) |
| `SYNC_MS` | 10000 ms | Sync loop interval (report printers + fetch config) |
| `LEASE_DURATION_MS` | 300000 ms (5 min) | Set by backend in claim response |
| Heartbeat throttle | 10000 ms | Heartbeat sent at most once per 10 s per worker |

## Sync Loop

Runs forever every `SYNC_MS` (10 s), **only after pairing**.

```
syncLoop():
  1. listOsPrinters()           → PowerShell Get-Printer (Windows) or lpstat -p
  2. POST /api/agent/printers/report  {printers: [{os_printer_name}, ...]}
  3. GET  /api/agent/config     → [{printer_id, os_printer_name, display_name,
                                     supports_color, supports_duplex, enabled, status}]
  4. isConnected = true
  5. For each remote printer:
       - If new:  create WorkerState; if enabled, start workerLoop()
       - If existing: update fields; start worker if newly enabled; abort if newly disabled
  6. For printers removed from backend: abort their worker
  7. broadcastState() → IPC to renderer
```

## Worker Loop

One loop per enabled printer.

```
workerLoop(printerId, signal):
  repeat every POLL_MS (2 s) while not aborted:
    1. Heartbeat: POST /api/agent/heartbeat {printerId}  (throttled to every 10 s)
    2. Check test job: GET /api/agent/test-print/pending?printer_id=<id>
       → if job found: processJob(isTest=true), then continue immediately
    3. Claim order: POST /api/agent/claim {printerId}
       → if claimed: processJob(isTest=false)
       → if not claimed: clear w.error, broadcastState()
    4. On API error: isConnected=false, broadcastState()
```

## Print Job Execution

### Normal Order

```
processJob(isTest=false):
  w.isPrinting = true; w.printingToken = order.token; broadcastState()
  printJob(order, printer, apiBase, agentKey):
    1. Pre-flight: check printer exists in Get-Printer and is not Offline/Error
       → if check fails: throw → report fail
    2. buildSeparatorPage(token, studentName)  → A4 PDF
    3. PDFDocument.create() (merged)
    4. Copy separator page into merged
    5. For each order file:
         downloadFilePdf(file, apiBase, agentKey):
           → GET /api/agent/files/:fileId (Authorization: Bearer <key>)
           → Backend: DB lookup → storage.stream(pdf_key)
           → Agent: save to os.tmpdir() temp file
         Read temp file bytes → load as PDFDocument
         Copy all pages × copies into merged
         (temp file deleted in finally block)
    6. merged.save() → mergedBytes
    7. Write agent/printed/{printerName}/{token}.pdf   (audit copy always written)
    8. Write agent/printed/{printerName}/{token}.json  (sidecar)
    9. sendToPrinter({printerName, pdfPath, color, duplex})  ← always called (no dry run)
  POST /api/agent/complete {printerId, orderId}
  jobsToday++
```

> [!IMPORTANT]
> There is **no dry-run mode** in the production agent. `sendToPrinter()` is always called. The `dry_run` column has been removed from the `printers` table. Before the job runs, a pre-flight check verifies the printer exists and is not in an error state.

### Test Print Job

```
processJob(isTest=true):
  POST /api/agent/test-print/{id}/claim
  Generate test PDF (PDFDocument with "TEST PAGE" text)
  Write to OS temp dir
  sendToPrinter(...)
  POST /api/agent/test-print/{id}/complete
  Delete temp file after 5 s
```

### On Failure (either type)

```
w.error = err.message; errorsToday++
If test: POST /api/agent/test-print/{id}/fail {error}
If normal: POST /api/agent/fail {printerId, orderId, error}
  → Backend: sets order to NEEDS_REVIEW; disables printer; re-enqueues if attempts < 2
```

> [!CAUTION]
> After a failure, the worker loop continues running — it does not automatically pause the printer. The manager must intervene via the dashboard.

## Real OS Printing

Source: [`realPrint.ts`](../agent/src/realPrint.ts)

### Windows (Electron `webContents.print()`)

1. Creates a hidden `BrowserWindow`.
2. Loads the merged PDF via `file://` URL (`pathToFileURL` for correct encoding).
3. Waits for `did-finish-load` + 1500 ms delay (for Chromium PDF rendering).
4. Calls `webContents.print({ silent: true, deviceName, color, copies, duplexMode })`.
5. On success: resolves promise. On failure: rejects (→ `NEEDS_REVIEW`).

### macOS / Linux (`lp` / CUPS)

Calls `lp -d <printerName> -n <copies> -o ColorModel=... -o sides=... <pdfPath>`.

## Separator Page

Source: [`separatorPage.ts`](../agent/src/separatorPage.ts)

- A4 page, white background.
- Order token in large text in the lower 30% of the page.
- Student name in smaller text above the token.
- Generated using `pdf-lib`.

## Duplicate Print Prevention

The atomic claim in `claim_next_order()` uses `FOR UPDATE SKIP LOCKED` at the database level:

```sql
UPDATE orders SET status = 'PRINTING', claimed_by_printer_id = p_printer_id,
       lease_expires_at = now() + make_interval(secs => p_lease_seconds)
 WHERE id = (
   SELECT o.id FROM orders o
    WHERE o.shop_id = app_shop_id()
      AND o.status = 'QUEUED'
      AND o.assigned_printer_id = p_printer_id
      AND EXISTS (SELECT 1 FROM printers p WHERE p.id = p_printer_id
                    AND p.enabled AND p.archived_at IS NULL)
    ORDER BY o.priority DESC, o.queued_at ASC
    LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING *;
```

If two workers poll simultaneously, only one gets the row — the other gets zero rows back and returns `{claimed: false}`. This is a DB-level guarantee, not just application logic.

If the agent crashes mid-print, the 5-minute lease expires and `reap_expired_leases()` (run by the worker pool every 10 s) resets the order to QUEUED (or NEEDS_REVIEW after ≥ 2 attempts).

## Agent API Contract

All agent endpoints require `Authorization: Bearer <rawKey>` (the key received during pairing).

| Method | Endpoint | Body / Query | Response |
|--------|----------|-------------|----------|
| POST | `/api/agent/heartbeat` | `{printerId}` | `{ok}` |
| POST | `/api/agent/claim` | `{printerId}` | `{claimed, order?, files?}` |
| GET  | `/api/agent/files/:fileId` | — | PDF binary stream |
| POST | `/api/agent/complete` | `{printerId, orderId}` | `{ok}` |
| POST | `/api/agent/fail` | `{printerId, orderId, error}` | `{ok}` |
| POST | `/api/agent/printers/report` | `{printers:[{os_printer_name}]}` | `{ok, inserted, updated}` |
| GET  | `/api/agent/config` | — | `{printers:[...]}` |
| GET  | `/api/agent/test-print/pending` | `?printer_id=<id>` | `{job}` |
| POST | `/api/agent/test-print/:id/claim` | — | `{ok}` |
| POST | `/api/agent/test-print/:id/complete` | — | `{ok}` |
| POST | `/api/agent/test-print/:id/fail` | `{error?}` | `{ok}` |
| POST | `/api/agent/pair` | `{code, name}` | `{key}` (one-time) |

## Electron Application Features

| Feature | Status | Notes |
|---------|--------|-------|
| System tray icon | ✅ | green (OK) / red (any printer error) |
| Tray: Open Dashboard | ✅ | `shell.openExternal(...)` |
| Tray: Pause All | ✅ | Sets `isPaused=true`; workers skip claim/print |
| Tray: Quit | ✅ | `app.quit()` |
| Hide to tray on close | ✅ | Window close → hide; tray click → show |
| Single instance lock | ✅ | `app.requestSingleInstanceLock()` |
| Auto-launch on login | ✅ | Windows only, `app.setLoginItemSettings` |
| Renderer: pairing view | ✅ | Code + agent name form; calls `pair` IPC |
| Renderer: operational view | ✅ | Connected status, per-printer state, jobs/errors today |
| Renderer: unpair button | ✅ | Calls `unpair` IPC; reverts to pairing view |
| Renderer: direct backend calls | ❌ | Renderer uses IPC only; no direct fetch |
| Key stored in safeStorage | ✅ | DPAPI on Windows; never plaintext on disk |
| electron-builder packaging | ✅ | Windows installer in `agent/release/` |

## Packaging

The agent is packaged with `electron-builder`. A built installer exists at `agent/release/`. Source is in `agent/src/` (TypeScript compiled via tsconfig).
