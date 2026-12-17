#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${COREBIZ_ENV_FILE:-$ROOT/infrastructure/.env.production}"
COMPOSE_FILE="$ROOT/infrastructure/docker-compose.production.yml"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "[update] missing $ENV_FILE; run scripts/install-server.sh first" >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "[update] Docker Compose v2 is required" >&2
  exit 1
fi
GIT=(git -C "$ROOT")
if [[ "${EUID}" -eq 0 && -n "${SUDO_UID:-}" ]]; then
  GIT=(sudo -u "#$SUDO_UID" -- "${GIT[@]}")
fi
if [[ -n "$("${GIT[@]}" status --porcelain)" ]]; then
  echo "[update] working tree is not clean; refusing to overwrite local changes" >&2
  exit 1
fi

echo "[update] backup current production database"
COREBIZ_ENV_FILE="$ENV_FILE" /bin/bash "$ROOT/scripts/backup-production.sh"

echo "[update] fast-forward main"
"${GIT[@]}" fetch origin main
"${GIT[@]}" checkout main
"${GIT[@]}" merge --ff-only FETCH_HEAD
SHA="$("${GIT[@]}" rev-parse --short=12 HEAD)"

DC=(env "COREBIZ_RELEASE_TAG=$SHA" docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")

echo "[update] build release $SHA"
"${DC[@]}" build migrate

echo "[update] migrations"
"${DC[@]}" up -d --wait --wait-timeout 120 postgres redis
"${DC[@]}" run --rm migrate

echo "[update] security gates"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_tenant_rls_gate.sql"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_runtime_function_gate.sql"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_tenant_operability_gate.sql"

echo "[update] restart application services"
"${DC[@]}" up -d --wait --wait-timeout 240 --force-recreate api worker web caddy

DOMAIN="$(sed -n 's/^COREBIZ_DOMAIN=//p' "$ENV_FILE" | head -n1)"
if [[ -z "$DOMAIN" ]]; then
  echo "[update] COREBIZ_DOMAIN missing" >&2
  exit 1
fi

ready=0
for _ in $(seq 1 30); do
  if curl --noproxy "$DOMAIN" --resolve "$DOMAIN:443:127.0.0.1" --fail --silent --show-error --max-time 8 "https://$DOMAIN/api/v1/health/ready" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 3
done
if [[ "$ready" -ne 1 ]]; then
  echo "[update] healthcheck failed after release $SHA" >&2
  "${DC[@]}" ps >&2 || true
  exit 1
fi

echo "[update] post-deploy security audit"
COREBIZ_ENV_FILE="$ENV_FILE" /bin/bash "$ROOT/scripts/security-production-audit.sh"

if grep -q '^COREBIZ_RELEASE_TAG=' "$ENV_FILE"; then
  sed -i "s/^COREBIZ_RELEASE_TAG=.*/COREBIZ_RELEASE_TAG=$SHA/" "$ENV_FILE"
else
  printf '\nCOREBIZ_RELEASE_TAG=%s\n' "$SHA" >> "$ENV_FILE"
fi

echo "[update] OK: $SHA"
