-- 008_shop_device_limit.sql
-- 1. Add max_devices column to shops (default 3, controlled by superadmin)
-- 2. Create shop_manager_sessions table to track active manager web sessions per shop

ALTER TABLE shops
  ADD COLUMN IF NOT EXISTS max_devices integer NOT NULL DEFAULT 3 CHECK (max_devices >= 1);

CREATE TABLE IF NOT EXISTS shop_manager_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id      uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   text NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, token_hash)
);

CREATE INDEX IF NOT EXISTS idx_shop_mgr_sessions_created ON shop_manager_sessions (shop_id, created_at ASC);

-- Row-Level Security: visible only inside the current shop context
ALTER TABLE shop_manager_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS shop_isolation ON shop_manager_sessions;
CREATE POLICY shop_isolation ON shop_manager_sessions
  USING (shop_id = app_shop_id())
  WITH CHECK (shop_id = app_shop_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON shop_manager_sessions TO cp_app, cp_worker;
