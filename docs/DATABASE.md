# Database

## Engine & Configuration

| Property | Value |
|----------|-------|
| Engine | **PostgreSQL 15+** |
| Driver | `postgres` (postgres.js) — raw parameterized SQL, no ORM |
| Runtime | Node 22+ |
| Migration strategy | Sequential `.sql` files in `backend/migration/`; tracked in `schema_migrations` table; run at startup via `migrate.ts` |
| Two pools | `DATABASE_URL_APP` (role `cp_app`, RLS enforced) · `DATABASE_URL_WORKER` (role `cp_worker`, BYPASSRLS) |
| Transaction context | Every request sets `app.shop_id` or `app.user_id` via `set_config()` inside its transaction |

> [!IMPORTANT]
> **Do NOT edit `backend/migration/001_init.sql`**. Any schema change must go in a new numbered file (e.g. `002_*.sql`) and must be approved before creation.

---

## Roles

| Role | BYPASSRLS | Used by |
|------|-----------|---------|
| `cp_app` | ❌ | All HTTP request handlers — `withUser` / `withShop` pools |
| `cp_worker` | ✅ | Reaper, retention job, migration runner, `/api/admin` routes only |

The database owner role (whoever runs the migration) is not used at runtime.

---

## Transaction Context Helpers

Every request handler must use one of these helpers — **never** touch the pool directly:

```ts
withUser(userId, async (sql) => { /* student context */ })
withShop(shopId, async (sql) => { /* staff / agent / webhook context */ })
withWorker(async (sql) => { /* cross-shop: reaper, retention, admin */ })
```

Inside a `withUser` transaction `set_config('app.user_id', userId, true)` is called.  
Inside a `withShop` transaction `set_config('app.shop_id', shopId, true)` is called.  
Without either, RLS returns zero rows for every tenant table.

---

## Global Tables (not tenant-scoped)

### `users`

Previously `students`. A person can be a student at one shop and staff at another.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | `gen_random_uuid()` |
| `google_sub` | text UNIQUE NOT NULL | Google subject identifier |
| `email` | text NOT NULL | Lowercase enforced by CHECK |
| `name` | text NOT NULL | From Google token |
| `phone` | text | Set during profile setup |
| `profile_complete` | boolean | false until profile POST |
| `created_at` | timestamptz | |

### `sessions`

Only a SHA-256 hash of the session token is stored. The browser holds the raw token.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `user_id` | uuid FK→users CASCADE | |
| `token_hash` | text UNIQUE NOT NULL | SHA-256(raw token) |
| `created_at` | timestamptz | |
| `expires_at` | timestamptz | 7-day TTL |

### `platform_settings`

VAPID keys and other global backend configuration. Never exposed to `cp_app` via RLS — accessed only through SECURITY DEFINER functions.

| Column | Type |
|--------|------|
| `key` | text PK |
| `value` | text NOT NULL |

### `schema_migrations`

Tracks which migration files have been applied.

| Column | Type |
|--------|------|
| `filename` | text PK |
| `applied_at` | timestamptz |

---

## Shops, Membership & Config

### `shops`

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `slug` | text UNIQUE NOT NULL | URL-safe, 3–40 chars, lowercase alphanumeric + hyphens |
| `name` | text NOT NULL | |
| `address` | text | |
| `phone` | text | |
| `status` | text | `pending` / `active` / `suspended` |
| `max_devices` | integer | Default `3`, min `1`. Max concurrent manager logins (controlled by superadmin). |
| `timezone` | text | Default `Asia/Kolkata` |
| `created_at` | timestamptz | |

Slug CHECK constraints block reserved words: `admin`, `api`, `login`, `s`, `manager`, `static`, `assets`, `health`, `upload`, `profile`, `orders`, `quote`, `payment`, `status`.

### `shop_members`

> [!NOTE]
> **Single Owner Model**: There is currently no shop staff role; there is only the shop owner (`role = 'owner'`). Multi-staff roles and invitations are deferred.

| Column | Type | Notes |
|--------|------|-------|
| `shop_id` | uuid FK→shops CASCADE | |
| `user_id` | uuid FK→users CASCADE | |
| `role` | text | `owner` (currently only `owner` is active; `staff` deferred) |
| `created_at` | timestamptz | |
| PK | `(shop_id, user_id)` | |

### `shop_manager_sessions`

Tracks active web dashboard logins per shop to enforce `max_devices` with FIFO auto-eviction.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | `gen_random_uuid()` |
| `shop_id` | uuid FK→shops CASCADE | |
| `user_id` | uuid FK→users CASCADE | |
| `token_hash` | text UNIQUE FK→sessions(token_hash) CASCADE | |
| `created_at` | timestamptz | |
| `last_seen_at` | timestamptz | |
| UK | `(shop_id, token_hash)` | |

### `shop_invites`

> [!NOTE]
> Currently deferred / inactive while the single owner model is in effect.

| Column | Type | Notes |
|--------|------|-------|
| `shop_id` | uuid FK→shops CASCADE | |
| `email` | text NOT NULL | Lowercase enforced |
| `role` | text | `owner` or `staff` |
| `invited_by` | uuid FK→users SET NULL | |
| `expires_at` | timestamptz | |
| PK | `(shop_id, email)` | |

### `agents`

One row per installed shop-PC Electron agent. Only a SHA-256 hash of the agent key is stored.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `shop_id` | uuid FK→shops CASCADE | |
| `name` | text | Optional label |
| `key_hash` | text UNIQUE NOT NULL | SHA-256(raw key) |
| `last_seen_at` | timestamptz | Updated on every `auth_agent()` call |
| `revoked_at` | timestamptz | Non-NULL = revoked |
| `created_at` | timestamptz | |

### `agent_pairing_codes`

One-time codes (store hash; show 8-char code once in UI).

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `shop_id` | uuid FK→shops CASCADE | |
| `code_hash` | text UNIQUE NOT NULL | SHA-256(raw code) |
| `created_by` | uuid FK→users SET NULL | |
| `expires_at` | timestamptz | 10-min TTL |
| `used_at` | timestamptz | Non-NULL = consumed |

### `shop_settings`

Replaces the old global `settings` table. Per-shop key-value pairs.

| Column | Type |
|--------|------|
| `shop_id` | uuid FK→shops CASCADE |
| `key` | text NOT NULL |
| `value` | text NOT NULL |
| PK | `(shop_id, key)` |

**Default keys** (inserted by `create_shop_defaults()` trigger on shop creation):

| Key | Default | Notes |
|-----|---------|-------|
| `price_bw_per_page` | `'1.00'` | Rupees |
| `price_color_per_page` | `'5.00'` | Rupees |
| `paused` | `'false'` | Global queue pause |
| `shop_upi_id` | `''` | VPA for QR code |
| `enable_gateway` | `'false'` | Show Razorpay option |
| `enable_upi` | `'true'` | Show UPI QR option |
| `enable_pay_on_desk` | `'true'` | Show Pay on Desk option |
| `retention_hours` | `'24'` | Hours before files are deleted |

### `shop_secrets`

AES-256-GCM ciphertext. The master key lives in `SECRETS_MASTER_KEY` env — never in the DB.

| Column | Type | Notes |
|--------|------|-------|
| `shop_id` | uuid PK FK→shops CASCADE | |
| `razorpay_key_id` | text | Plain (not secret) |
| `razorpay_secret_enc` | text | AES-256-GCM encrypted |
| `webhook_secret_enc` | text | AES-256-GCM encrypted |
| `updated_at` | timestamptz | |

> [!CAUTION]
> `shop_secrets` is RLS-protected and never visible to student context. Only staff/agent/webhook context (with `app.shop_id` set) can read it. It is never returned to the browser — only the last 4 chars of the key ID are shown in settings.

---

## Printers

### `printers`

No `dry_run` column. A printer can only be `enabled = true` if `os_printer_name IS NOT NULL` (DB CHECK enforces this). Printers are **archived** (soft-delete), never hard-deleted, because orders reference them.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `shop_id` | uuid FK→shops CASCADE | |
| `agent_id` | uuid FK→agents | Which agent reported it |
| `name` | text NOT NULL | Internal slug; unique per shop |
| `display_name` | text NOT NULL | Shown in UI |
| `supports_color` | boolean | |
| `supports_duplex` | boolean | |
| `os_printer_name` | text | Exact OS printer name |
| `enabled` | boolean DEFAULT false | `CHECK (NOT enabled OR os_printer_name IS NOT NULL)` |
| `agent_reported` | boolean | Agent has synced this printer |
| `owner_configured` | boolean | Owner has saved settings |
| `last_reported_at` | timestamptz | Last agent sync |
| `last_heartbeat` | timestamptz | Last heartbeat from agent |
| `last_assigned_at` | timestamptz | Used for load balancing |
| `last_error` | text | Last print failure message |
| `archived_at` | timestamptz | Non-NULL = archived (soft-deleted) |
| `created_at` | timestamptz | |

**Derived `live_status`** (computed in route code, not stored):
- `not_connected` — `last_heartbeat IS NULL`
- `idle` — heartbeat < 30 s ago, no active PRINTING order
- `printing` — heartbeat < 30 s ago and active PRINTING order
- `offline` — heartbeat ≥ 30 s ago

> [!NOTE]
> The 3 seeded printers (`ColorPro`, `BWFast`, `BWReliable`) exist **only in the smoke test** — they are never auto-seeded on startup.

---

## Orders

### `orders`

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `shop_id` | uuid FK→shops | |
| `student_id` | uuid FK→users | |
| `token` | text | Assigned at pay time |
| `token_date` | date | Shop-local date for token uniqueness |
| `status` | text | See [ORDER_LIFECYCLE.md](ORDER_LIFECYCLE.md) |
| `price` | numeric(10,2) | Computed at quote/pay time |
| `wait_estimate_min` | integer | Minutes |
| `payment_provider` | text | `gateway` / `direct_upi` / `pay_on_desk`; NULL until pay |
| `requires_color` | boolean | OR of all files' color flags |
| `requires_duplex` | boolean | OR of all files' duplex flags |
| `assigned_printer_id` | uuid FK→printers | Set by `enqueueOrder()` (Stage 3) |
| `claimed_by_printer_id` | uuid FK→printers | Set by `claim_next_order()` |
| `lease_expires_at` | timestamptz | NULL after complete/fail |
| `priority` | integer DEFAULT 0 | 1 = resumed; bumps ahead of queue |
| `queued_at` | timestamptz | Set when entering QUEUED; required by CHECK |
| `held_at` | timestamptz | Set when entering ON_HOLD |
| `attempts` | integer DEFAULT 0 | Incremented by reaper |
| `cancelled_by` | text | `owner` / `staff` / `system` / `student` |
| `cancel_reason` | text | |
| `refund_status` | text | `required` / `done` |
| `ready_at` | timestamptz | Set by trigger on → READY |
| `collected_at` | timestamptz | Set by trigger on → COLLECTED |
| `finalized_at` | timestamptz | Set by trigger on terminal status |
| `files_deleted_at` | timestamptz | Set by retention job |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | Maintained by `set_updated_at()` trigger |

**DB-enforced constraints on orders:**
- `status = 'PRINTING'` requires `claimed_by_printer_id IS NOT NULL AND lease_expires_at IS NOT NULL`
- Status in `{QUEUED,ON_HOLD,PRINTING,READY,COLLECTED}` requires `token IS NOT NULL`
- `status = 'QUEUED'` requires `queued_at IS NOT NULL`

**Token uniqueness**: `UNIQUE INDEX uq_orders_token ON orders (shop_id, token_date, token) WHERE token IS NOT NULL AND status <> 'CANCELLED'` — cancelled orders free their token for reuse.

### `order_files`

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `shop_id` | uuid NOT NULL | For RLS and composite FK |
| `order_id` | uuid FK→orders CASCADE | Composite FK `(order_id, shop_id)` |
| `filename` | text NOT NULL | Original uploaded filename |
| `type` | text | `pdf` / `jpg` / `png` |
| `page_count` | integer | ≥ 1 |
| `color` | text | `bw` or `color` |
| `duplex` | text | `single` or `double` |
| `orientation` | text | `portrait` or `landscape` |
| `copies` | integer | 1–99 |
| `size_bytes` | bigint | |
| `storage_key` | text NULL | **Relative key** — e.g. `shops/<shopId>/<orderId>/<fileId>-original.pdf` (NULL after retention purge) |
| `pdf_key` | text NULL | **Relative key** — e.g. `shops/<shopId>/<orderId>/<fileId>.pdf` (NULL after retention purge) |
| `purged_at` | timestamptz NULL | Set by retention sweep when storage files are deleted |
| `created_at` | timestamptz | |

> [!IMPORTANT]
> `storage_key` and `pdf_key` are **relative storage keys**, not absolute filesystem paths. The `Storage` interface in `storage.ts` resolves them to absolute paths (local disk) or object-storage URLs (future). Never store or return absolute paths.

### `payments`

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `shop_id` | uuid NOT NULL | For composite FK |
| `order_id` | uuid FK→orders | Composite FK `(order_id, shop_id)` |
| `provider` | text | `gateway` / `direct_upi` / `pay_on_desk` |
| `status` | text | `pending` / `paid` / `rejected` / `expired` / `refunded` |
| `amount` | numeric(10,2) | Price at payment initiation |
| `utr` | text | UTR reference for UPI |
| `confirmed_by` | uuid FK→users | Staff user who confirmed (NULL = gateway/system) |
| `confirmed_at` | timestamptz | |
| `gateway_payment_link_id` | text | Razorpay link ID |
| `gateway_url` | text | Razorpay short URL |
| `last_gateway_check_at` | timestamptz | Throttle for 5 s polling |
| `created_at` | timestamptz | |

**Unique index**: `uq_payments_live_per_order ON payments (order_id) WHERE status IN ('pending','paid')` — at most one live payment per order.

### `order_events`

Append-only audit trail. Never updated or hard-deleted.

| Column | Type | Notes |
|--------|------|-------|
| `id` | bigint IDENTITY PK | |
| `shop_id` | uuid NOT NULL | |
| `order_id` | uuid FK→orders CASCADE | |
| `actor_type` | text | `student` / `staff` / `agent` / `system` / `gateway` |
| `actor_id` | uuid | User or agent ID; nullable |
| `event` | text | e.g. `status:QUEUED`, `hold`, `resume`, `cancel` |
| `detail` | jsonb | Structured payload |
| `created_at` | timestamptz | |

---

## Push Subscriptions & Test Jobs

### `push_subscriptions`

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `user_id` | uuid FK→users CASCADE | |
| `endpoint` | text UNIQUE NOT NULL | Push service URL |
| `p256dh` | text NOT NULL | ECDH public key |
| `auth` | text NOT NULL | Auth secret |
| `created_at` | timestamptz | |

Stale subscriptions (HTTP 410/404 from push service) are auto-deleted.

### `test_print_jobs`

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `shop_id` | uuid NOT NULL | |
| `printer_id` | uuid FK→printers CASCADE | Composite FK `(printer_id, shop_id)` |
| `status` | text | `pending` / `printing` / `done` / `failed` / `cancelled` |
| `error` | text | |
| `created_at` | timestamptz | |
| `completed_at` | timestamptz | |

---

## PL/pgSQL Functions

### Queue Functions (SECURITY INVOKER — RLS applies)

#### `claim_next_order(p_printer_id, p_lease_seconds)`

Atomically claims the next QUEUED order assigned to `p_printer_id` within the current shop context. Uses `FOR UPDATE SKIP LOCKED` to prevent double-claims.

```sql
UPDATE orders SET status = 'PRINTING', claimed_by_printer_id = p_printer_id,
       lease_expires_at = now() + make_interval(secs => p_lease_seconds)
 WHERE id = (
   SELECT o.id FROM orders o
    WHERE o.shop_id = app_shop_id()
      AND o.status = 'QUEUED'
      AND o.assigned_printer_id = p_printer_id
      AND EXISTS (SELECT 1 FROM printers p WHERE p.id = p_printer_id
                    AND p.shop_id = o.shop_id AND p.enabled AND p.archived_at IS NULL)
    ORDER BY o.priority DESC, o.queued_at ASC
    LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING *;
```

#### `reap_expired_leases()`

Run by `cp_worker` every ~10 s. Expired PRINTING lease → back to QUEUED (or NEEDS_REVIEW after ≥ 2 attempts). Clears `claimed_by_printer_id`, `lease_expires_at`, and `assigned_printer_id` so the order can be re-assigned.

### Auth Functions (SECURITY DEFINER — bypass RLS)

These run before a shop/user context exists. They are the only way `cp_app` can access `users`, `sessions`, `agents`, `agent_pairing_codes`, and `shop_members` before context is established.

| Function | Purpose |
|----------|---------|
| `auth_upsert_user(sub, email, name)` | Login: create or update user from verified Google token |
| `auth_find_session(token_hash)` | Session guard: hash → user_id (NULL if missing/expired) |
| `auth_agent(key_hash)` | Agent guard: hash → (agent_id, shop_id); updates `last_seen_at` |
| `auth_consume_pairing_code(code_hash)` | Pairing: consume a one-time code, return shop_id |
| `auth_claim_invites(user_id, email)` | Login: turn pending invites into memberships |
| `auth_create_shop(user_id, slug, name, status)` | Register shop + owner membership atomically |

---

## Row-Level Security (RLS)

RLS is enabled on all tenant tables and several global tables.

| Table(s) | Policy | Behaviour |
|----------|--------|-----------|
| `shop_members`, `shop_invites`, `agents`, `agent_pairing_codes`, `shop_settings`, `shop_secrets`, `printers`, `orders`, `order_files`, `payments`, `order_events`, `test_print_jobs` | `shop_isolation` | Visible only when `shop_id = app_shop_id()` |
| `shops` | `shops_read` | Active shops visible to all; own shop visible by context |
| `shop_members` | `members_self` | A user can always see their own memberships (for login redirect) |
| `users` | `users_self_read/update`, `users_shop_read`, `users_shop_member_read` | Self, students with orders in current shop, or staff/owner members of current shop |
| `push_subscriptions` | `push_self`, `push_shop_read` | Owner user, or student with an order in this shop |
| `orders` | `student_orders_read/insert/update` | Student sees own orders; INSERT only DRAFT; UPDATE only DRAFT→AWAITING_PAYMENT→PAYMENT_PENDING |
| `order_files` | `student_files_read/write` | Student sees own files; write only while DRAFT/AWAITING_PAYMENT |
| `payments` | `student_payments_read/insert` | Student reads own payments; INSERT only `status='pending'` |
| `shop_settings` | `student_settings_read` | Student reads pricing/toggle keys for active shops |

> [!IMPORTANT]
> **The DB guarantees** that a student context can never set an order to QUEUED — the `student_orders_update` policy's `WITH CHECK` only allows `DRAFT → AWAITING_PAYMENT → PAYMENT_PENDING`. Transitioning to QUEUED requires re-entering `withShop(order.shop_id)`.

---

## Triggers

| Trigger | Table | Purpose |
|---------|-------|---------|
| `trg_shops_defaults` | `shops` AFTER INSERT | Inserts default `shop_settings` rows |
| `trg_orders_updated` | `orders` BEFORE UPDATE | Maintains `updated_at` |
| `trg_orders_finalized` | `orders` BEFORE INSERT OR UPDATE | Sets `finalized_at`, `ready_at`, `collected_at` on status change |

---

## Relationships

```
users ──< sessions
users ──< shop_members >── shops ──< shop_settings
                                  ──< shop_secrets
                                  ──< shop_invites
                                  ──< agents ──< agent_pairing_codes
                                  ──< printers
users ──< orders ──< order_files
              └──< payments
              └──< order_events
         orders >── printers (assigned_printer_id, claimed_by_printer_id)
users ──< push_subscriptions
platform_settings (global)
schema_migrations (global)
```

---

## Migrations

Migrations are plain `.sql` files in `backend/migration/` named `001_init.sql`, `002_*.sql`, etc. The runner (`migrate.ts`) executes them in filename order using the **worker pool** (`cp_worker`, BYPASSRLS), skipping files already recorded in `schema_migrations`.

**Do NOT edit existing migration files.** New schema changes require a new numbered file.

| File | Contents |
|------|----------|
| `001_init.sql` | Full schema: roles, all tables, RLS, SECURITY DEFINER functions, indexes, triggers, grants |
| `002_add_purged_at.sql` | Adds `purged_at timestamptz` column to `order_files` for retention job tracking |
| `003_rls_member_read.sql` | Adds `users_shop_member_read` RLS policy to `users` allowing shop context to read members |
| `004_make_file_keys_nullable.sql` | Drops NOT NULL constraints on `order_files.storage_key` and `pdf_key` to allow nulling on purge |

---

## Access Patterns

| Query | Who | File |
|-------|-----|------|
| Claim next QUEUED order for a printer | Agent | `agentRoutes.ts` → `claim_next_order()` |
| List active orders (pinned, all pages) | Staff | `managerRoutes.ts` |
| Paginated history (READY/COLLECTED/CANCELLED) | Staff | `managerRoutes.ts` |
| Poll order status + throttled gateway check | Student | `ordersRoutes.ts` |
| Queue position estimate | Student | `ordersRoutes.ts` |
| Today's revenue by method | Staff | `managerRoutes.ts` |
| Reap expired leases cross-shop | Worker reaper | `reap_expired_leases()` |
