# CampusPrint

A client-facing demo for a stationery print shop. Single shop, mobile-first PWA, multiple simulated printers, mock payment default.

---

## Project Layout

```
CampusPrint/
├── PLAN.md          ← source-of-truth brief
├── README.md        ← this file
├── agent/           ← printer worker pool (Node 20+, TypeScript)
├── backend/         ← Fastify API + SQLite (added Stage 1)
└── frontend/        ← React + Vite PWA (added Stage 3)
```

---

## Stage 0 — Agent / Printing Core

### Prerequisites
- Node 20+ (tested on Node 25)
- npm 9+

### Install

**Windows PowerShell**
```powershell
cd agent
npm install
```

**macOS / Linux**
```bash
cd agent
npm install
```

### Run the Stage 0 test

**Windows PowerShell**
```powershell
npm run test-print
```

**macOS / Linux**
```bash
npm run test-print
```

This seeds 4 fake orders and 3 fake printers, runs the multi-worker polling loop, and writes output to `agent/printed/`.

### List installed OS printers

```powershell
npm run printers
```

### What to check after Stage 0
1. `agent/printed/ColorPro/` contains exactly 2 PDFs (the two color orders).
2. `agent/printed/BWFast/` and `agent/printed/BWReliable/` together contain exactly 2 PDFs (the B&W orders split across both printers).
3. Open any PDF — first page is the separator sheet (large token, student name above it).
4. Open a sidecar `.json` — `requiresColor` and `printerName` are consistent.

---

## Stage 1 — Backend Core

### Install

**Windows PowerShell**
```powershell
cd backend
npm install
```

**macOS / Linux**
```bash
cd backend
npm install
```

### Run smoke test (full end-to-end flow, no real printer needed)

```powershell
npm run smoke
```

Starts a Fastify server on port 3099 with an in-memory database, creates 3 orders via HTTP, runs agent claim/complete cycles, and verifies correct printer routing. Should print `✅ ALL 11 CHECKS PASSED`.

### Start dev server

```powershell
# Copy .env.example to .env and fill in GOOGLE_CLIENT_ID first
npm run dev
```

Server runs on `http://localhost:3001`.

### API overview

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| POST | `/api/auth/google` | DEMO_PIN | Google ID token → session |
| POST | `/api/students/profile` | session | Complete profile |
| GET | `/api/students/me` | session | Current student |
| POST | `/api/orders` | session | Create DRAFT order |
| POST | `/api/orders/:id/files` | session | Upload files (multipart) |
| PUT | `/api/orders/:id/files/:fid` | session | Set per-file options |
| GET | `/api/orders/:id/quote` | session | Price + wait estimate |
| POST | `/api/orders/:id/pay` | session | Initiate payment |
| GET | `/api/orders/:id` | session | Status polling |
| GET | `/api/orders` | session | My orders |
| POST | `/api/agent/heartbeat` | AGENT_KEY | Printer liveness |
| POST | `/api/agent/claim` | AGENT_KEY | Claim next eligible order |
| POST | `/api/agent/complete` | AGENT_KEY | Mark order READY |
| POST | `/api/agent/fail` | AGENT_KEY | Mark order NEEDS_REVIEW |

> **Dev-only endpoint** (NODE_ENV ≠ production): `POST /api/dev/student` — creates a test student without Google auth (used by `npm run smoke`).

## Stage 2 — Manager Dashboard

Dashboard served at `http://localhost:3001/manager` (run `npm run dev` in `backend/`).

**Default credentials:** password = `demo123` (override with `MANAGER_PASSWORD` in `.env`).

| Section | What it shows |
|---------|---------------|
| **Pending Payments** | PAYMENT_PENDING orders at top; [Confirm] / [Reject]; browser beep on new arrival |
| **Live Queue** | All active orders in last 24 h, colour-coded by status, with age + assigned printer |
| **Printers** | Live status dot (idle/printing/offline), capability badges, enable + dry-run toggles, inline edit, test page |
| **Settings** | Price per page (B&W + colour), payment provider, shop UPI ID |
| **Today's Totals** | Orders, pages, revenue — broken down by payment method and by printer |

**Warning banner** appears when colour orders are QUEUED but no colour printer is enabled.

**📄 PDF link** on READY orders streams the merged PDF from `agent/printed/` in the browser.

---

## Database Note (Stage 1+)

The backend uses **SQLite** for the demo (`backend/campusprint.db`).
In production, swap the `better-sqlite3` driver for `postgres` / `pg` — schema is identical.
Set `DATABASE_URL` in `.env` to a Postgres connection string and update `db.ts`.

---

## Environment Variables (Stage 1+)

| Variable | Where | Purpose |
|----------|-------|---------|
| `GOOGLE_CLIENT_ID` | backend `.env` + frontend `.env` | Google Sign-In |
| `MANAGER_PASSWORD` | backend `.env` | Dashboard login |
| `DEMO_PIN` | backend `.env` | Gate on student API calls |
| `DATABASE_URL` | backend `.env` (optional) | Override SQLite with Postgres |
| `DRY_RUN` | agent `.env` | Global dry-run toggle (per-printer overrides this) |

---

## Stage 3 — Student Frontend (Screens 1–4)

### Install & run

**Windows PowerShell**
```powershell
cd frontend
copy .env.example .env   # then edit VITE_GOOGLE_CLIENT_ID
npm install
npm run dev              # opens http://localhost:5173
```

**macOS / Linux**
```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

The Vite dev server proxies `/api` to `http://localhost:3001` — start the backend first.

### Screens built (Stage 3)

| Screen | Route | What it does |
|--------|-------|--------------|
| Login | `/login` | Google Sign-In button via GSI CDN; verifies token via backend |
| Profile setup | `/profile` | Name + phone; shown only once on first login |
| Home | `/home` | File picker CTA, My Orders link, PWA install tip |
| Confirm | `/confirm` | Shows file list with real image thumbnails; upload on confirm |
| Options | `/options/:orderId` | Per-file colour/duplex/orientation/copies; "Apply to all" |

### Google Client ID setup (required for Login screen)
1. Go to [Google Cloud Console](https://console.cloud.google.com/) → APIs & Services → Credentials.
2. Create an OAuth 2.0 Web Client ID.
3. Add `http://localhost:5173` as an authorised JavaScript origin.
4. Copy the Client ID into both `frontend/.env` (`VITE_GOOGLE_CLIENT_ID`) and `backend/.env` (`GOOGLE_CLIENT_ID`).

### Production build
```powershell
npm run build   # outputs to frontend/dist/ — deploy to Vercel or Netlify
```

---

## Stage 4 — Quote, Payment & Status Screens

Adds four new frontend screens and one new backend endpoint.

### New backend endpoint

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/shop` | DEMO_PIN | Public shop info: UPI ID, payment provider, prices |

### New frontend screens

| Screen | Route | What it does |
|--------|-------|--------------|
| Quote | `/quote/:orderId` | Per-file price breakdown table, total, estimated wait, available printers |
| Payment | `/payment/:orderId` | UPI QR code (from api.qrserver.com) + "I've paid" button; "Pay Online" mock instant success |
| Status | `/status/:orderId` | Large token card, 4-step stepper, live-polls every 3s, stops on terminal status |
| My Orders | `/orders` | Chronological list with colour-coded status pills, links to status screen |

### Payment flow (demo mode)

- **Pay Online** → `provider=mock` → instantly sets order to `QUEUED`.
- **Pay via UPI** → shows shop UPI QR → "I've paid" → `provider=direct_upi` → sets `PAYMENT_PENDING` → manager confirms on dashboard → `QUEUED`.
- Set shop UPI ID in the manager dashboard → Settings → "Shop UPI ID" to see a real scannable QR.

---

## Stage 6 — Razorpay Payment Gateway

### Setup (TEST mode — no real money)

1. Sign up free at [razorpay.com](https://razorpay.com) → Settings → API Keys → **Generate Test Key**.
2. Add to `backend/.env`:
   ```
   RAZORPAY_KEY_ID=rzp_test_XXXXXXXXXXXXXX
   RAZORPAY_KEY_SECRET=your_secret
   FRONTEND_URL=http://localhost:5173   # or tunnel URL when demo-ing on mobile
   ```
3. In the manager dashboard → Settings → Payment Provider → select **Gateway (Razorpay)**.
4. Restart the backend: `npm run dev` in `backend/`.

### How the gateway flow works

| Step | What happens |
|------|-------------|
| Student clicks **Pay ₹X with Razorpay** | Backend creates a Razorpay Payment Link and returns the short URL |
| Browser opens Razorpay page | New tab with the Razorpay checkout (UPI, cards, netbanking, etc.) |
| Student completes payment | Razorpay marks the link as `paid` |
| Auto-confirm | Status screen polls every 3 s → backend checks Razorpay every 5 s → order moves to `QUEUED` |
| Student sees "In queue" | No manual owner action needed |

### Optional: Instant webhook confirmation (requires tunnel)

```
# Razorpay Dashboard → Webhooks → Add Webhook
URL:    https://<tunnel>.trycloudflare.com/api/webhooks/razorpay
Events: payment_link.paid
Secret: (add to RAZORPAY_WEBHOOK_SECRET in backend/.env)
```

When configured, the order moves to `QUEUED` immediately on payment — no polling delay.

### Graceful fallback

If `RAZORPAY_KEY_ID` is not set, clicking "Pay Online" silently falls back to mock mode so the demo keeps working without any Razorpay account.

---

## Tunnel (Stage 5+)

```powershell
cloudflared tunnel --url http://localhost:3001
```

Register the generated `*.trycloudflare.com` URL as an authorised origin in Google Cloud Console → APIs & Services → Credentials → your OAuth client.
