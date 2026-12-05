BEGIN;

-- Defense in depth for every tenant-owned relation. Runtime already uses a
-- non-owner NOBYPASSRLS role, but FORCE RLS prevents an accidental table-owner
-- application role from silently bypassing tenant policies in the future.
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
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY',r.nspname,r.relname);
  END LOOP;
END;
$$;

COMMIT;
