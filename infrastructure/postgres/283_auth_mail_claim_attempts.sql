BEGIN;

-- The OUT column "attempts" is also a PL/pgSQL variable.
CREATE OR REPLACE FUNCTION public.corebiz_claim_auth_mail()
RETURNS TABLE(
  job_id uuid,
  user_id uuid,
  recipient_email text,
  kind text,
  attempts integer
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp
AS $$
DECLARE
  v_job public.auth_mail_delivery%ROWTYPE;
BEGIN
  SELECT q.*
  INTO v_job
  FROM public.auth_mail_delivery q
  JOIN public.app_user u ON u.id=q.user_id
  WHERE u.status='ACTIVE'
    AND q.attempts<8
    AND (
      (
        q.status IN ('PENDING','FAILED')
        AND q.retry_at<=now()
      )
      OR (
        q.status='RUNNING'
        AND q.claimed_at<now()-interval '10 minutes'
      )
    )
  ORDER BY q.created_at,q.id
  FOR UPDATE OF q SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN RETURN; END IF;

  UPDATE public.auth_mail_delivery AS q
  SET status='RUNNING',
      attempts=q.attempts+1,
      claimed_at=now(),
      updated_at=now(),
      last_error_code=NULL
  WHERE q.id=v_job.id;

  RETURN QUERY
  SELECT v_job.id,u.id,u.email,v_job.kind,v_job.attempts+1
  FROM public.app_user u
  WHERE u.id=v_job.user_id AND u.status='ACTIVE';
END;
$$;

COMMIT;
