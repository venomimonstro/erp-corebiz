\set ON_ERROR_STOP on

-- Fail-closed database security gate for a disposable migrated database.
DO $$
DECLARE
  v_missing_rls text;
  v_missing_policy text;
  v_missing_force text;
  v_runtime record;
  v_owned text;
  v_missing_runtime_grants text;
  v_unsafe_delete text;
BEGIN
  SELECT string_agg(format('%I.%I',n.nspname,c.relname), ', ' ORDER BY c.relname)
  INTO v_missing_rls
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid=c.oid
   AND a.attname='tenant_id'
   AND NOT a.attisdropped
  WHERE n.nspname='public'
    AND c.relkind='r'
    AND NOT c.relrowsecurity;

  IF v_missing_rls IS NOT NULL THEN
    RAISE EXCEPTION 'Tenant tables without RLS: %', v_missing_rls;
  END IF;

  SELECT string_agg(format('%I.%I',n.nspname,c.relname), ', ' ORDER BY c.relname)
  INTO v_missing_policy
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid=c.oid
   AND a.attname='tenant_id'
   AND NOT a.attisdropped
  WHERE n.nspname='public'
    AND c.relkind='r'
    AND c.relrowsecurity
    AND NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_policy p
      WHERE p.polrelid=c.oid
    );

  IF v_missing_policy IS NOT NULL THEN
    RAISE EXCEPTION 'Tenant tables without RLS policy: %', v_missing_policy;
  END IF;

  SELECT string_agg(format('%I.%I',n.nspname,c.relname), ', ' ORDER BY c.relname)
  INTO v_missing_force
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid=c.oid
   AND a.attname='tenant_id'
   AND NOT a.attisdropped
  WHERE n.nspname='public'
    AND c.relkind IN ('r','p')
    AND NOT c.relforcerowsecurity;

  IF v_missing_force IS NOT NULL THEN
    RAISE EXCEPTION 'Tenant tables without FORCE RLS: %', v_missing_force;
  END IF;

  SELECT
    r.rolname,
    r.rolsuper,
    r.rolbypassrls
  INTO v_runtime
  FROM pg_catalog.pg_roles r
  WHERE r.rolname='corebiz_app';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Runtime role corebiz_app is missing';
  END IF;

  IF v_runtime.rolsuper OR v_runtime.rolbypassrls THEN
    RAISE EXCEPTION
      'Runtime role corebiz_app must not be SUPERUSER/BYPASSRLS';
  END IF;

  SELECT string_agg(format('%I.%I',n.nspname,c.relname), ', ' ORDER BY c.relname)
  INTO v_owned
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid=c.oid
   AND a.attname='tenant_id'
   AND NOT a.attisdropped
  JOIN pg_catalog.pg_roles r ON r.oid=c.relowner
  WHERE n.nspname='public'
    AND c.relkind='r'
    AND r.rolname='corebiz_app';

  IF v_owned IS NOT NULL THEN
    RAISE EXCEPTION
      'Runtime role corebiz_app owns tenant tables and could bypass RLS: %',
      v_owned;
  END IF;

  SELECT string_agg(format('%I.%I',n.nspname,c.relname), ', ' ORDER BY c.relname)
  INTO v_missing_runtime_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid=c.oid
   AND a.attname='tenant_id'
   AND NOT a.attisdropped
  WHERE n.nspname='public'
    AND c.relkind IN ('r','p')
    AND NOT (
      has_table_privilege('corebiz_app',c.oid,'SELECT')
      AND has_table_privilege('corebiz_app',c.oid,'INSERT')
      AND has_table_privilege('corebiz_app',c.oid,'UPDATE')
    );

  IF v_missing_runtime_grants IS NOT NULL THEN
    RAISE EXCEPTION
      'Tenant tables missing corebiz_app SELECT/INSERT/UPDATE: %',
      v_missing_runtime_grants;
  END IF;

  -- DELETE is a narrow application capability. Never let a later migration
  -- silently turn immutable ledgers/audit/history into erasable data.
  SELECT string_agg(format('%I.%I',n.nspname,c.relname), ', ' ORDER BY c.relname)
  INTO v_unsafe_delete
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid=c.oid
   AND a.attname='tenant_id'
   AND NOT a.attisdropped
  WHERE n.nspname='public'
    AND c.relkind IN ('r','p')
    AND has_table_privilege('corebiz_app',c.oid,'DELETE')
    AND c.relname <> ALL(ARRAY[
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
    ]::text[]);

  IF v_unsafe_delete IS NOT NULL THEN
    RAISE EXCEPTION
      'Unexpected DELETE privilege for corebiz_app: %',
      v_unsafe_delete;
  END IF;
END;
$;

SELECT
  count(*)::integer AS tenant_tables_checked
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
JOIN pg_catalog.pg_attribute a
  ON a.attrelid=c.oid
 AND a.attname='tenant_id'
 AND NOT a.attisdropped
WHERE n.nspname='public'
  AND c.relkind='r';
