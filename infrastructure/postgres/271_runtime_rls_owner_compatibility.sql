BEGIN;

-- Migration 270 forced RLS on every tenant table. That is unsafe for this
-- architecture because reviewed SECURITY DEFINER claim/resolve functions are
-- intentionally owned by the migration/schema role and must cross tenant
-- boundaries without accepting a caller-supplied tenant id.
--
-- Keep RLS enabled and keep the application role non-owner/NOBYPASSRLS instead.
-- The release gate verifies both properties and the explicit function allowlist.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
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
    EXECUTE format('ALTER TABLE %I.%I NO FORCE ROW LEVEL SECURITY',r.nspname,r.relname);
  END LOOP;
END;
$$;

COMMIT;
