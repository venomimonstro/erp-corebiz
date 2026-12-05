#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${COREBIZ_ENV_FILE:-$ROOT/infrastructure/.env.production}"
COMPOSE_FILE="$ROOT/infrastructure/docker-compose.production.yml"
DUMP="${1:-}"

if [[ -z "$DUMP" || ! -f "$DUMP" ]]; then
  echo "usage: COREBIZ_CONFIRM_RESTORE=YES bash scripts/restore-production.sh /path/corebiz.dump" >&2
  exit 2
fi
if [[ "${COREBIZ_CONFIRM_RESTORE:-}" != "YES" ]]; then
  echo "[restore] blocked: set COREBIZ_CONFIRM_RESTORE=YES after verifying target and dump" >&2
  exit 1
fi
if [[ ! -f "$ENV_FILE" ]]; then
  echo "[restore] missing production env file" >&2
  exit 1
fi
if [[ -f "$DUMP.sha256" ]]; then
  (cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256")
fi

DC=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
"${DC[@]}" up -d postgres redis

echo "[restore] verify archive"
"${DC[@]}" exec -T postgres pg_restore --list < "$DUMP" >/dev/null

echo "[restore] stop application traffic"
"${DC[@]}" stop caddy web worker api || true

echo "[restore] replace database content"
"${DC[@]}" exec -T postgres pg_restore \
  -U corebiz_owner -d corebiz \
  --clean --if-exists --no-owner --no-privileges --exit-on-error < "$DUMP"

echo "[restore] migrate restored schema to current source"
"${DC[@]}" run --rm migrate

echo "[restore] security gates"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_tenant_rls_gate.sql"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_runtime_function_gate.sql"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_tenant_operability_gate.sql"

"${DC[@]}" up -d api worker web caddy
echo "[restore] restore completed; run an application health and business reconciliation check"
