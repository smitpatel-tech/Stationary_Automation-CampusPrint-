# Decisions

This document records confirmed architectural decisions, their rationale, the alternatives considered, and open questions.

---

## D-01 — PostgreSQL + postgres.js (replaces SQLite)

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: Replaced `node:sqlite` (`DatabaseSync`) with **PostgreSQL 15+** using the `postgres` (postgres.js) driver. Raw parameterized SQL only — no ORM.

**Rationale**:
- Multi-tenant RLS at the DB level is only practical with PostgreSQL.
- `SECURITY DEFINER` functions for auth, `FOR UPDATE SKIP LOCKED` for atomic claim, `WITH CHECK` RLS policies for state-machine guarantees — all require PostgreSQL.
- Horizontal scalability, concurrent writes, and proper ACID isolation.
- postgres.js has zero native compilation (pure JS), excellent TypeScript types, and native tagged-template SQL.

**Tradeoff**: Requires a running Postgres instance (Docker for local dev). Slightly more complex setup than a SQLite file.

**Alternatives considered**:
- `better-sqlite3` / `node:sqlite`: Single-writer, no RLS, no multi-tenant story.
- `pg` + `pg-promise` / `Knex`: More boilerplate; postgres.js is more ergonomic for raw SQL.
- Prisma / Drizzle ORM: Abstraction hides the SECURITY DEFINER and RLS patterns we need to express directly.

**Removed**: `node:sqlite`, `DatabaseSync`, `db.ts` synchronous API, `DATABASE_PATH` env var, `node-sqlite.d.ts`.

---

## D-01b — Two-pool pattern for RLS isolation

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: Two separate postgres.js connection pools:
- `appPool` — role `cp_app`, RLS enforced. Used by all request handlers via `withUser()` / `withShop()`.
- `workerPool` — role `cp_worker`, BYPASSRLS. Used ONLY by: migration runner, reaper, retention job, `/api/admin` routes.

**Rationale**: Prevents accidental bypass of RLS in request handlers. A handler that uses `workerPool` directly will fail code review — there is no path to do so accidentally.

**Rule**: `withWorker()` is strictly for cross-shop background jobs. Never use it in a route handler for shop or student data.

---

## D-02 — Electron agent with outbound-only HTTP

**Status**: Confirmed  
**Date**: Stage C

**Decision**: The shop-PC agent makes only outbound HTTP calls to the backend. No inbound ports are opened on the shop PC.

**Rationale**:
- Shop PCs are behind NAT / firewalls; no port forwarding or public IP required.
- Simpler deployment — install the app, point it at the backend URL, done.
- Backend retains full control of state; agent is a pure consumer.

**Tradeoff**: All communication is poll-based (2 s interval). No real-time push from backend to agent.

**Alternatives considered**:
- WebSocket from backend to agent: Would allow push but requires inbound connection or a persistent outbound WebSocket, adding complexity.
- Local HTTP server on agent: Requires firewall configuration; violates the "no inbound ports" requirement.

---

## D-03 — Multi-tenant PostgreSQL schema with RLS

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: Every tenant table has `shop_id uuid NOT NULL`. RLS policies on all tenant tables enforce `shop_id = app_shop_id()`. The `app_shop_id()` and `app_user_id()` helper functions read transaction-local GUCs.

**Rationale**: Single Postgres database, multiple shops, zero cross-tenant leakage guaranteed by the DB engine. No application-level tenant filtering needed.

**Composite foreign keys** (e.g. `FOREIGN KEY (assigned_printer_id, shop_id) REFERENCES printers (id, shop_id)`) make it impossible at the schema level for a child row to reference a parent in a different shop.

**Removed**: D-03 "Single SQLite file, no multi-tenancy" — superseded by this decision.

---

## D-04 — React `/manager` route inside the student frontend

**Status**: Confirmed  
**Date**: Stage B

**Decision**: The manager dashboard is a React route (`/manager`) inside the same Vite project as the student app — not a separate application.

**Rationale**:
- Single codebase to maintain and deploy.
- Manager can access the dashboard from any device (phone, tablet, desktop) via the deployed URL.
- Simpler Vercel/Netlify deployment.

**Tradeoff (Resolved)**: Originally, the manager bundle was shipped in the monolith. With D-26 (access-gated route splitting), `ManagerApp` is code-split and only fetched if the user has authenticated shop memberships. Students can never download or fetch manager chunks.

---

## D-05 — `claim_next_order()` PL/pgSQL with FOR UPDATE SKIP LOCKED

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: The atomic claim is a PL/pgSQL `SECURITY INVOKER` function (`claim_next_order()`) using `FOR UPDATE SKIP LOCKED`. Called via `withShop(shopId, sql => sql\`SELECT * FROM claim_next_order(${printerId})\`)`.

**Rationale**:
- `FOR UPDATE SKIP LOCKED` is a PostgreSQL primitive that guarantees exactly-once delivery without application-level mutexes.
- RLS (INVOKER) applies — the function can only see orders in the agent's shop.
- `AND status = 'QUEUED'` is inside the DB function, preventing the TOCTOU race described in D-12.
- Two simultaneous claim calls: one gets the row, the other gets zero rows → `{claimed: false}`.

**Replaces**: The old two-statement `SELECT` + `UPDATE` pattern in SQLite (D-05 original). That pattern had a race window between the SELECT and UPDATE.

---

## D-06 — Razorpay Payment Links (not Razorpay Checkout JS)

**Status**: Confirmed  
**Date**: Stage 7

**Decision**: Use Razorpay **Payment Links** (REST API, no JS SDK) rather than Razorpay Standard Checkout (which requires embedding a JS script).

**Rationale**:
- No Razorpay JS SDK needed on the frontend.
- Students are redirected to Razorpay's hosted page in a new tab — simpler and works on all devices.
- Direct REST API calls with HTTP Basic Auth (`key_id:key_secret`) — no additional npm package required.

**Tradeoff**: Slightly less integrated UX (new tab) vs. inline checkout sheet.

---

## D-07 — VAPID keys stored in `platform_settings` table

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: VAPID public/private keys are generated at first startup and persisted in the `platform_settings` table (global, not per-shop).

**Rationale**:
- Keys survive server restarts without a separate secret store.
- Auto-generation means no manual key setup step.

**Tradeoff**: Keys are stored in plain text in the DB. For higher security, consider env vars or a secrets manager. This is an acceptable tradeoff for a single-node deployment.

**Changed from original**: Table is now `platform_settings` (was `settings`). VAPID keys are global platform config, not per-shop.

---

## D-08 — Real Windows printing via Electron `webContents.print()`

**Status**: Confirmed  
**Date**: Stage 6.5

**Decision**: On Windows, send PDFs to the OS printer using Electron's built-in `webContents.print()` (Chromium PDF renderer) rather than `pdf-to-printer` npm package.

**Rationale**:
- Works with all Windows printer drivers (USB, LAN, PDF virtual printers).
- No additional npm package required.
- `pathToFileURL` correctly handles spaces and special characters in file paths.

**Tradeoff**: Requires a 1500 ms delay after `did-finish-load` to let Chromium fully render the PDF. Creates a hidden BrowserWindow per print job.

**macOS/Linux**: Uses `lp` (CUPS) via `execFile` — no Electron dependency for printing.

---

## D-09 — No UTR validation for UPI payments

**Status**: Confirmed (known gap)  
**Date**: Stage 6

**Decision**: The "I've Paid" UPI flow does not collect or validate the UTR (transaction reference number).

**Rationale**: Demo simplicity. UTR validation would require either an integration with the bank/payment provider or manual cross-referencing.

**Current state**: The `payments.utr` column exists in the schema but is never set by any code path.

**If UTR capture is added**: Add an input field in `PaymentScreen.tsx` and pass `utr` in the `POST /api/orders/:id/pay` request body.

---

## D-10 — Magic-byte file type detection (not MIME type)

**Status**: Confirmed  
**Date**: Stage 1

**Decision**: Detect file type from the first 4 bytes of the uploaded file content, ignoring the `Content-Type` MIME header and filename extension.

**Rationale**: Clients can trivially spoof MIME headers and file extensions. Magic bytes provide a reliable, server-enforced type check.

---

## Open Questions

| # | Question | Notes |
|---|----------|-------|
| OQ-1 | When should file cleanup (24h after final status) be implemented? | Needs a cron job or startup sweep; not currently prioritized |
| ~~OQ-2~~ | ~~Should the agent support downloading files over HTTP rather than reading from a shared filesystem?~~ | **Resolved — see D-11** |
| OQ-3 | Should `NEEDS_REVIEW` orders be automatically re-queued after manager review? | No endpoint or flow exists for this today |
| OQ-4 | Should the manager dashboard show NEEDS_REVIEW orders more prominently? | Currently they appear in the queue table with status color only |
| OQ-5 | What happens if the agent lease expires mid-print? | The order could be claimed by another worker; the first worker's `POST /api/agent/complete` would return 409 — the order would remain PRINTING under the new worker |
| OQ-6 | Should image orientation conversion happen at print time (using the DB setting) rather than at upload time? | Current code converts at upload with default portrait; DB orientation field is not used at print time |

---

## D-11 — Agent downloads PDFs over HTTP(S) instead of reading from shared filesystem

**Status**: Confirmed  
**Date**: Production phase

**Decision**: The Electron agent fetches each order's PDF files via
`GET /api/agent/files/:fileId` (guarded by `X-Agent-Key`) rather than
reading absolute `pdf_path` values from the claim response off the local
filesystem.

**Rationale**:
- In production, the backend runs on a VPS and the agent runs on the shop PC
  — different machines with no shared filesystem. Direct filesystem reads
  (`fs.readFileSync(pdf_path)`) fail with `ENOENT` in this topology.
- HTTP download works identically in local dev (localhost) and production (remote VPS).

**Security improvements bundled in**:
- The `pdf_path` and `storage_path` columns are **no longer returned** in the
  `/api/agent/claim` response (prevents server internals leakage).
- The backend resolves the disk path via DB lookup using `fileId` — the URL
  parameter is never used to construct a filesystem path (prevents path traversal).
- The file download endpoint enforces that the order must be in `QUEUED` or
  `PRINTING` status (prevents downloading files for unpaid orders).
- Downloaded temp files are always cleaned up in a `finally` block.

**Tradeoff**: Each file now requires an additional HTTP round-trip (download)
before printing can begin. For a local network or same-datacenter VPS, this
adds negligible latency (tens of milliseconds per file).

**Alternatives considered**:
- Shared NFS/SMB mount between VPS and shop PC: adds infrastructure complexity,
  requires network storage configuration, not practical for a single-shop setup.
- Returning a pre-signed temporary download URL from the claim response: adds
  complexity (URL signing, expiry), and doesn't eliminate the security concerns
  around leaking server paths.


---

## D-12 — Atomic claim UPDATE must include `AND status = 'QUEUED'`

**Status**: Confirmed  
**Date**: Production phase

**Decision**: The atomic `UPDATE` in `POST /api/agent/claim` now includes
`AND status = 'QUEUED'` in its `WHERE` clause. Similarly, `POST /api/agent/fail`
includes `AND status = 'PRINTING'`.

**Problem being solved:**  
The claim operation was split into two SQL statements — a `SELECT` (which correctly
filtered `WHERE status = 'QUEUED'`) and a separate atomic `UPDATE` (which did **not**
check status). There is a race window between these two statements where another process
(e.g. a manager cancel) could transition the order away from `QUEUED`. Without the
status guard, the `UPDATE` would still succeed and incorrectly set the order to
`PRINTING`, bypassing the state machine entirely.

**Concrete failure scenarios prevented:**

| Scenario | Before fix | After fix |
|----------|-----------|-----------|
| Manager cancels order → agent claims it simultaneously | CANCELLED → PRINTING → READY (printed a cancelled job) | UPDATE fails (`changes=0`) → `{claimed: false}` |
| Agent A crashes mid-print; Agent B reclaims and finishes → READY; Agent A retries `/fail` | READY → NEEDS_REVIEW (clobbers a successful print) | UPDATE fails (`changes=0`) → order stays READY |

**Why `changes = 0` alone is insufficient without the status guard:**  
`changes = 0` is only triggered when the `WHERE` clause matches no rows. Without
`AND status = 'QUEUED'`, rows in CANCELLED/READY/NEEDS_REVIEW state still match
`WHERE id = ? AND (lease IS NULL OR lease < now)` — so `changes` is 1 and the
state machine is silently corrupted.

**Also fixed in the same change:**  
- `GET /api/agent/files/:fileId` — `allowedStatuses` narrowed from `['QUEUED', 'PRINTING']`
  to `['PRINTING']` only. By the time the agent calls `/files`, it has already claimed the
  order (status is `PRINTING`). Allowing `QUEUED` violated the least-privilege principle.


---

## D-13 — Storage abstraction (`storage_key` / `pdf_key`, not absolute paths)

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: `order_files` stores `storage_key` and `pdf_key` as **relative keys** (e.g. `shops/<shopId>/<orderId>/<fileId>.pdf`), not absolute filesystem paths. All file I/O goes through the `Storage` interface in `storage.ts`.

**Rationale**:
- Absolute paths embed the server's filesystem layout — unportable, and leaks server internals if exposed.
- The `Storage` interface (`put`, `get`, `stream`, `delete`, `exists`, `resolve`) can be swapped for an S3/R2 implementation without changing any route code.
- Keys are structured as `shops/<shopId>/...` which naturally partitions storage by tenant.

**Tradeoff**: `storage.resolve(key)` (local disk only) adds a call when an absolute path is needed (e.g. for passing to OS printing). For streaming HTTP responses, `storage.stream(key)` is used directly.

---

## D-14 — Webhook HMAC is mandatory; no skip-if-not-configured fallback

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: If a shop has no `webhook_secret_enc` in `shop_secrets`, `POST /api/webhooks/razorpay/:shopId` returns HTTP 401 immediately. There is no unauthenticated webhook path.

**Rationale**: The old demo allowed skipping HMAC verification when the secret was not set. In production, an unverified webhook endpoint allows anyone to forge payment confirmations — a critical security hole.

**Impact**: Shops must configure their Razorpay webhook secret before enabling gateway payments.

---

## D-15 — Session tokens stored as SHA-256 hash only

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: The raw session token is generated as 32 random bytes, returned once as an `HttpOnly Secure SameSite=Lax` cookie, and **never stored**. Only `sha256(token)` is stored in `sessions.token_hash`.

**Rationale**:
- If the `sessions` table is compromised, stolen hashes cannot be used directly — an attacker would need to reverse SHA-256.
- The same pattern is applied to agent keys (`agents.key_hash`) and pairing codes (`agent_pairing_codes.code_hash`).

**Removed**: The old pattern where `sessions.id` (UUID) was used as both the PK and the bearer token — effectively storing the token in plaintext.

---

## D-16 — Razorpay secrets AES-256-GCM encrypted at rest

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: `shop_secrets.razorpay_secret_enc` and `shop_secrets.webhook_secret_enc` are AES-256-GCM ciphertext. The master key lives in `SECRETS_MASTER_KEY` env var — never in the DB.

**Format**: `<hex_iv>:<hex_ciphertext>:<hex_auth_tag>` — all three components needed to decrypt.

**Rationale**:
- Razorpay secrets are per-shop; storing them plaintext means a DB read leak exposes all shop payment credentials.
- AES-256-GCM provides both confidentiality and integrity (auth tag detects tampering).

**Tradeoff**: If `SECRETS_MASTER_KEY` is lost, all Razorpay secrets are unrecoverable. Backup this key separately from the DB.

---

## D-17 — Route paths changed to `/api/shops/:slug/*` for staff routes

**Status**: Confirmed  
**Date**: Production phase (Stage 1)

**Decision**: All staff/manager routes moved from `/api/manager/*` to `/api/shops/:slug/*`. The `:slug` identifies the shop; `shopGuard` verifies membership.

**Key changes**:
- `GET /api/shop` → `GET /api/s/:slug/info` (public shop info)
- `GET /api/manager/queue` → `GET /api/shops/:slug/queue`
- `GET /api/manager/printers` → `GET /api/shops/:slug/printers`
- `POST /api/webhooks/razorpay` → `POST /api/webhooks/razorpay/:shopId`

**Impact**: Frontend and agent must be updated to use new paths (Stages 6–7).

---

---

## D-18 — `shopGuard(minRole)` factory replaces inline `resolveShopMember()` calls

**Status**: Confirmed  
**Date**: Production phase (Stage 2)

**Decision**: A single `shopGuard(minRole: 'staff' | 'owner')` middleware factory in `middleware.ts` handles all staff/manager route authorization. It:
1. Requires a valid session (calls `sessionGuard` internally).
2. Reads the `:slug` from URL params and looks up the shop in `shop_members` for the session user.
3. Returns **404** (not 403) when the user is not a member — prevents shop slug enumeration.
4. Attaches `request.shopId` and `request.shopRole` to the Fastify request for use in handlers.

**Rationale**: Eliminates duplicated inline `resolveShopMember()` logic across every route handler. A single implementation means the authorization check is consistent and cannot be accidentally omitted.

**Rule**: No route handler may read `shop_id` from the request body. For staff routes, it must come from `request.shopId` (set by `shopGuard`).

---

## D-19 — Agent pairing via one-time codes; key stored in Electron `safeStorage`

**Status**: Confirmed (server-side implemented in Stage 2; Electron main.ts pairing flow implemented in Stage 6)  
**Date**: Production phase (Stage 2)

**Decision**: Agent pairing is a two-step process:
1. Owner generates a one-time 8-char alphanumeric code via `POST /api/shops/:slug/pairing-codes`. The code is stored as `sha256(code)` with a 10-minute TTL in `agent_pairing_codes`.
2. The agent submits the code to `POST /api/agent/pair`. `auth_consume_pairing_code()` is called atomically — the code is deleted and an `agents` row is created. The raw key is returned **once**; never again.

**Key storage**: The agent stores the raw key using Electron `safeStorage` (OS credential store — Windows DPAPI, macOS Keychain). It is never written to disk in plaintext.

**Authentication**: Every subsequent agent API call sends `Authorization: Bearer <rawKey>`. `agentGuard` computes `sha256(rawKey)` and calls `auth_agent(hash)`.

**Removed**: `AGENT_KEY` env var, `X-Agent-Key` header. These do not exist in the production codebase.

**Also removed in Stage 6**: `X-Manager-Key` header, `X-Demo-Pin` / `VITE_DEMO_PIN`, `MANAGER_PASSWORD`, `dry_run` printer field, `/api/manager/*` routes. Manager auth uses the same Google session token as the student app (`Authorization: Bearer <session_token>`).

---

## Open Questions

| # | Question | Notes |
|---|----------|-------|
| ~~OQ-1~~ | ~~When should file cleanup (24h after final status) be implemented?~~ | **Resolved — see D-20** |
| OQ-2 | ~~Should the agent support downloading files over HTTP rather than reading from a shared filesystem?~~ | **Resolved — see D-11** |
| ~~OQ-3~~ | ~~Should `NEEDS_REVIEW` orders be automatically re-queued after manager review?~~ | **Resolved — Stage 8C. `POST /reenqueue` implemented; manager decides.** |
| ~~OQ-4~~ | ~~Should the manager dashboard show NEEDS_REVIEW orders more prominently?~~ | **Resolved — Stage 8C. Red banner + highlighted rows + Re-enqueue button added to `ManagerDashboard.tsx`.** |
| OQ-5 | What happens if the agent lease expires mid-print? | The order could be claimed by another worker; the first worker's `POST /api/agent/complete` would return 409 — the order would remain PRINTING under the new worker |
| OQ-6 | Should image orientation conversion happen at print time (using the DB setting) rather than at upload time? | Current code converts at upload with default portrait; DB orientation field is not used at print time |

---

## D-20 — File Retention Policy: 24 h after terminal status

**Status**: Confirmed (Stage 8A)
**Date**: Production phase (Stage 8)

**Decision**: PDF files (both original uploads and print-ready PDFs) are automatically deleted from storage 24 h after an order reaches a terminal status (`READY`, `COLLECTED`, `CANCELLED`, `FAILED`, `EXPIRED`).

**Implementation**: `backend/src/retention.ts` — `runRetention()` runs every 10 min (configurable via `RETENTION_INTERVAL_MS`). Sweeps `order_files` via `withWorker` (BYPASSRLS, all shops). Sets `purged_at = now()` and nulls `storage_key` / `pdf_key` after deletion.

**Schema change**: `backend/migration/002_add_purged_at.sql` — `ALTER TABLE order_files ADD COLUMN purged_at timestamptz`.

**Invariants**:
- Idempotent: files with `purged_at IS NOT NULL` are skipped.
- Does not delete `order_events` — audit trail is permanent.
- Uses `storage.delete()` which is a no-op if the file is already gone (ENOENT swallowed).
- TTL configurable via `RETENTION_TTL_MS` env var (default: 86 400 000 ms = 24 h).

**Rationale**: Reduces storage costs; GDPR-friendly (uploaded documents are not kept indefinitely after an order is complete). The 24 h window gives students time to contact the shop if a dispute arises.

---

## D-21 — Order Expiry: DRAFT >24 h and AWAITING_PAYMENT >30 min

**Status**: Confirmed (Stage 8B)
**Date**: Production phase (Stage 8)

**Decision**: Abandoned orders are automatically expired:
- `DRAFT` orders older than 24 h → `EXPIRED`
- `AWAITING_PAYMENT` orders with `updated_at` > 30 min ago → `EXPIRED` (Razorpay Payment Links expire after 15 min by default; 30 min adds a buffer)

**Implementation**: `runExpirySwoop()` in `backend/src/reaper.ts` — runs every 5 min (every 30 reaper ticks × 10 s each). Uses `workerPool` directly (BYPASSRLS, cross-shop). Writes `order_events` with `event='status:EXPIRED'`, `actor_type='system'`.

**Rationale**: DRAFT and AWAITING_PAYMENT orders that students never completed accumulate in the DB and pollute queue counts. Auto-expiry keeps the system clean without manual intervention.

---

## D-22 — NEEDS_REVIEW: allow cancel; re-enqueue is manager-initiated

**Status**: Confirmed (Stage 8C)
**Date**: Production phase (Stage 8)

**Decision**:
1. `POST /api/shops/:slug/orders/:id/cancel` now accepts `NEEDS_REVIEW` as a valid from-status (added to `CANCELLABLE` array).
2. `refund_status = 'required'` is set if the payment was made via `gateway` or `direct_upi` (same rule as QUEUED/ON_HOLD).
3. Re-enqueue (`POST /reenqueue`) is manager-initiated — it is not automatic. The manager decides whether to retry on another printer or cancel.

**Resolved**: OQ-3 and OQ-4.

---

## D-23 — Strictly 1 Active Agent per Shop Managing Multiple Printers

**Status**: Confirmed
**Date**: Phase 5 Implementation

**Decision**: Each shop is constrained to **strictly one active desktop agent**. That single agent on the shop computer discovers and manages **all physical printers** connected to that machine (USB, network, local spooler) in parallel.

**Behavior**:
1. When a new pairing code is consumed for a shop (`POST /api/agent/pair`), any existing active agent for that shop is automatically revoked (`UPDATE agents SET revoked_at = now() WHERE shop_id = :shopId AND revoked_at IS NULL`).
2. The old agent key immediately receives `HTTP 401 Unauthorized`.
3. Pairing code generation is exclusively located in the shop owner's Manager Settings (`POST /api/shops/:slug/pairing-codes`), NOT in the Super Admin panel.
4. The single agent runs parallel worker polling loops for each enabled printer attached to that machine.

---

## D-24 — Single Shop Owner Model (No Staff Role as of Now)

**Status**: Confirmed  
**Date**: Production phase  

**Decision**: As of now, there is **no separate shop staff user**; there is **only the shop owner**. All shop counter operations (payment confirmation, queue inspection, printer management, test prints, settings) are managed directly by the shop owner.

**Rationale**:
- Simplifies operational and authorization models for current shop deployments.
- Avoids complexity of multi-user invite flows, email verification cascades, and granular permission boundaries at the counter.

**Impact on System**:
- `shop_members` only contains rows with `role = 'owner'`.
- Counter staff invitation workflows (`shop_invites`, `/api/shops/:slug/invites`) are deferred/inactive as of now.
- Routes guarded by `shopGuard` operate exclusively for shop owners.
- Sub-roles (`staff`) remain reserved for future enterprise phases.

---

## D-25 — Superadmin-Controlled Shop Device Limit (FIFO Policy)

**Status**: Confirmed  
**Date**: Production phase  

**Decision**: The Superadmin controls how many concurrent devices can be logged into the manager dashboard for a single shop (`shops.max_devices`, default `3`).
1. **Device Identification**: Employs Option A (Server-Enforced Session Tokens). Cryptographic session token hashes in PostgreSQL determine unique devices. Opening multiple tabs in the same browser on one PC shares the session cookie and counts as a single device slot.
2. **Enforcement Behavior**: **FIFO (Auto-eviction)**. When a new device logs into the shop manager dashboard and active devices exceed `max_devices`, the oldest active session(s) for that shop are automatically deleted from `sessions`, causing their next request to return `HTTP 401 Unauthorized`.
3. **Superadmin Controls**: Configurable during shop creation via `POST /api/admin/shops` and modifiable on the fly via `PATCH /api/admin/shops/:id { maxDevices: N }`. If lowered below active devices, excess oldest sessions are evicted immediately.
4. **Scope**: Applies strictly to manager web sessions. The desktop print agent remains strictly 1 per shop (D-23).

---

## D-26 — Access-Gated Code Splitting & Website Performance Architecture

**Status**: Confirmed  
**Date**: Production phase  

**Decision**:
1. **Access-Gated Code Splitting**: All top-level routes are lazily loaded. Privileged routes (`/manager/*` and `/admin/*`) are protected by pre-render authorization guards (`ManagerRouteGuard` and `AdminRouteGuard`).
   - If a student or unauthorized user accesses `/manager` or `/admin`, the guard redirects to `/home` before the lazy component is rendered.
   - Because Vite/React dynamic `import()` is only invoked when the lazy component is mounted, unprivileged students **never** download manager or superadmin chunks over the network.
2. **Scanner Library Isolation**: The heavy `html5-qrcode` library (~330 KB uncompressed) is moved to an isolated vendor chunk (`vendor-qrscanner`) and dynamically loaded strictly on camera activation. If a student uses manual codes or already has a shop, zero scanner bytes are downloaded.
3. **Optimized Chunking Strategy**: `vendor-react` (`react`, `react-dom`, `react-router-dom`) and `vendor-icons` (`lucide-react`) are isolated into long-term cacheable chunks, reducing app bundle size for returning users to near zero.
4. **Non-Render-Blocking Webfonts**: Google Fonts link in `index.html` uses non-render-blocking asynchronous loading (`media="print"` onload) with specific optical size/weight ranges, eliminating First Contentful Paint render blocks.
5. **Fastify Response Compression**: Fastify registers `@fastify/compress` (gzip, brotli, deflate) for all responses > 1 KB, shrinking API JSON payloads by 70–85%.
6. **Visibility-Aware Polling**: Background intervals on `StatusScreen` and manager queues are halted when browser tabs are hidden via the Page Visibility API, preventing battery and mobile data drain.




