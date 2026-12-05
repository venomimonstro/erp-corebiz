BEGIN;

-- Production runtime role baseline.
-- Historical migrations predate the dedicated corebiz_app role. In production
-- the API/worker must never connect as the schema owner or a BYPASSRLS role.
-- Tenant tables are safe to grant only because the release gate requires RLS
-- and at least one policy on every table containing tenant_id.
DO $$
DECLARE
  v_role oid;
  v_table record;
  v_delete_table text;
  v_delete_tables text[] := ARRAY[
    'marketing_attribution_result',
    'payroll_accrual_component',
    'membership_role',
    'wms_3pl_statement_line',
    'site_block',
    'crm_deal_tag',
    'tenant_runtime_lease',
    'channel_order_line_inbox',
    'storefront_cart_line',
    'service_resource_schedule',
    'service_resource_block',
    'role_permission'
  ];
BEGIN
  SELECT oid INTO v_role
  FROM pg_catalog.pg_roles
  WHERE rolname='corebiz_app';

  IF v_role IS NULL THEN
    RAISE WARNING
      'corebiz_app missing: create LOGIN NOSUPERUSER NOBYPASSRLS role before migration replay';
    RETURN;
  END IF;

  IF EXISTS(
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE oid=v_role AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION
      'corebiz_app must be NOSUPERUSER NOBYPASSRLS';
  END IF;

  GRANT USAGE ON SCHEMA public TO corebiz_app;

  -- Ordinary runtime CRUD for tenant-owned data. DELETE is intentionally not
  -- blanket-granted: append-only accounting/inventory/audit data must remain
  -- impossible to erase with the application credential.
  FOR v_table IN
    SELECT n.nspname,c.relname
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid=c.oid
     AND a.attname='tenant_id'
     AND NOT a.attisdropped
    WHERE n.nspname='public'
      AND c.relkind IN ('r','p')
  LOOP
    EXECUTE format(
      'GRANT SELECT,INSERT,UPDATE ON TABLE %I.%I TO corebiz_app',
      v_table.nspname,v_table.relname
    );
  END LOOP;

  FOREACH v_delete_table IN ARRAY v_delete_tables
  LOOP
    IF to_regclass('public.'||v_delete_table) IS NOT NULL THEN
      EXECUTE format(
        'GRANT DELETE ON TABLE public.%I TO corebiz_app',
        v_delete_table
      );
    END IF;
  END LOOP;

  -- Global authentication/bootstrap tables cannot use tenant RLS because they
  -- exist before a trusted tenant context is known. Keep this list explicit.
  GRANT SELECT,INSERT,UPDATE ON TABLE app_user TO corebiz_app;
  GRANT SELECT,INSERT,UPDATE ON TABLE tenant TO corebiz_app;
  GRANT SELECT,INSERT,UPDATE ON TABLE user_session TO corebiz_app;
  GRANT SELECT,UPDATE ON TABLE email_verification_token TO corebiz_app;
  GRANT SELECT,UPDATE ON TABLE password_reset_token TO corebiz_app;

  -- Public reference data used after authentication.
  GRANT SELECT ON TABLE billing_plan TO corebiz_app;
  GRANT SELECT ON TABLE plan_entitlement TO corebiz_app;

  -- UUID is the default, but a small number of later schemas may use
  -- sequences. Sequence access cannot bypass tenant row policies.
  GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO corebiz_app;
END;
$$;

COMMIT;
