# Architecture

> **Status: Stages 1–8 complete** — SQLite removed, PostgreSQL (postgres.js) in place.
> Multi-tenant schema with Row-Level Security is live. Queue engine, payments, manager dashboard backend, frontend/agent wiring, agent pairing UI, and production hardening (file retention, order expiry, NEEDS_REVIEW UX, super-admin shop portal) complete.

---

## Component Map

```
┌─────────────────────────────────────────────────────────────┐
│  Student's Phone / Browser                                  │
│  React PWA  (Vite, port 5173 in dev; VPS/CDN in prod)      │
│  Routes: /login /profile /s/:slug/upload /options          │
│          /quote/:id /payment/:id /status/:id /orders        │
└───────────────────┬─────────────────────────────────────────┘
                    │ HTTPS  /api/*  (Authorization: Bearer <token>)
                    ▼
┌─────────────────────────────────────────────────────────────┐
│  Backend (Node 22, Fastify 5, TypeScript, port 3001)        │
│  backend/src/                                               │
│    app.ts          — Fastify factory, plugin registration   │
│    index.ts        — entry point: migrate → initVapid →     │
│                      listen                                 │
│    config.ts       — Zod-validated env parsing (fails fast) │
│    db.ts           — postgres.js pools + withUser /         │
│                      withShop / withWorker helpers          │
│    migrate.ts      — ordered .sql file runner               │
│    storage.ts      — Storage interface + LocalDiskStorage   │
│    middleware.ts   — sessionGuard, agentGuard,              │
│                      verifyGoogleToken                      │
│    gateway.ts      — Razorpay REST + AES-256-GCM encrypt    │
│                      createPaymentLink, voidPaymentLink     │
│    queue.ts        — enqueueOrder, rebalancePrinter,        │
│                      writeOrderEvent                        │
│    reaper.ts       — lease expiry sweeper (10s interval)    │
│    pricing.ts      — calculatePrice(), estimateWait()       │
│    filePipeline.ts — magic-byte, page count, image→PDF,     │
│                      storage_key (not absolute paths)       │
│    push.ts         — VAPID lifecycle, sendPushToUser()      │
│    tokens.ts       — 5-char token per shop per day          │
│    routes/                                                  │
│      authRoutes.ts    — Google auth, sessions, profile      │
│      ordersRoutes.ts  — order CRUD, file upload, pay, poll  │
│      agentRoutes.ts   — claim/complete/fail, printer sync   │
│      managerRoutes.ts — dashboard API (slug-based routing)  │
│      shopRoutes.ts    — public shop info (GET /api/s/:slug) │
│      pushRoutes.ts    — VAPID key, subscribe/unsubscribe    │
│      webhookRoutes.ts — Razorpay webhook (HMAC mandatory)   │
└────────────┬───────────────┬────────────────────────────────┘
             │               │
             │ PostgreSQL     │ HTTPS outbound (Razorpay API)
             ▼               ▼
        campusprint DB   api.razorpay.com
        (two roles:      (Payment Links)
         cp_app RLS,
         cp_worker
         BYPASSRLS)

        backend/uploads/shops/<shopId>/…

┌─────────────────────────────────────────────────────────────┐
│  Shop Manager's Browser (any device)                        │
│  /manager route (same React SPA, session-gated)             │
│  Auth: Google Sign-In (same session as student app)         │
│  Screens: Queue, Printers, Payments, Settings, Stats        │
│  Slug stored in localStorage (campusprint_manager_slug)     │
└───────────────────┬─────────────────────────────────────────┘
                    │ Bearer token + :slug URL param
                    ▼ /api/shops/:slug/*
              (same backend)

┌─────────────────────────────────────────────────────────────┐
│  Shop PC — CampusPrint Electron Agent (Windows)             │
│  agent/src/                                                 │
│    main.ts          — Electron main process, tray, sync     │
│    printJob.ts      — separator page + merge + send         │
│    realPrint.ts     — Electron webContents.print() / lp     │
│    separatorPage.ts — A4 separator PDF generation           │
│    listPrinters.ts  — list OS printers (PowerShell / lpstat)│
│    types.ts         — Order, OrderFile, Printer interfaces  │
│  ui/                — renderer HTML/JS (IPC only)           │
└───────────────────┬─────────────────────────────────────────┘
                    │ Outbound HTTPS only (Authorization: Bearer <rawKey>)
                    │ POST /api/agent/pair            (one-time pairing, no key)
                    │ POST /api/agent/printers/report
                    │ GET  /api/agent/config
                    │ POST /api/agent/heartbeat
                    │ POST /api/agent/claim
                    │ POST /api/agent/complete
                    │ POST /api/agent/fail
                    │ GET  /api/agent/files/:fileId   (streams PDF)
                    │ GET/POST /api/agent/test-print/*
                    ▼
              (same backend)
```

---

## Database Layer (Stage 1)

### Two Connection Pools

| Pool | Postgres Role | Used by |
|------|--------------|---------|
| `appPool` | `cp_app` | Every request handler (RLS enforced) |
| `workerPool` | `cp_worker` | Reaper, retention job, `/api/admin`, migrations |

**Hard rule**: route handlers must **never** import `workerPool` directly. They use the three transaction helpers.

### Transaction Helpers (`db.ts`)

```ts
withUser(userId, fn)   // BEGIN; SET LOCAL app.user_id; fn(sql); COMMIT
withShop(shopId, fn)   // BEGIN; SET LOCAL app.shop_id;  fn(sql); COMMIT
withWorker(fn)         // BEGIN; fn(sql); COMMIT   (worker pool, no RLS context)
```

- Student requests → `withUser` only (never `withShop` simultaneously).
- Shop owner / agent / webhook → `withShop` only (note: single owner model; no staff role as of now).
- Trusted server transitions (payment verified → QUEUED): load order under `withUser`, extract `order.shopId`, re-enter `withShop(order.shopId)` to perform the state change.

### Row-Level Security

RLS policies enforce multi-tenant isolation at the database level:

- **Tenant tables** (`orders`, `order_files`, `payments`, `printers`, `shop_settings`, etc.): visible only when `shop_id = app_shop_id()`.
- **Student orders read**: `student_id = app_user_id()`.
- **Student orders write guard**: WITH CHECK prevents status ∈ {QUEUED, PRINTING, READY} from student context. This is a **DB guarantee**, not just app code.
- `shop_secrets` — **never** exposed to student context (no RLS policy for it in student context).

### SECURITY DEFINER Functions

These bypass RLS for narrow, trusted operations (login, session lookup, agent auth):

| Function | Purpose |
|----------|---------|
| `auth_upsert_user(sub, email, name)` | Create/update user from verified Google token |
| `auth_find_session(token_hash)` | Validate session token hash → user_id |
| `auth_agent(key_hash)` | Validate agent key hash → (agent_id, shop_id); updates last_seen_at |
| `auth_claim_invites(user_id, email)` | Convert pending shop invites → memberships |
| `auth_create_shop(user_id, slug, name)` | Create shop + owner membership atomically |
| `auth_consume_pairing_code(code_hash)` | Consume one-time agent pairing code |

### PL/pgSQL Queue Functions

| Function | Purpose |
|----------|---------|
| `claim_next_order(printer_id, lease_secs)` | Atomic SKIP LOCKED claim for agent |
| `reap_expired_leases()` | Move expired PRINTING → QUEUED (or NEEDS_REVIEW after 2 attempts) |

---

## Component Responsibilities

### Frontend (`frontend/`)

- Student flows: login, profile, upload, options, quote, payment, status polling, order history.
- Manager dashboard (`/manager`): queue, printers, payment confirmation, settings, stats.
- Super-admin portal (`/admin`): shop management, device limits, suspensions.
- No SSR. Deployed as static files.
- **Route Isolation & Bundle Splitting**: Code-split via dynamic imports and Rollup manual chunks (`vendor-react`, `vendor-qrscanner`, `vendor-icons`). Privileged routes (`/manager/*` and `/admin/*`) are gated by pre-render authorization guards (`ManagerRouteGuard` and `AdminRouteGuard`) guaranteeing that unprivileged students can **never** download manager or admin code bundles over the network.
- **Dynamic Third-Party Loading**: Heavy camera QR scanning libraries (`html5-qrcode`) are isolated in their own vendor chunk and loaded strictly on-demand when the user initiates camera scanning.
- **Visibility-Aware Polling**: Status polling on order screens and manager queues pauses when browser tabs are hidden/minimized to preserve battery and cellular data.

### Backend (`backend/src/`)

- Stateless HTTP API process. All state lives in PostgreSQL.
- Validates Google ID tokens server-side with `email_verified` required.
- Processes file uploads: magic-byte validation, page count, image→PDF, stores by `storage_key`.
- Manages order state machine (see [ORDER_LIFECYCLE.md](ORDER_LIFECYCLE.md)).
- On `GET /api/orders/:id`, auto-checks Razorpay every 5 s for AWAITING_PAYMENT orders (rate-limited via `last_gateway_check_at`).
- Sends Web Push to users on READY transition.
- Migration runner runs on every startup (idempotent — skips applied files).

### Agent (`agent/src/`) — Unchanged in Stage 1

- Electron desktop app; single instance enforced.
- **Sync loop** (every 10 s): reports OS printers; fetches config; starts/stops per-printer workers.
- **Worker loop** (every 2 s per enabled printer): heartbeat → check test job → claim via `claim_next_order()` → download PDF via `GET /api/agent/files/:fileId` → print → report result.
- Downloads PDF over HTTPS from `/api/agent/files/:fileId` (no local filesystem reads).
- Never reads `backend/uploads/` directly.

---

## Communication Flows

### Student Payment + Print Flow

```
Student browser          Backend                 Razorpay API          Agent
     │                     │                          │                   │
     │ POST /orders        │                          │                   │
     │ {shopSlug}          │                          │                   │
     │────────────────────▶│ withUser(): INSERT orders │                   │
     │                     │                          │                   │
     │ POST /pay {gateway} │                          │                   │
     │────────────────────▶│                          │                   │
     │                     │ withShop(): createPaymentLink()               │
     │                     │──────────────────────────▶                   │
     │                     │◀── {id, short_url} ───────                   │
     │                     │ status=AWAITING_PAYMENT  │                   │
     │◀── {gatewayUrl} ────│                          │                   │
     │ opens Razorpay tab  │                          │                   │
     │                     │                          │                   │
     │ GET /orders/:id     │                          │                   │
     │ (polls every 3 s)   │                          │                   │
     │────────────────────▶│ fetchLinkStatus()         │                   │
     │                     │──────────────────────────▶                   │
     │                     │◀── "paid" ────────────────                   │
     │                     │ withShop(): status=QUEUED │                   │
     │◀── {status:QUEUED} ─│                          │                   │
     │                     │                          │                   │
     │                     │                          │ POST /agent/claim  │
     │                     │◀─────────────────────────────────────────────│
     │                     │ claim_next_order()        │                   │
     │                     │ status=PRINTING           │                   │
     │                     │──────────────────────────────────────────────▶
     │                     │ GET /agent/files/:fileId                     │
     │                     │◀─────────────────────────────────────────────│
     │                     │ (streams PDF over HTTPS)  │                   │
     │                     │──────────────────────────────────────────────▶
     │                     │                          │ (prints to OS)     │
     │                     │                          │ POST /agent/complete
     │                     │◀─────────────────────────────────────────────│
     │                     │ status=READY             │                   │
     │                     │ sendPushToUser()          │                   │
     │◀── push notification│                          │                   │
```

---

## Technology Versions

| Tech | Version |
|------|---------|
| Node.js | 22+ |
| Fastify | ^5.2.1 |
| postgres.js | ^3.4.5 |
| zod | ^3.24.1 |
| React | ^18.3.1 |
| React Router | ^6.26.2 |
| Vite | ^5.4.8 |
| pdf-lib | ^1.17.1 |
| web-push | ^3.6.7 |
| google-auth-library | ^9.15.1 |
| tsx | ^4.19.3 |
| PostgreSQL | 16 (docker-compose) |

> [!NOTE]
> `node:sqlite` and `DatabaseSync` are completely removed from the backend. Node 22 is still required for other ESM-native features.
