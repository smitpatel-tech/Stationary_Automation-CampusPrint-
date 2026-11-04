-- =============================================================================
-- CampusPrint: 001_init.sql   (PostgreSQL 15+)
-- Multi-tenant (shop_id on every tenant table) + Row-Level Security.
--
-- Run ONCE as a superuser/owner role (needs CREATE ROLE ... BYPASSRLS).
-- Then set passwords:  ALTER ROLE cp_app PASSWORD '...';  ALTER ROLE cp_worker PASSWORD '...';
--
-- Roles
--   cp_app     : the API server. RLS ENFORCED. Never BYPASSRLS.
--   cp_worker  : reaper, retention job, super-admin routes. BYPASSRLS. Keep its
--                pool separate; use it only for code that is cross-shop by nature.
--   (owner)    : whoever runs this migration. Owns the tables. Not used at runtime.
--
-- Request context (set inside every transaction, transaction-local):
--   SELECT set_config('app.user_id', '<uuid>', true);   -- student requests
--   SELECT set_config('app.shop_id', '<uuid>', true);   -- staff, agent, webhook requests
-- Student requests set ONLY app.user_id. Staff/agent/webhook set ONLY app.shop_id.
-- If neither is set, every tenant table returns zero rows.
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Roles
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cp_app') THEN
    CREATE ROLE cp_app LOGIN NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cp_worker') THEN
    CREATE ROLE cp_worker LOGIN NOINHERIT BYPASSRLS;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Context helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION app_shop_id() RETURNS uuid
LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.shop_id', true), '')::uuid $$;

CREATE FUNCTION app_user_id() RETURNS uuid
LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

-- ---------------------------------------------------------------------------
-- 2. Global tables (not tenant-scoped)
-- ---------------------------------------------------------------------------

-- Was `students`. A person can be a student at one shop and staff at another.
CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_sub       text NOT NULL UNIQUE,
  email            text NOT NULL CHECK (email = lower(email)),
  name             text NOT NULL,
  phone            text,
  profile_complete boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_users_email ON users (email);

-- Store only a hash of the session token; the browser holds the raw token.
CREATE TABLE sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX idx_sessions_user    ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

-- VAPID keys etc. Global, backend-only.
CREATE TABLE platform_settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);

-- ---------------------------------------------------------------------------
-- 3. Shops, membership, agents, per-shop config
-- ---------------------------------------------------------------------------
CREATE TABLE shops (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug       text NOT NULL UNIQUE,
  name       text NOT NULL,
  address    text,
  phone      text,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','suspended')),
  timezone   text NOT NULL DEFAULT 'Asia/Kolkata',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  CHECK (slug NOT IN ('admin','api','login','s','manager','static','assets','health',
                      'upload','profile','orders','quote','payment','status'))
);

CREATE TABLE shop_members (
  shop_id    uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('owner','staff')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, user_id)
);
CREATE INDEX idx_shop_members_user ON shop_members (user_id);

CREATE TABLE shop_invites (
  shop_id    uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  email      text NOT NULL CHECK (email = lower(email)),
  role       text NOT NULL CHECK (role IN ('owner','staff')),
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (shop_id, email)
);
CREATE INDEX idx_shop_invites_email ON shop_invites (email);

-- One row per installed shop-PC agent. Only a hash of the key is stored.
CREATE TABLE agents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id      uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name         text,
  key_hash     text NOT NULL UNIQUE,
  last_seen_at timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, shop_id)
);
CREATE INDEX idx_agents_shop ON agents (shop_id);

-- One-time pairing codes (store a hash; show the 8-char code once in the UI).
CREATE TABLE agent_pairing_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id    uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  code_hash  text NOT NULL UNIQUE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);
CREATE INDEX idx_pairing_shop ON agent_pairing_codes (shop_id);

-- Replaces global `settings`: prices, UPI id, toggles, paused, retention.
CREATE TABLE shop_settings (
  shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  key     text NOT NULL,
  value   text NOT NULL,
  PRIMARY KEY (shop_id, key)
);

-- AES-256-GCM ciphertext (master key lives in env, never in the DB).
CREATE TABLE shop_secrets (
  shop_id             uuid PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
  razorpay_key_id     text,
  razorpay_secret_enc text,
  webhook_secret_enc  text,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Seed per-shop defaults whenever a shop is created.
CREATE FUNCTION create_shop_defaults() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  INSERT INTO shop_settings (shop_id, key, value) VALUES
    (NEW.id, 'price_bw_per_page',    '1.00'),
    (NEW.id, 'price_color_per_page', '5.00'),
    (NEW.id, 'paused',               'false'),
    (NEW.id, 'shop_upi_id',          ''),
    (NEW.id, 'enable_gateway',       'false'),
    (NEW.id, 'enable_upi',           'true'),
    (NEW.id, 'enable_pay_on_desk',   'true'),
    (NEW.id, 'retention_hours',      '24')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_shops_defaults AFTER INSERT ON shops
FOR EACH ROW EXECUTE FUNCTION create_shop_defaults();

-- ---------------------------------------------------------------------------
-- 4. Printers
--    No dry_run. A printer can only be enabled if mapped to an OS printer.
--    Printers are archived, never hard-deleted (orders reference them).
-- ---------------------------------------------------------------------------
CREATE TABLE printers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id          uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  agent_id         uuid,
  name             text NOT NULL,
  display_name     text NOT NULL,
  supports_color   boolean NOT NULL DEFAULT false,
  supports_duplex  boolean NOT NULL DEFAULT false,
  os_printer_name  text,
  enabled          boolean NOT NULL DEFAULT false,
  agent_reported   boolean NOT NULL DEFAULT false,
  owner_configured boolean NOT NULL DEFAULT false,
  last_reported_at timestamptz,
  last_heartbeat   timestamptz,
  last_assigned_at timestamptz,
  last_error       text,
  archived_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, shop_id),
  UNIQUE (shop_id, name),
  FOREIGN KEY (agent_id, shop_id) REFERENCES agents (id, shop_id),
  CHECK (NOT enabled OR os_printer_name IS NOT NULL)
);
CREATE UNIQUE INDEX uq_printers_os_name
  ON printers (shop_id, os_printer_name)
  WHERE os_printer_name IS NOT NULL AND archived_at IS NULL;
CREATE INDEX idx_printers_shop_enabled ON printers (shop_id, enabled);

-- ---------------------------------------------------------------------------
-- 5. Orders
--    Composite FKs (x_id, shop_id) make it impossible for a child row or a
--    printer assignment to point at another shop's data.
-- ---------------------------------------------------------------------------
CREATE TABLE orders (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id               uuid NOT NULL REFERENCES shops(id),
  student_id            uuid NOT NULL REFERENCES users(id),

  token                 text,            -- assigned at pay time
  token_date            date,            -- shop-local date the token was issued

  status                text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT','AWAITING_PAYMENT','PAYMENT_PENDING','QUEUED','ON_HOLD',
                      'PRINTING','READY','COLLECTED','NEEDS_REVIEW','CANCELLED',
                      'FAILED','EXPIRED')),
  price                 numeric(10,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  wait_estimate_min     integer NOT NULL DEFAULT 0,
  payment_provider      text CHECK (payment_provider IN ('gateway','direct_upi','pay_on_desk')),

  requires_color        boolean NOT NULL DEFAULT false,
  requires_duplex       boolean NOT NULL DEFAULT false,

  -- queue engine
  assigned_printer_id   uuid,
  claimed_by_printer_id uuid,
  lease_expires_at      timestamptz,
  priority              integer NOT NULL DEFAULT 0,   -- 1 = resumed; jumps its printer's queue
  queued_at             timestamptz,
  held_at               timestamptz,
  attempts              integer NOT NULL DEFAULT 0,

  -- cancel / refund
  cancelled_by          text CHECK (cancelled_by IN ('owner','staff','system','student')),
  cancel_reason         text,
  refund_status         text CHECK (refund_status IN ('required','done')),

  -- lifecycle / retention
  ready_at              timestamptz,
  collected_at          timestamptz,
  finalized_at          timestamptz,     -- set by trigger when status becomes final
  files_deleted_at      timestamptz,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),

  UNIQUE (id, shop_id),
  FOREIGN KEY (assigned_printer_id,   shop_id) REFERENCES printers (id, shop_id),
  FOREIGN KEY (claimed_by_printer_id, shop_id) REFERENCES printers (id, shop_id),

  CHECK (status <> 'PRINTING' OR (claimed_by_printer_id IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK (status NOT IN ('QUEUED','ON_HOLD','PRINTING','READY','COLLECTED') OR token IS NOT NULL),
  CHECK (status <> 'QUEUED' OR queued_at IS NOT NULL)
);

-- Tokens are unique per shop per local day (cancelled orders free their token).
CREATE UNIQUE INDEX uq_orders_token
  ON orders (shop_id, token_date, token)
  WHERE token IS NOT NULL AND status <> 'CANCELLED';

-- Pinned section of the queue page: all active orders, never paginated.
CREATE INDEX idx_orders_active
  ON orders (shop_id, status, priority DESC, queued_at)
  WHERE status IN ('PRINTING','QUEUED','ON_HOLD','NEEDS_REVIEW','PAYMENT_PENDING','AWAITING_PAYMENT');

-- Claim query: "my printer's next order".
CREATE INDEX idx_orders_claim
  ON orders (shop_id, assigned_printer_id, priority DESC, queued_at)
  WHERE status = 'QUEUED';

-- History pages (READY / COLLECTED / CANCELLED), newest first.
CREATE INDEX idx_orders_history
  ON orders (shop_id, created_at DESC)
  WHERE status IN ('READY','COLLECTED','CANCELLED');

CREATE INDEX idx_orders_shop_status_created ON orders (shop_id, status, created_at DESC);
CREATE INDEX idx_orders_student ON orders (student_id, created_at DESC);

-- Reaper: expired leases across all shops (run by cp_worker).
CREATE INDEX idx_orders_lease ON orders (lease_expires_at) WHERE status = 'PRINTING';

-- Retention sweep: finalized orders whose files are still on disk.
CREATE INDEX idx_orders_retention ON orders (finalized_at)
  WHERE finalized_at IS NOT NULL AND files_deleted_at IS NULL;

CREATE TRIGGER trg_orders_updated BEFORE UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE FUNCTION orders_set_finalized() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.status IN ('READY','COLLECTED','CANCELLED','FAILED','EXPIRED')
     AND NEW.finalized_at IS NULL THEN
    NEW.finalized_at = now();
  END IF;
  IF NEW.status = 'READY' AND NEW.ready_at IS NULL THEN NEW.ready_at = now(); END IF;
  IF NEW.status = 'COLLECTED' AND NEW.collected_at IS NULL THEN NEW.collected_at = now(); END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_orders_finalized BEFORE INSERT OR UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION orders_set_finalized();

-- ---------------------------------------------------------------------------
-- 6. Order files, payments, audit trail
-- ---------------------------------------------------------------------------
CREATE TABLE order_files (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id     uuid NOT NULL,
  order_id    uuid NOT NULL,
  filename    text NOT NULL,
  type        text NOT NULL CHECK (type IN ('pdf','jpg','png')),
  page_count  integer NOT NULL DEFAULT 1 CHECK (page_count >= 1),
  color       text NOT NULL DEFAULT 'bw'     CHECK (color IN ('bw','color')),
  duplex      text NOT NULL DEFAULT 'single' CHECK (duplex IN ('single','double')),
  orientation text NOT NULL DEFAULT 'portrait' CHECK (orientation IN ('portrait','landscape')),
  copies      integer NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 99),
  size_bytes  bigint,
  -- Storage KEYS, not absolute paths (works for local disk now, S3/R2 later).
  -- e.g. 'shops/<shopId>/<orderId>/<fileId>.pdf'
  storage_key text NOT NULL,
  pdf_key     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, shop_id),
  FOREIGN KEY (order_id, shop_id) REFERENCES orders (id, shop_id) ON DELETE CASCADE
);
CREATE INDEX idx_order_files_order ON order_files (order_id);
CREATE INDEX idx_order_files_shop  ON order_files (shop_id);

CREATE TABLE payments (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id                 uuid NOT NULL,
  order_id                uuid NOT NULL,
  provider                text NOT NULL CHECK (provider IN ('gateway','direct_upi','pay_on_desk')),
  status                  text NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending','paid','rejected','expired','refunded')),
  amount                  numeric(10,2) NOT NULL CHECK (amount >= 0),
  utr                     text,
  confirmed_by            uuid REFERENCES users(id),   -- staff user who confirmed (NULL = gateway/system)
  confirmed_at            timestamptz,
  gateway_payment_link_id text,
  gateway_url             text,
  last_gateway_check_at   timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, shop_id),
  FOREIGN KEY (order_id, shop_id) REFERENCES orders (id, shop_id)
);
-- At most one live (pending or paid) payment per order.
CREATE UNIQUE INDEX uq_payments_live_per_order
  ON payments (order_id) WHERE status IN ('pending','paid');
-- Webhook lookup is always shop-scoped.
CREATE UNIQUE INDEX uq_payments_gateway_link
  ON payments (shop_id, gateway_payment_link_id) WHERE gateway_payment_link_id IS NOT NULL;
CREATE INDEX idx_payments_shop_status ON payments (shop_id, status, created_at DESC);
CREATE INDEX idx_payments_order       ON payments (order_id);

-- Append-only audit trail (who did what, when). Replaces "no audit trail" pain.
CREATE TABLE order_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shop_id    uuid NOT NULL,
  order_id   uuid NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('student','staff','agent','system','gateway')),
  actor_id   uuid,
  event      text NOT NULL,             -- e.g. 'status:QUEUED', 'hold', 'resume', 'cancel'
  detail     jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, shop_id) REFERENCES orders (id, shop_id) ON DELETE CASCADE
);
CREATE INDEX idx_order_events_order ON order_events (order_id, created_at);

-- ---------------------------------------------------------------------------
-- 7. Push subscriptions, test print jobs
-- ---------------------------------------------------------------------------
CREATE TABLE push_subscriptions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   text NOT NULL UNIQUE,
  p256dh     text NOT NULL,
  auth       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_push_user ON push_subscriptions (user_id);

CREATE TABLE test_print_jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id      uuid NOT NULL,
  printer_id   uuid NOT NULL,
  status       text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','printing','done','failed','cancelled')),
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY (printer_id, shop_id) REFERENCES printers (id, shop_id) ON DELETE CASCADE
);
CREATE INDEX idx_test_jobs_pending ON test_print_jobs (shop_id, printer_id) WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- 8. Queue helpers (SECURITY INVOKER: RLS still applies to the caller)
-- ---------------------------------------------------------------------------

-- Agent claim: next order for MY printer, resumed first, then oldest.
-- SKIP LOCKED means two simultaneous claims never block or double-assign.
-- Call inside a transaction with app.shop_id set (agent context).
CREATE FUNCTION claim_next_order(p_printer_id uuid, p_lease_seconds integer DEFAULT 300)
RETURNS SETOF orders
LANGUAGE sql AS
$$
  UPDATE orders
     SET status = 'PRINTING',
         claimed_by_printer_id = p_printer_id,
         lease_expires_at = now() + make_interval(secs => p_lease_seconds)
   WHERE id = (
           SELECT o.id FROM orders o
            WHERE o.shop_id = app_shop_id()
              AND o.status = 'QUEUED'
              AND o.assigned_printer_id = p_printer_id
              AND EXISTS (SELECT 1 FROM printers p
                           WHERE p.id = p_printer_id AND p.shop_id = o.shop_id
                             AND p.enabled AND p.archived_at IS NULL)
            ORDER BY o.priority DESC, o.queued_at ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED)
  RETURNING *;
$$;

-- Reaper (run by cp_worker every ~10 s): expired lease -> back to queue,
-- or NEEDS_REVIEW after 2 attempts. The app then re-balances unassigned QUEUED rows.
CREATE FUNCTION reap_expired_leases() RETURNS integer
LANGUAGE plpgsql AS
$$
DECLARE n integer;
BEGIN
  UPDATE orders
     SET status = CASE WHEN attempts >= 2 THEN 'NEEDS_REVIEW' ELSE 'QUEUED' END,
         queued_at = CASE WHEN attempts >= 2 THEN queued_at ELSE COALESCE(queued_at, now()) END,
         attempts = attempts + 1,
         claimed_by_printer_id = NULL,
         lease_expires_at = NULL,
         assigned_printer_id = NULL
   WHERE status = 'PRINTING' AND lease_expires_at < now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- ---------------------------------------------------------------------------
-- 9. Pre-tenant auth functions (SECURITY DEFINER)
--    These run BEFORE a shop/user context exists (login, session lookup,
--    agent auth, pairing). They bypass RLS as the table owner, do one narrow
--    thing each, and are the only way cp_app can do it.
-- ---------------------------------------------------------------------------

-- Login: create or update user from a VERIFIED Google token.
CREATE FUNCTION auth_upsert_user(p_google_sub text, p_email text, p_name text)
RETURNS users
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  INSERT INTO users (google_sub, email, name)
  VALUES (p_google_sub, lower(p_email), p_name)
  ON CONFLICT (google_sub) DO UPDATE SET email = EXCLUDED.email
  RETURNING *;
$$;

-- Session guard: token hash -> user id (NULL if missing/expired).
CREATE FUNCTION auth_find_session(p_token_hash text)
RETURNS uuid
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS
$$ SELECT user_id FROM sessions WHERE token_hash = p_token_hash AND expires_at > now() $$;

-- Agent guard: key hash -> (agent, shop) if agent not revoked and shop active.
CREATE FUNCTION auth_agent(p_key_hash text)
RETURNS TABLE (agent_id uuid, shop_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  UPDATE agents a SET last_seen_at = now()
    FROM shops s
   WHERE a.key_hash = p_key_hash AND a.revoked_at IS NULL
     AND s.id = a.shop_id AND s.status = 'active'
  RETURNING a.id, a.shop_id;
$$;

-- Pairing: consume a one-time code, return the shop it belongs to.
CREATE FUNCTION auth_consume_pairing_code(p_code_hash text)
RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  UPDATE agent_pairing_codes SET used_at = now()
   WHERE code_hash = p_code_hash AND used_at IS NULL AND expires_at > now()
  RETURNING shop_id;
$$;

-- Login: turn pending invites for this verified email into memberships.
CREATE FUNCTION auth_claim_invites(p_user_id uuid, p_email text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE n integer;
BEGIN
  WITH inv AS (
    DELETE FROM shop_invites WHERE email = lower(p_email) AND expires_at > now()
    RETURNING shop_id, role
  )
  INSERT INTO shop_members (shop_id, user_id, role)
  SELECT shop_id, p_user_id, role FROM inv
  ON CONFLICT (shop_id, user_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- "Register your shop": create shop + owner membership atomically.
CREATE FUNCTION auth_create_shop(p_user_id uuid, p_slug text, p_name text,
                                 p_status text DEFAULT 'active')
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v_id uuid;
BEGIN
  INSERT INTO shops (slug, name, status) VALUES (lower(p_slug), p_name, p_status)
  RETURNING id INTO v_id;
  INSERT INTO shop_members (shop_id, user_id, role) VALUES (v_id, p_user_id, 'owner');
  RETURN v_id;
END $$;

REVOKE ALL ON FUNCTION auth_upsert_user(text,text,text),
                       auth_find_session(text),
                       auth_agent(text),
                       auth_consume_pairing_code(text),
                       auth_claim_invites(uuid,text),
                       auth_create_shop(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_upsert_user(text,text,text),
                          auth_find_session(text),
                          auth_agent(text),
                          auth_consume_pairing_code(text),
                          auth_claim_invites(uuid,text),
                          auth_create_shop(uuid,text,text,text) TO cp_app, cp_worker;

-- ---------------------------------------------------------------------------
-- 10. Row-Level Security
-- ---------------------------------------------------------------------------

-- 10a. Pure tenant tables: visible/writable only inside the current shop.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'shop_members','shop_invites','agents','agent_pairing_codes',
    'shop_settings','shop_secrets','printers','orders','order_files',
    'payments','order_events','test_print_jobs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY shop_isolation ON %I USING (shop_id = app_shop_id()) WITH CHECK (shop_id = app_shop_id())', t);
  END LOOP;
END $$;

-- 10b. shops: public can see active shops (Home page search); members see theirs.
ALTER TABLE shops ENABLE ROW LEVEL SECURITY;
CREATE POLICY shops_read ON shops FOR SELECT USING (
  status = 'active'
  OR id = app_shop_id()
  OR id IN (SELECT shop_id FROM shop_members WHERE user_id = app_user_id())
);
CREATE POLICY shops_update_own ON shops FOR UPDATE
  USING (id = app_shop_id()) WITH CHECK (id = app_shop_id());
-- INSERT only via auth_create_shop(); DELETE never from cp_app.

-- 10c. shop_members: a user can always list their own memberships (login redirect).
CREATE POLICY members_self ON shop_members FOR SELECT USING (user_id = app_user_id());

-- 10d. users: self, or students who have an order in the current shop (staff view).
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_self_read ON users FOR SELECT USING (id = app_user_id());
CREATE POLICY users_self_update ON users FOR UPDATE
  USING (id = app_user_id()) WITH CHECK (id = app_user_id());
CREATE POLICY users_shop_read ON users FOR SELECT USING (
  EXISTS (SELECT 1 FROM orders o WHERE o.student_id = users.id AND o.shop_id = app_shop_id())
);

-- 10e. push_subscriptions: owner user, or (for READY pushes) a student with an order in this shop.
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY push_self ON push_subscriptions
  USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
CREATE POLICY push_shop_read ON push_subscriptions FOR SELECT USING (
  EXISTS (SELECT 1 FROM orders o
           WHERE o.student_id = push_subscriptions.user_id AND o.shop_id = app_shop_id())
);

-- 10f. Student access to their OWN orders (in any shop).
--      The WITH CHECK clauses make "a student context can never set QUEUED/PRINTING/READY"
--      a database guarantee, not just an app convention.
CREATE POLICY student_orders_read ON orders FOR SELECT USING (student_id = app_user_id());

CREATE POLICY student_orders_insert ON orders FOR INSERT
  WITH CHECK (student_id = app_user_id() AND status = 'DRAFT'
              AND EXISTS (SELECT 1 FROM shops s WHERE s.id = shop_id AND s.status = 'active'));

CREATE POLICY student_orders_update ON orders FOR UPDATE
  USING (student_id = app_user_id() AND status IN ('DRAFT','AWAITING_PAYMENT'))
  WITH CHECK (student_id = app_user_id()
              AND status IN ('DRAFT','AWAITING_PAYMENT','PAYMENT_PENDING'));

CREATE POLICY student_files_read ON order_files FOR SELECT USING (
  EXISTS (SELECT 1 FROM orders o WHERE o.id = order_files.order_id AND o.student_id = app_user_id())
);
CREATE POLICY student_files_write ON order_files FOR ALL
  USING (EXISTS (SELECT 1 FROM orders o
                  WHERE o.id = order_files.order_id AND o.student_id = app_user_id()
                    AND o.status IN ('DRAFT','AWAITING_PAYMENT')))
  WITH CHECK (EXISTS (SELECT 1 FROM orders o
                  WHERE o.id = order_files.order_id AND o.student_id = app_user_id()
                    AND o.status IN ('DRAFT','AWAITING_PAYMENT')));

CREATE POLICY student_payments_read ON payments FOR SELECT USING (
  EXISTS (SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.student_id = app_user_id())
);
CREATE POLICY student_payments_insert ON payments FOR INSERT WITH CHECK (
  status = 'pending'
  AND EXISTS (SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.student_id = app_user_id())
);
-- Marking a payment 'paid' or an order QUEUED is a server-trusted transition:
-- load the order, then re-enter the request under withShop(order.shop_id).

-- 10g. Student can see shop settings needed to price/pay (prices, UPI id, toggles).
--      shop_secrets are NEVER exposed to student context.
CREATE POLICY student_settings_read ON shop_settings FOR SELECT USING (
  key IN ('price_bw_per_page','price_color_per_page','paused','shop_upi_id',
          'enable_gateway','enable_upi','enable_pay_on_desk')
  AND EXISTS (SELECT 1 FROM shops s WHERE s.id = shop_settings.shop_id AND s.status = 'active')
);

-- 10h. Not RLS-protected on purpose: sessions, platform_settings (no cp_app path
--      reaches them except through the SECURITY DEFINER functions / backend code).

-- ---------------------------------------------------------------------------
-- 11. Privileges
-- ---------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO cp_app, cp_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cp_app, cp_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cp_app, cp_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO cp_app, cp_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO cp_app, cp_worker;

-- Tenants and users are never hard-deleted by the API role; payments/orders/events are append-only history.
REVOKE DELETE ON shops, users, orders, payments, order_events FROM cp_app;
REVOKE UPDATE, DELETE ON order_events FROM cp_worker;

COMMIT;
