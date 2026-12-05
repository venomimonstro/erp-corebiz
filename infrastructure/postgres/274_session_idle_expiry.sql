BEGIN;

-- Absolute session expiry remains 30 days in application code. In addition,
-- revoke effective access after 14 days without activity. last_seen_at is
-- touched at most once per 5 minutes, so this does not create per-request WAL.
CREATE OR REPLACE FUNCTION public.corebiz_auth_resolve_session_v2(
  p_session_hash text
)
RETURNS TABLE(
  session_id uuid,user_id uuid,email text,
  membership_id uuid,tenant_id uuid,tenant_name text,is_owner boolean,
  mfa_required boolean,mfa_enabled boolean,mfa_verified boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp
AS $$
  SELECT
    s.id,u.id,u.email,m.id,m.tenant_id,t.name,m.is_owner,
    (
      public.corebiz_auth_mfa_privileged(u.id,m.id)
      OR COALESCE(um.status='ACTIVE',false)
    ) AS mfa_required,
    COALESCE(um.status='ACTIVE',false) AS mfa_enabled,
    (
      NOT (
        public.corebiz_auth_mfa_privileged(u.id,m.id)
        OR COALESCE(um.status='ACTIVE',false)
      )
      OR s.mfa_verified_at IS NOT NULL
    ) AS mfa_verified
  FROM public.user_session s
  JOIN public.app_user u ON u.id=s.user_id
  JOIN public.tenant_membership m ON m.id=s.active_membership_id
    AND m.user_id=u.id
  JOIN public.tenant t ON t.id=m.tenant_id
  LEFT JOIN public.user_mfa um ON um.user_id=u.id
  WHERE s.session_hash=p_session_hash
    AND s.revoked_at IS NULL
    AND s.expires_at>now()
    AND COALESCE(s.last_seen_at,s.created_at)>now()-interval '14 days'
    AND u.status='ACTIVE'
    AND m.status='ACTIVE'
    AND t.status IN ('ACTIVE','GRACE','READ_ONLY')
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.corebiz_auth_resolve_session_v2(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='corebiz_app') THEN
    GRANT EXECUTE ON FUNCTION public.corebiz_auth_resolve_session_v2(text)
      TO corebiz_app;
  END IF;
END;
$$;

COMMIT;
