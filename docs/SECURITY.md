# Security

## Authentication

### Student Authentication (Google Sign-In)

- The frontend loads Google Sign-In via the GSI CDN script tag.
- On sign-in, the browser receives a Google **ID token** (JWT).
- The frontend sends the raw ID token to `POST /api/auth/google`.
- The backend verifies it server-side using `google-auth-library`'s `OAuth2Client.verifyIdToken()` with the configured `GOOGLE_CLIENT_ID` as the expected audience.
- `email_verified` must be `true` in the token payload — accounts without a verified email are rejected with HTTP 401.
- On success, a **random 32-byte raw token** is generated. Its SHA-256 hash is stored in `sessions.token_hash`. The raw token is set as an `HttpOnly Secure SameSite=Lax` cookie (never returned in the JSON body).
- All subsequent student API calls send this cookie; `sessionGuard` calls `auth_find_session(sha256(cookie))` to look up the user.

> [!IMPORTANT]
> If `GOOGLE_CLIENT_ID` is not set, `verifyGoogleToken()` throws at startup. Do not leave this unset in production.

### Shop Owner Authentication (Single Owner Model)

> [!NOTE]
> **Single Owner Model**: As of now, there is **no separate shop staff user**; there is **only the shop owner**. All manager routes (`/manager/:slug` and `/api/shops/:slug/*`) are operated directly by the shop owner. Staff invitations and granular staff sub-roles are deferred to a future phase.

Shop owners authenticate via Google Sign-In (same OAuth flow as students). The session cookie is the credential used for all manager routes.

`shopGuard(minRole)` checks the URL `:slug` against `shop_members` for the session user. It returns **404** (not 403) for non-members to avoid shop enumeration. Because only the owner role is active, any manager access requires the user to be the registered shop owner.

#### Device Limit & FIFO Eviction
Superadmins control the maximum concurrent manager logins allowed per shop (`shops.max_devices`, default `3`).
- When a shop owner accesses manager routes, `shopGuard` checks active sessions in `shop_manager_sessions`.
- If a new device logs in and active devices reach `max_devices`, **FIFO (First-In-First-Out) auto-eviction** deletes the oldest active session from `sessions`.
- The evicted device immediately receives `401 Unauthorized` on its next request, while the new device connects without manual intervention.

**Removed**: `POST /api/manager/login`, `MANAGER_PASSWORD` env var, `X-Manager-Key` header, `managerGuard`. These do not exist in the production codebase.

### Agent Authentication

- An Electron agent is **paired** by an owner: the owner generates a one-time 8-char code (stored as a hash with a 10-min TTL). The agent submits the code to `POST /api/agent/pair`, which calls `auth_consume_pairing_code()`. If valid, an `agents` row is created and the raw key is returned **once**.
- The agent stores the raw key using Electron `safeStorage`. On every API call, it sends `Authorization: Bearer <rawKey>`.
- `agentGuard` computes `sha256(rawKey)` and calls `auth_agent(hash)`, which looks up the `agents` table and updates `last_seen_at`. The returned `shop_id` is set as the shop context for the request.

**Removed**: `AGENT_KEY` env var, `X-Agent-Key` header, `agentKeyGuard` (plaintext key check). These do not exist in the production codebase.

---

## Authorization

### Row-Level Security (Primary Isolation)

RLS is the primary tenant isolation mechanism. `cp_app` (the API process) has RLS enforced by Postgres. Every request sets `app.shop_id` or `app.user_id` as a transaction-local GUC inside a `withShop()` or `withUser()` helper. Without either being set, all tenant tables return zero rows.

Student context (`withUser`) can **never** set an order to QUEUED. The `student_orders_update` policy's `WITH CHECK` only allows status transitions among `DRAFT → AWAITING_PAYMENT → PAYMENT_PENDING`. This is a **database guarantee**, not just an application convention.

`cp_worker` (BYPASSRLS) is used exclusively for: the reaper, the retention job, the migration runner, and `/api/admin` routes. It must never handle shop or student data in a request handler.

### Endpoint Authorization Matrix

| Endpoint group | Guard(s) | Notes |
|----------------|----------|-------|
| `POST /api/auth/google` | None (public) | Verifies Google token; requires `email_verified` |
| `GET /api/auth/me`, `POST /api/auth/profile` | `sessionGuard` | |
| `GET /api/s/:slug/info` | None (public) | Active shop public info only |
| `POST /api/orders`, file upload, options, quote, pay, poll | `sessionGuard` | Order ownership enforced by `student_id = app_user_id()` in RLS |
| `GET /api/push/vapid-public-key` | None (public) | |
| `POST /api/push/subscribe`, `DELETE /api/push/unsubscribe` | `sessionGuard` | |
| `GET /health` | None | Public health check |
| `POST /api/webhooks/razorpay/:shopId` | HMAC signature (mandatory) | No session; raw body needed for verification |
| `/api/shops/:slug/*` | `sessionGuard` + `shopGuard('owner')` | Owner-only routes (single owner model) |
| `/api/agent/*` | `agentGuard` | Bearer = raw agent key; context set from DB |
| `/api/admin/*` | `SUPER_ADMIN_EMAILS` check | Uses worker pool |

**Removed**: `DEMO_PIN`, `X-Demo-Pin`, `demoPinGuard`, `POST /api/dev/student`. These do not exist in the production codebase.

### Order Ownership

Student-facing order queries are scoped by the `student_orders_read` RLS policy (`WHERE student_id = app_user_id()`). No application-level `AND student_id = ?` is needed — the DB enforces it.

### Shop ID Source

The shop ID is **never** taken from a request body:
- **Shop manager routes**: from the URL `:slug`, then `shop_members` lookup (owner verified).
- **Agent routes**: from `auth_agent(key_hash)` → `shop_id`.
- **Webhook route**: from the URL `:shopId` param, then that shop's own webhook secret is loaded for HMAC verification.

---

## Payment Security

> [!IMPORTANT]
> **A print job must never be authorized based on a client-side payment success signal.** The three legitimate paths to QUEUED are:
> 1. Razorpay: `fetchLinkStatus()` confirms `'paid'` from Razorpay API (server polling), OR verified webhook with HMAC.
> 2. UPI/Desk: Shop owner explicitly calls confirm-payment (requires `shopGuard`).
> 3. DB guarantee: student context cannot set QUEUED (RLS WITH CHECK).

**Removed**: `mock` payment provider. If a shop has no Razorpay keys configured, `POST /api/orders/:id/pay` with `provider: 'gateway'` returns HTTP 400.

### Razorpay Webhook HMAC

HMAC verification is **always mandatory**:
- The raw request body is preserved as a string (custom content-type parser).
- HMAC-SHA256 is computed over the raw body using the **shop's own** decrypted webhook secret (loaded from `shop_secrets` via `loadShopSecrets()`).
- Compared to `X-Razorpay-Signature` using `crypto.timingSafeEqual`.
- If the shop has no webhook secret configured, the endpoint returns HTTP 401 immediately.
- If the signature is invalid or missing, HTTP 401 is returned.

**Removed**: The `if (!secret) skip verification` fallback. There is no unauthenticated webhook path in production.

### Webhook Scoping

The webhook route is `POST /api/webhooks/razorpay/:shopId`. The `shopId` URL param is used to load that shop's secrets — it is not trusted to grant access; the HMAC verification with that shop's own secret is the authentication.

### Duplicate Webhook Events

The webhook handler uses `WHERE gateway_payment_link_id = ? AND shop_id = ? AND status != 'paid'`. If the event is replayed, the payment row is already `'paid'` — no rows match, silent no-op.

---

## Secrets Management

| Secret | Env var | Storage | Risk if missing in production |
|--------|---------|---------|-------------------------------|
| Google OAuth | `GOOGLE_CLIENT_ID` | Env only | Auth broken — no tokens verified |
| DB connection (app pool) | `DATABASE_URL_APP` | Env only | Backend fails to start |
| DB connection (worker pool) | `DATABASE_URL_WORKER` | Env only | Backend fails to start |
| Secrets master key | `SECRETS_MASTER_KEY` | Env only | Cannot decrypt Razorpay secrets — fails at startup |
| Super-admin emails | `SUPER_ADMIN_EMAILS` | Env only | `/api/admin` inaccessible |
| Razorpay keys (per shop) | stored in `shop_secrets` encrypted | AES-256-GCM in DB | Gateway payments unavailable |
| VAPID keys | stored in `platform_settings` | Plain text in DB (auto-generated) | Push notifications fail |
| Frontend URL | `FRONTEND_URL` | Env only | CORS restricted in production |

AES-256-GCM encryption for Razorpay secrets:
- `SECRETS_MASTER_KEY` (32-byte hex in env) is used as the AES key.
- Each encryption produces a unique IV stored with the ciphertext.
- Secrets are never returned to the browser — only the last 4 chars of the key ID are exposed in settings.

> [!CAUTION]
> Never commit `.env` files. Copy `.env.example` → `.env` and fill in real values.

---

## File Security

- No HTTP route serves raw upload files to students. The only file download endpoint is `GET /api/agent/files/:fileId`, guarded by `agentGuard`.
- `storage_key` and `pdf_key` are **relative storage keys** (e.g. `shops/<shopId>/<orderId>/<fileId>.pdf`). They are not returned in any student-facing API response.
- The backend resolves storage keys via the `Storage` interface — the URL parameter is never used to construct a filesystem path, preventing path-traversal attacks.
- `GET /api/agent/files/:fileId` only serves files whose order is in `PRINTING` status. Unpaid, draft, or already-completed orders cannot be downloaded.
- Magic-byte validation prevents non-PDF/JPG/PNG files from being stored.
- `Cache-Control: no-store` prevents proxy caching of print documents.

> [!NOTE]
> Fastify does not serve the uploads directory as static files. The upload directory is only accessed by the backend process through the `Storage` abstraction.

---

## Frontend Route Isolation & Code Chunk Protection

> [!IMPORTANT]
> **Students must never download shop owner (manager) or admin screen bundles.**
> Even if a student manually types `/manager` or `/admin` into their browser address bar, the frontend architecture guarantees that privileged code chunks are never fetched over the network.

- **Role-gated Lazy Boundaries**: In `App.tsx`, `ManagerApp` and `AdminApp` are wrapped in `ManagerRouteGuard` and `AdminRouteGuard`. These guards evaluate the user's authenticated roles (`memberships.length > 0` for shop managers, `isSuperAdmin === true` for super admins) **before** rendering `<ManagerApp />` or `<AdminApp />`.
- **Pre-execution Redirection**: If a student or unauthorized user attempts to access `/manager/*` or `/admin/*`, the guard redirects to `/home` before the component is mounted. Because React's dynamic `import()` is only invoked when the lazy component is rendered, the browser issues zero network requests for `ManagerApp` or `AdminApp` chunks.
- **Scanner Library Isolation**: Heavy third-party libraries such as `html5-qrcode` (~330 KB uncompressed) are separated into isolated vendor chunks (`vendor-qrscanner`) and dynamically loaded on-demand only when a student actively taps "Scan Shop QR with Camera". If a student uses counter codes or already has a shop selected, this chunk is never downloaded.

---

## Session Security

- Session tokens are **never stored in the DB** — only their SHA-256 hash is.
- Tokens are sent as `HttpOnly Secure SameSite=Lax` cookies, preventing XSS access.
- Sessions expire after 7 days (`expires_at` checked in `auth_find_session()`).
- The `sessionGuard` middleware calls `auth_find_session(sha256(cookie))` — a SECURITY DEFINER function that bypasses RLS to look up the session, then attaches the `user_id` to the request for use in `withUser()`.

---

## CORS

In production, CORS origin is restricted to `FRONTEND_URL`. In development, `origin: true` (all origins) is used. The Zod config validates `FRONTEND_URL` is set before the server starts.

---

## Known Gaps (Post Stage 1)

| Gap | Stage | Notes |
|-----|-------|-------|
| No rate limiting on API endpoints | Stage 8 | `@fastify/rate-limit` planned |
| No per-user order limits | Stage 8 | Planned |
| No CSRF protection | N/A | API is cookie + JSON only; no form submissions |
| No HTTPS enforcement in backend | Deploy | Relies on reverse proxy (Caddy) for TLS |
| Agent pairing UI not yet built | Stage 6 | Pairing endpoint implemented; Electron UI pending |
