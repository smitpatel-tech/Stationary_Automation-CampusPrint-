# CampusPrint — Source-of-Truth Brief

> **Demo for a stationery shop owner.** Must look and feel finished.
> Single shop · No physical printer required (DRY_RUN default) · Mock payment default · Multiple simulated printers.

---

## HOW WE WORK
- Build ONE stage at a time. After each stage: run it, show real output, list what the owner should check by hand, then STOP.
- Don't ask questions. State assumptions in ≤5 lines. Explain each file in 2 lines after writing it.
- Keep README.md updated with exact commands for Windows PowerShell and macOS/Linux.
- Prioritize a polished, obviously-working flow over extra features. Clean, calm UI; no placeholder lorem ipsum; real-looking copy.

---

## SCOPE FOR THIS DEMO
- Single shop (no multi-tenant yet)
- No physical printer required (DRY_RUN default)
- Mock payment as default; direct-UPI-confirm and gateway paths also built
- Multiple simulated printers

---

## ARCHITECTURE

| Layer | Tech |
|-------|------|
| `frontend/` | React + Vite + TypeScript PWA, plain CSS, mobile-first, Vercel / Netlify. **Includes both student screens AND the /manager owner dashboard.** |
| `backend/` | Node 20, TypeScript, Fastify, SQLite (→ Postgres noted in README), pdf-lib, image-to-PDF |
| `agent/` | **Electron desktop app** (Windows installer). Main process runs printer detection + polling workers. Renderer window shows live status. System tray icon. NO local HTTP server. |
| Auth | google-auth-library (npm), backend only; GOOGLE_CLIENT_ID in .env |

### Student app
- React + React Router, deployed to Vercel/Netlify.
- Route `/manager` (inside the same frontend project) serves the owner dashboard, gated by manager password — accessible from any device including the owner's phone.

### Agent (Electron)
- **Main process only talks to the backend** — no local HTTP server, no browser opened to localhost.
- On startup and every heartbeat (10s):
  1. `POST /api/agent/printers/report` — tells backend which OS printers are installed.
  2. `GET /api/agent/config` — pulls current config (enabled/disabled, dry_run, capabilities per printer). Diffs against running workers: starts new workers for newly-enabled printers, stops workers for disabled ones.
- One polling/printing worker per enabled printer (unchanged logic).
- **Renderer window**: connection status, per-printer live state (Idle / Printing token X / Error), jobs today, error count. Talks to main via ipcMain/ipcRenderer only — no direct backend calls from renderer.
- **System tray**: green = all idle/printing normally, red = any printer in error state. Right-click: "Open Dashboard" (`shell.openExternal` to the deployed frontend URL), "Pause All", "Quit".
- Closing the window hides it to tray; "Quit" from tray finishes in-progress job then exits.
- Packaged with `electron-builder` as a single Windows installer, auto-launch on login.

---

## DATA MODEL

### students
`id · google_sub (unique) · email · name · phone · profile_complete (bool) · created_at`

### printers
`id · name (unique) · display_name · supports_color (bool) · supports_duplex (bool) · os_printer_name (nullable) · dry_run (bool, per-printer) · enabled (bool) · agent_reported (bool) · owner_configured (bool) · last_reported_at · created_at`

**Derived status field** (returned by API, not stored):
- `needs_setup` — agent_reported=1 AND owner_configured=0 (agent saw it, owner hasn't set capabilities yet)
- `configured` — owner_configured=1 OR agent_reported=0 (manually added or owner-configured)

### orders
`id · student_id · token · status · price · wait_estimate · payment_provider · requires_color (bool, = OR of files' color flags) · claimed_by_printer_id (nullable) · created_at`

### order_files
`id · order_id · filename · type (pdf/jpg/png) · page_count · color (bw/color) · duplex (single/double) · orientation (portrait/landscape, images only) · copies`

### payments
`id · order_id · provider (mock/gateway/direct_upi) · status · amount · utr (nullable) · confirmed_by (nullable) · confirmed_at · gateway_payment_link_id · gateway_url · last_gateway_check_at`

### test_print_jobs
`id · printer_id · status (pending/printing/done/failed) · error (nullable) · created_at · completed_at`
Created by the manager dashboard "Send test page" button; claimed and executed by the matching printer's worker in the Electron agent.

### push_subscriptions
`id · student_id · endpoint · p256dh · auth · created_at`

### Token format
4-digit random number (1000–9999) + random uppercase letter. Unique among today's non-cancelled / non-expired orders. Regenerate on collision. Resets daily.

---

## STATUSES
`DRAFT → AWAITING_PAYMENT → PAYMENT_PENDING → QUEUED → PRINTING → READY → COLLECTED → FAILED → NEEDS_REVIEW → CANCELLED → EXPIRED`

---

## PRINTER ROUTING

- Each printer worker polls independently every 2 s.
- Claim is atomic with a 5-minute lease (prevents two workers grabbing the same order).
- **Color rule:** a color order can only be claimed by a `supports_color = true` printer.
- **Duplex rule:** an order with `double`-sided files is only claimed by a `supports_duplex = true` printer.
- If NO enabled printer can handle an order, it stays QUEUED and the manager dashboard shows a warning banner.
- If a real print call fails, set to `NEEDS_REVIEW`, pause that specific printer's worker, surface loud warning on dashboard.
- Workers only claim orders for printers currently marked `enabled=1` in the last-synced `/agent/config` response.

---

## PRINTING / SEPARATOR SHEET

- `printJob(orderId, printerId)` merges: (1) separator page, (2) each file per its color/duplex/orientation settings.
- Separator page: A4, blank background, order token large in the bottom 30%, student's name small above token.
- **DRY_RUN = true:** write merged PDF to `agent/printed/{printerName}/{token}.pdf` + sidecar `.json`.
- **DRY_RUN = false:** send merged PDF to `os_printer_name` via `pdf-to-printer` (Windows) or `lp` (macOS/Linux), ALSO save audit copy.
- `npm run printers` — lists OS-installed printer names (agent-level script).
- `npm run test-print -- --printer=<name>` — sends one real test page (agent-level script).
- **TEST_PRINT jobs:** created by the manager dashboard, picked up by the matching printer's worker via `GET /api/agent/test-print/pending`, printed through the same `printJob()` path (no separator page), result reported back via complete/fail endpoints.

---

## BACKEND API — AGENT CONTRACT

All agent endpoints use `X-Agent-Key` header.

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/agent/printers/report` | Upsert detected OS printers; mark agent_reported=1 |
| GET  | `/api/agent/config` | All agent-reported printers with current capabilities/enabled/dry_run |
| POST | `/api/agent/heartbeat` | Liveness signal per printer |
| POST | `/api/agent/claim` | Atomic lease claim on oldest eligible QUEUED order |
| POST | `/api/agent/complete` | Mark order READY, fire push notification |
| POST | `/api/agent/fail` | Set order NEEDS_REVIEW, log error |
| GET  | `/api/agent/test-print/pending?printer_id=<id>` | Pending test_print_job for one printer |
| POST | `/api/agent/test-print/:id/claim` | Mark test job as printing |
| POST | `/api/agent/test-print/:id/complete` | Mark test job done |
| POST | `/api/agent/test-print/:id/fail` | Mark test job failed with error message |

---

## STUDENT-FACING FLOW

1. **LOGIN** — "Continue with Google". First login → Profile Setup (name prefilled, phone). Returning users skip to Home.
2. **HOME / NEW ORDER** — "Add files" button, "My Orders" link, install-app tip.
3. **SHARE-RECEIVED CONFIRM SCREEN** — lists each file with thumbnail/name/type. Upload on Confirm only.
4. **PER-FILE OPTIONS** — page count, B&W / Color, Single / Double-sided, copies. Images: portrait / landscape. "Apply to all" shortcut.
5. **QUOTE SCREEN** — total pages, per-file price, estimated wait, which printer(s) can serve it.
6. **PAYMENT METHOD** — "Pay Online" (gateway) vs "Pay via UPI" (QR, "I've Paid").
7. **STATUS SCREEN** — large token, stepper, live-updates every 3 s, queue position / ETA.
8. **MY ORDERS** — past orders for this student.

---

## OWNER-FACING FLOW (Manager Dashboard at /manager in frontend/)

- Accessible from any device via the same deployed URL as students.
- **Live queue table:** token, student, files/pages, options, price, printer (claimed printer name), status, age.
- **PAYMENT_PENDING section** at top, highlighted, with sound on arrival; [Confirm Payment] [Reject].
- **Printers section:** lists printers reported by the Electron agent. "Needs setup" badge for unconfigured ones. Editable: display_name, supports_color, supports_duplex, enabled, dry_run. "Send test page" button (creates a test_print_job, polls for result).
- **Settings:** prices, pause switch (global), gateway vs direct-UPI toggle, shop UPI ID and QR upload.
- **Today's totals:** orders, pages, revenue by payment method and by printer.
- **"Open printout" link** on each READY order.

---

## PAYMENT PROVIDERS

| Provider | Trigger | Confirmation |
|----------|---------|--------------| 
| MockProvider | instant fake success | automatic |
| GatewayProvider | Razorpay/Cashfree TEST mode | auto-polled every 5 s |
| DirectUpiProvider | UPI deep link + QR | owner confirms on dashboard; 15-min expiry |

---

## SAFETY
- `DEMO_PIN` gate on student API calls
- Max 200 pages per order
- 3 orders per device per hour
- PDF / JPG / PNG only (magic-byte check)
- 20 MB per file
- Per-IP rate limits
- Manager password
- Delete files 24 h after final status

---

## STAGES

| # | Name | Key deliverable | Status |
|---|------|----------------|--------|
| **0** | Printing core | `printJob()`, multi-worker polling, separator page, DRY_RUN, `npm run test-print` | ✅ |
| **1** | Backend core | Schema, Google auth, file upload, pricing, token gen, mock payment, agent endpoints | ✅ |
| **2** | Manager dashboard (old HTML) | Queue table, printers section, payment pending, settings, totals | ✅ (replaced in Stage B) |
| **3** | Student frontend 1–4 | Login, profile, home, share-confirm, per-file options | ✅ |
| **4** | Student frontend 5–8 | Quote, payment, status stepper, my orders | ✅ |
| **5** | PWA share target | Share target, tunnel, push notifications, Vercel/Netlify deploy | ✅ |
| **6** | DirectUpiProvider | UPI QR, "I've Paid", dashboard confirm/reject | ✅ |
| **6.5** | Real printer verify | `npm run printers`, `npm run test-print --printer`, dry_run toggle, paper test | ✅ |
| **7** | GatewayProvider | Razorpay/Cashfree TEST mode | ✅ |
| **A** | Backend: report/config/test_print | `/agent/printers/report`, `/agent/config`, `test_print_jobs` table, smoke test | ✅ |
| **B** | Frontend: /manager route | React manager screens (queue, printers, settings, totals) inside frontend/ | ✅ |
| **C** | Agent: Electron app | Main process + renderer window + system tray + electron-builder installer | ✅ |
| **D** | End-to-end check | Full demo order → desktop app → dry-run print → READY on both screens | ✅ |
| **8** | Polish + DEMO_SCRIPT | Empty/loading/error states, styling, DEMO_SCRIPT.md | ✅ |
