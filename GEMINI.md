# CampusPrint — Project Hub

> **Antigravity project instructions.** Read this file and the relevant spoke documents in `docs/` before modifying any code.

---

## Project Purpose

CampusPrint is a **multi-tenant stationery print-automation system** for production use. Students upload documents from their phones, choose print options, pay, and collect prints at the counter. A desktop Electron agent running on the shop PC claims print jobs from the backend queue, sends them to OS printers, and reports back.

---

## Architecture Summary

| Layer | Technology | Notes |
|-------|-----------|-------|
| **Frontend** | React 18 + React Router 6 + Vite, TypeScript, plain CSS, PWA | Student screens + `/manager/:slug` owner dashboard in one project |
| **Backend** | Node 22+, Fastify 5, TypeScript, **PostgreSQL 15+** (postgres.js), `tsx` runner | Two connection pools (`cp_app` RLS-enforced, `cp_worker` BYPASSRLS); `withUser`/`withShop`/`withWorker` helpers |
| **Agent** | Electron desktop app (Windows), TypeScript | Outbound-only HTTP to backend; paired via one-time code; key in `safeStorage` |
| **Auth** | Google Sign-In (GSI CDN) → `google-auth-library` on backend | Session token SHA-256 hashed; `HttpOnly Secure SameSite=Lax` cookie |
| **Payments** | Direct UPI (manual confirm) / Razorpay Payment Links | Per-shop secrets AES-256-GCM encrypted; HMAC mandatory; never trust client signal |
| **Push** | Web Push API (`web-push` npm, VAPID keys in `platform_settings`) | Fire-and-forget; stale subs auto-removed on 410 |
| **Storage** | `Storage` interface + `LocalDiskStorage` (`storage.ts`) | Keys: `shops/<shopId>/<orderId>/<fileId>.pdf`; S3/R2 swap requires only a new class |

For full details → **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**

---

## Spoke Documents

| Document | Covers |
|----------|--------|
| [docs/PROJECT_OVERVIEW.md](docs/PROJECT_OVERVIEW.md) | Problem, users, goals, scope, implementation status |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, responsibilities, communication flows |
| [docs/ORDER_LIFECYCLE.md](docs/ORDER_LIFECYCLE.md) | Order status machine, payment paths, printing, completion |
| [docs/DATABASE.md](docs/DATABASE.md) | PostgreSQL schema, RLS, PL/pgSQL functions, migrations, relationships |
| [docs/PAYMENTS.md](docs/PAYMENTS.md) | Payment providers, server-side verification, webhook validation |
| [docs/FILE_HANDLING.md](docs/FILE_HANDLING.md) | Upload validation, storage abstraction, storage keys, access control |
| [docs/PRINT_AGENT.md](docs/PRINT_AGENT.md) | Electron agent, pairing, sync loop, worker loop, real printing |
| [docs/WHATSAPP.md](docs/WHATSAPP.md) | WhatsApp integration status |
| [docs/SECURITY.md](docs/SECURITY.md) | Auth, RLS, session hashing, secrets encryption, webhook HMAC, known gaps |
| [docs/TESTING.md](docs/TESTING.md) | Smoke test (Postgres), acceptance criteria, missing coverage |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Confirmed decisions, rationale, open questions |

---

## Development Conventions

### Before Changing Code
1. **Read this file** and the relevant spoke document(s).
2. **Inspect actual source files** — do not rely solely on documentation.
3. **Never assume** a feature is implemented because it was discussed; verify in the code.

### Stack & Tooling
- Backend: `npm run dev` in `backend/` (tsx watch mode). Port 3001.
- Frontend: `npm run dev` in `frontend/`. Port 5173 (proxies `/api` to 3001).
- Agent: `npm start` in `agent/` (Electron).
- Local Postgres: `cd backend && docker compose up -d` (Postgres 16, port 5432).
- Smoke test: `cd backend && npm run smoke` (requires Postgres running).
- Runtime: **Node 22+** required.

### Naming Conventions
- Order statuses are `SCREAMING_SNAKE_CASE` strings (see `ORDER_LIFECYCLE.md` for the full machine).
- Database IDs are `uuid` (Postgres `gen_random_uuid()`).
- Storage keys: `shops/<shopId>/<orderId>/<fileId>-original.<ext>` and `shops/<shopId>/<orderId>/<fileId>.pdf`.
- Agent output (on shop PC): `agent/printed/{printerName}/{token}.pdf` + sidecar `.json`.

### Request Handler Rules

> [!IMPORTANT]
> These rules are **never to be broken** in request handler code:

1. **Never touch `appPool` or `workerPool` directly in a route handler.** Always use `withUser(userId, fn)` (student context) or `withShop(shopId, fn)` (owner/agent/webhook context — note: single shop owner model; no staff role as of now).
2. **Shop ID never from request body.** Owner: from URL `:slug` + `shop_members` check. Agent: from `auth_agent()`. Webhook: from URL `:shopId` param.
3. **Student transitions to QUEUED require `withShop`.** Load the order, verify payment server-side, then re-enter `withShop(order.shop_id)` to perform the status update. The DB blocks student context from setting QUEUED directly.
4. **`withWorker` is only for:** migration runner, reaper, retention job, `/api/admin` routes.

### Environment Variables
- Never commit real credentials. Copy `.env.example` → `.env` in `backend/`.
- **Backend (required)**:
  - `DATABASE_URL_APP` — postgres.js URL for `cp_app` role (RLS enforced)
  - `DATABASE_URL_WORKER` — postgres.js URL for `cp_worker` role (BYPASSRLS)
  - `SECRETS_MASTER_KEY` — 32-byte hex; used to AES-256-GCM encrypt Razorpay secrets
  - `GOOGLE_CLIENT_ID` — Google OAuth client ID
  - `FRONTEND_URL` — restricts CORS in production
- **Backend (optional)**:
  - `UPLOADS_DIR` — defaults to `uploads/` relative to cwd
  - `SUPER_ADMIN_EMAILS` — comma-separated; gates `/api/admin`
  - `PORT` — defaults to 3001
- **Frontend**: `VITE_GOOGLE_CLIENT_ID`, `VITE_BACKEND_URL`
- **Agent**: configured via pairing flow (Stage 6); pre-Stage 6 uses `API_BASE` env var

**Removed env vars**: `DEMO_PIN`, `MANAGER_PASSWORD`, `AGENT_KEY`, `DATABASE_PATH`, global `RAZORPAY_*` vars. These do not exist in the production codebase.

---

## Security Requirements

1. **Never authorize a print job based on a client-side payment-success signal.** The backend must verify payment independently (Razorpay API polling / webhook HMAC / staff confirmation).
2. **Webhook HMAC is mandatory.** If a shop has no webhook secret, the endpoint returns 401. There is no unauthenticated webhook path.
3. **Session tokens stored as SHA-256 hash only.** The raw token is an `HttpOnly Secure` cookie; its hash is in `sessions.token_hash`.
4. **Agent keys stored as SHA-256 hash only.** The raw key is returned once during pairing and stored by the agent in Electron `safeStorage`.
5. **Razorpay secrets AES-256-GCM encrypted** with `SECRETS_MASTER_KEY`. Never returned to the browser (last 4 chars of key ID only).
6. **RLS is the primary tenant isolation mechanism.** `cp_app` (RLS enforced) cannot see another shop's data. `cp_worker` (BYPASSRLS) is only for cross-shop background jobs.
7. **File downloads** only via `GET /api/agent/files/:fileId` (agent only, order must be PRINTING). Students have no file URL.
8. **`mock` payment provider removed.** If a shop has no Razorpay keys, gateway payments return HTTP 400.

Full security details → **[docs/SECURITY.md](docs/SECURITY.md)**

---

## Testing & Verification Requirements

- Run `cd backend && npm run smoke` after any backend change (requires `docker compose up -d` first).
- Run `cd backend && npx tsc --noEmit` — must exit 0 (zero errors).
- There is no automated frontend test suite. Verify manually.
- After any schema change: new `.sql` file in `backend/migration/`, never edit existing files.

Full details → **[docs/TESTING.md](docs/TESTING.md)**

---

## Documentation Maintenance Rules

- **Read** the hub and relevant spokes before modifying an existing feature.
- **Inspect source code** before assuming documentation is correct.
- When a change affects architecture, database schema, APIs, security, payment states, file handling, or printing behavior, **update the relevant spoke document in the same task**.
- Keep **one authoritative description** of each behavior. Link instead of copying.
- Mark uncertain information as `Unknown` or `Needs verification` — never invent details.
- Clearly label sections as **Implemented**, **Partially implemented**, **Planned**, or **Deprecated**.
- Record significant architectural decisions in **[docs/DECISIONS.md](docs/DECISIONS.md)**.
- Do not rewrite unrelated application code merely to improve documentation.
- **Use Context MCP actively**: `ctx_search` at the start of tasks, `ctx_index` after completing work.

---

## Critical Business Invariants

These are verified requirements — check them whenever touching payment, print, or order code:

1. **Server-side payment verification only** — never trust a client-reported payment result.
2. **Duplicate webhook events** must not double-authorize print jobs — idempotent `WHERE status != 'paid'` check in webhook handler.
3. **Atomic claim** — `claim_next_order()` uses `FOR UPDATE SKIP LOCKED`; only one worker claims an order even with concurrent polls.
4. **The agent makes outbound HTTP calls only** — no inbound ports, no public IP, no port forwarding needed.
5. **Job status must be accurate**: QUEUED → PRINTING → READY (success) or NEEDS_REVIEW (failure). Do not mark READY without the agent reporting success.
6. **Printer failures** set status to `NEEDS_REVIEW` and require manager action; they do not silently mark the job complete.
7. **RLS enforces multi-tenant isolation** — `cp_app` cannot see another shop's data; `cp_worker` must only be used for cross-shop background jobs.
8. **PRINTING is never interrupted** — hold/cancel on a PRINTING order returns 409.
