-- 006_printer_settings_and_pricing.sql
-- Add per-printer capability/acceptance columns and create pricing rules table.

ALTER TABLE printers
  ADD COLUMN IF NOT EXISTS display_name_custom TEXT,
  ADD COLUMN IF NOT EXISTS accepts_bw          BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS accepts_color       BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS accepts_single      BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS accepts_double      BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS accepting_jobs      BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS shop_pricing_rules (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id        UUID        NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  sort_order     INT         NOT NULL DEFAULT 0,
  from_page      INT         NOT NULL DEFAULT 1,
  to_page        INT         NULL,
  sides          TEXT        NOT NULL DEFAULT 'any' CHECK (sides IN ('single','double','any')),
  colour         TEXT        NOT NULL DEFAULT 'any' CHECK (colour IN ('bw','color','any')),
  price_per_page NUMERIC(10,2) NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS shop_pricing_rules_shop_sort ON shop_pricing_rules (shop_id, sort_order);
