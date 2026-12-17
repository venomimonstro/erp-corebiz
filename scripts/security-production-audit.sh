#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${COREBIZ_ENV_FILE:-$ROOT/infrastructure/.env.production}"
COMPOSE_FILE="$ROOT/infrastructure/docker-compose.production.yml"
KEY_FILE="${COREBIZ_BACKUP_KEY_FILE:-/etc/corebiz/backup.key}"

fail(){ echo "[security-audit] BLOCKED: $*" >&2; exit 1; }
pass(){ echo "[security-audit] PASS: $*"; }

[[ -f "$ENV_FILE" ]] || fail "production env missing"
[[ -f "$KEY_FILE" ]] || fail "backup key missing"
[[ "$(stat -c '%a' "$ENV_FILE")" == "600" ]] || fail "production env must be mode 600"
[[ "$(stat -c '%a' "$KEY_FILE")" == "600" ]] || fail "backup key must be mode 600"
pass "secret file permissions"

DOMAIN="$(sed -n 's/^COREBIZ_DOMAIN=//p' "$ENV_FILE" | head -n1)"
[[ -n "$DOMAIN" ]] || fail "COREBIZ_DOMAIN missing"

DC=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")

if [[ -n "$("${DC[@]}" port postgres 5432 2>/dev/null || true)" ]]; then
  fail "PostgreSQL is published to host"
fi
if [[ -n "$("${DC[@]}" port redis 6379 2>/dev/null || true)" ]]; then
  fail "Redis is published to host"
fi
pass "PostgreSQL and Redis are private"

for service in api worker web; do
  cid="$("${DC[@]}" ps -q "$service")"
  [[ -n "$cid" ]] || fail "$service container is not running"
  user="$(docker inspect "$cid" --format '{{.Config.User}}')"
  [[ -n "$user" && "$user" != "0" && "$user" != "root" ]] ||
    fail "$service runs as root"
  [[ "$(docker inspect "$cid" --format '{{.HostConfig.Privileged}}')" == "false" ]] ||
    fail "$service is privileged"
  [[ "$(docker inspect "$cid" --format '{{.HostConfig.ReadonlyRootfs}}')" == "true" ]] ||
    fail "$service root filesystem is writable"
  caps="$(docker inspect "$cid" --format '{{json .HostConfig.CapDrop}}')"
  [[ "$caps" == *"ALL"* ]] || fail "$service does not drop all Linux capabilities"
done
pass "application containers are non-root, non-privileged and read-only"

"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1   -f /dev/stdin < "$ROOT/scripts/security_tenant_rls_gate.sql" >/dev/null
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1   -f /dev/stdin < "$ROOT/scripts/security_runtime_function_gate.sql" >/dev/null
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1   -f /dev/stdin < "$ROOT/scripts/security_tenant_operability_gate.sql" >/dev/null
pass "RLS, runtime grants and tenant operability gates"

headers="$(mktemp)"
trap 'rm -f "$headers"' EXIT
curl --noproxy "$DOMAIN" --resolve "$DOMAIN:443:127.0.0.1" --fail --silent --show-error --max-time 10 -D "$headers" -o /dev/null "https://$DOMAIN/"
grep -qi '^strict-transport-security:' "$headers" || fail "HSTS missing"
grep -qi '^x-content-type-options:[[:space:]]*nosniff' "$headers" || fail "nosniff missing"
grep -qi '^x-frame-options:[[:space:]]*DENY' "$headers" || fail "frame protection missing"
pass "public HTTPS security headers"

curl --noproxy "$DOMAIN" --resolve "$DOMAIN:443:127.0.0.1" --fail --silent --show-error --max-time 10   "https://$DOMAIN/api/v1/health/ready" >/dev/null ||
  fail "public readiness failed"
pass "public API readiness"

echo "[security-audit] OK"
