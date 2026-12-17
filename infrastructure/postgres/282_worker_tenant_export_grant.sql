BEGIN;

-- The shared worker loop leases export jobs with the non-owner database role.
-- A dedicated runtime role needs EXECUTE on the protected lease function.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'corebiz_app') THEN
    GRANT EXECUTE ON FUNCTION corebiz_claim_tenant_export_job() TO corebiz_app;
  END IF;
END;
$$;

COMMIT;
