#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${COREBIZ_ENV_FILE:-$ROOT/infrastructure/.env.production}"
COMPOSE_FILE="$ROOT/infrastructure/docker-compose.production.yml"
ACTION="${1:-}"
EMAIL="${2:-}"
REASON="${3:-}"

if [[ "$ACTION" != "activate" && "$ACTION" != "suspend" ]]; then
  echo "usage: sudo bash scripts/platform-operator.sh <activate|suspend> <email> '<reason>'" >&2
  exit 2
fi
if [[ ! "$EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
  echo "[operator] invalid email" >&2
  exit 2
fi
if [[ "${#REASON}" -lt 5 || "${#REASON}" -gt 1000 ]]; then
  echo "[operator] reason must contain 5..1000 characters" >&2
  exit 2
fi
if [[ ! -f "$ENV_FILE" ]]; then
  echo "[operator] missing $ENV_FILE" >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "[operator] Docker Compose v2 is required" >&2
  exit 1
fi

DC=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")

if [[ "$ACTION" == "activate" ]]; then
  USER_ID="$(
    "${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz       -X -qAt -v ON_ERROR_STOP=1 -v operator_email="$EMAIL"       -f /dev/stdin <<'SQL'
SELECT u.id
          FROM app_user u
          WHERE lower(u.email)=lower(:'operator_email')
            AND u.status='ACTIVE'
            AND u.email_verified_at IS NOT NULL
            AND EXISTS(
              SELECT 1 FROM user_mfa m
              WHERE m.user_id=u.id AND m.status='ACTIVE'
            )
          LIMIT 1;
SQL
  )"
  if [[ ! "$USER_ID" =~ ^[0-9a-fA-F-]{36}$ ]]; then
    echo "[operator] activation blocked: account must be ACTIVE, email-verified and have ACTIVE MFA" >&2
    exit 1
  fi
  STATUS="ACTIVE"
  AUDIT_ACTION="ACTIVATE"
else
  USER_ID="$(
    "${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz       -X -qAt -v ON_ERROR_STOP=1 -v operator_email="$EMAIL"       -f /dev/stdin <<'SQL'
SELECT id FROM app_user
          WHERE lower(email)=lower(:'operator_email')
          LIMIT 1;
SQL
  )"
  if [[ ! "$USER_ID" =~ ^[0-9a-fA-F-]{36}$ ]]; then
    echo "[operator] account not found" >&2
    exit 1
  fi
  STATUS="SUSPENDED"
  AUDIT_ACTION="SUSPEND"
fi

"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz   -X -q -v ON_ERROR_STOP=1   -v operator_id="$USER_ID"   -v operator_status="$STATUS"   -v operator_action="$AUDIT_ACTION"   -v operator_email="$EMAIL"   -v operator_reason="$REASON" <<'SQL'
BEGIN;

INSERT INTO platform_operator(user_id,status,updated_at)
VALUES (:'operator_id'::uuid,:'operator_status',now())
ON CONFLICT(user_id) DO UPDATE
SET status=EXCLUDED.status,updated_at=now();

INSERT INTO platform_operator_audit(
  target_user_id,action,target_email_snapshot,reason
)
VALUES(
  :'operator_id'::uuid,:'operator_action',lower(:'operator_email'),
  :'operator_reason'
);

UPDATE user_session
SET revoked_at=now()
WHERE user_id=:'operator_id'::uuid
  AND revoked_at IS NULL;

COMMIT;
SQL

echo "[operator] $ACTION complete for $EMAIL; existing sessions revoked"
