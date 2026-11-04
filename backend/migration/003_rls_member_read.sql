-- 003_rls_member_read.sql
-- Allow a shop context (app.shop_id set) to read user rows for members of that shop.
-- This is needed by GET /api/shops/:slug/members which runs in withShop() context.

CREATE POLICY users_shop_member_read ON users
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM shop_members sm
      WHERE sm.user_id = users.id AND sm.shop_id = app_shop_id()
    )
  );
