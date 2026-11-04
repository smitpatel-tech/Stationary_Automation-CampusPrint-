-- 007_pricing_rules_rls.sql
-- Enable RLS on shop_pricing_rules and create policies for shop isolation and student reading.

ALTER TABLE shop_pricing_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS shop_isolation ON shop_pricing_rules;
CREATE POLICY shop_isolation ON shop_pricing_rules
  USING (shop_id = app_shop_id())
  WITH CHECK (shop_id = app_shop_id());

DROP POLICY IF EXISTS student_pricing_rules_read ON shop_pricing_rules;
CREATE POLICY student_pricing_rules_read ON shop_pricing_rules
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM shops s WHERE s.id = shop_pricing_rules.shop_id AND s.status = 'active')
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON shop_pricing_rules TO cp_app, cp_worker;
