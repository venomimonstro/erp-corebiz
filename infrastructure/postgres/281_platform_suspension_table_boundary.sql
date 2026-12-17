BEGIN;

-- Operators and history reads go through the existing guarded functions.
-- Keep the table itself closed regardless of tenant context.
CREATE POLICY platform_tenant_suspension_no_direct_access
  ON platform_tenant_suspension AS RESTRICTIVE
  USING (false) WITH CHECK (false);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'corebiz_app') THEN
    REVOKE ALL ON platform_tenant_suspension FROM corebiz_app;
  END IF;
END;
$$;

COMMIT;
