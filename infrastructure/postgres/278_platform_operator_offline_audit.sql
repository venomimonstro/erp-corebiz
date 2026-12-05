BEGIN;

CREATE TABLE platform_operator_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK(action IN ('ACTIVATE','SUSPEND')),
  target_email_snapshot text NOT NULL,
  reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 1000),
  source text NOT NULL DEFAULT 'OFFLINE_DBA'
    CHECK(source IN ('OFFLINE_DBA')),
  created_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON platform_operator_audit FROM PUBLIC;

COMMIT;
