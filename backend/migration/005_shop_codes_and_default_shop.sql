-- ---------------------------------------------------------------------------
-- 005_shop_codes_and_default_shop.sql
--
-- 1. Auto-generated 5-digit numeric store codes for shops (starting at 10001).
-- 2. Server-side default shop preference on users table.
-- ---------------------------------------------------------------------------

-- Sequence for unique 5-digit shop codes
CREATE SEQUENCE IF NOT EXISTS shop_code_seq START WITH 10001;

-- Add code column to shops
ALTER TABLE shops ADD COLUMN IF NOT EXISTS code text;

-- Assign code to any existing shops lacking one
UPDATE shops
SET    code = lpad(nextval('shop_code_seq')::text, 5, '0')
WHERE  code IS NULL;

-- Make code column non-null, unique, and defaulted to sequence
ALTER TABLE shops ALTER COLUMN code SET DEFAULT lpad(nextval('shop_code_seq')::text, 5, '0');
ALTER TABLE shops ALTER COLUMN code SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_shops_code ON shops (code);

-- Add default_shop_id to users table for server-side store preference
ALTER TABLE users ADD COLUMN IF NOT EXISTS default_shop_id uuid REFERENCES shops(id) ON DELETE SET NULL;
