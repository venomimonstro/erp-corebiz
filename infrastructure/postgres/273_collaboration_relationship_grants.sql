BEGIN;

-- Only mutable relationship tables need DELETE. Comments/history remain append-only
-- and business entities are archived/transitioned instead of hard-deleted.
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='corebiz_app') THEN
    GRANT DELETE ON task_label_link,task_dependency TO corebiz_app;
  END IF;
END;
$$;

COMMIT;
