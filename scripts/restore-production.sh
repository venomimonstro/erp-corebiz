#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${COREBIZ_ENV_FILE:-$ROOT/infrastructure/.env.production}"
COMPOSE_FILE="$ROOT/infrastructure/docker-compose.production.yml"
DUMP="${1:-}"

if [[ -z "$DUMP" || ! -f "$DUMP" ]]; then
  echo "usage: COREBIZ_CONFIRM_RESTORE=YES bash scripts/restore-production.sh /path/corebiz.dump.gpg" >&2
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
if ! command -v gpg >/dev/null 2>&1; then
  echo "[restore] gpg is required" >&2
  exit 1
fi
if [[ -f "$DUMP.sha256" ]]; then
  (cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256")
fi

KEY_PATH="${COREBIZ_BACKUP_KEY_FILE:-/etc/corebiz/backup.key}"
if [[ ! -f "$KEY_PATH" ]]; then
  echo "[restore] missing encryption key file: $KEY_PATH" >&2
  exit 1
fi
BACKUP_KEY="$(tr -d '\r\n' < "$KEY_PATH")"
if [[ ! "$BACKUP_KEY" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "[restore] invalid backup encryption key" >&2
  exit 1
fi

WORKDIR="$(mktemp -d)"
PLAIN="$WORKDIR/corebiz.dump"
KEYFILE="$WORKDIR/key"
cleanup(){ rm -rf "$WORKDIR"; }
trap cleanup EXIT
printf '%s' "$BACKUP_KEY" > "$KEYFILE"
chmod 600 "$KEYFILE"

echo "[restore] decrypt archive"
gpg --batch --quiet --pinentry-mode loopback \
  --passphrase-file "$KEYFILE" --decrypt "$DUMP" > "$PLAIN"
if [[ ! -s "$PLAIN" ]]; then
  echo "[restore] decrypted archive is empty" >&2
  exit 1
fi

DC=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
"${DC[@]}" up -d --wait --wait-timeout 120 postgres redis

echo "[restore] verify archive"
archive_list="$WORKDIR/archive.list"
"${DC[@]}" exec -T postgres pg_restore --list < "$PLAIN" > "$archive_list"
if ! grep -Eq '^;[[:space:]]+dbname: corebiz$' "$archive_list"; then
  echo "[restore] archive database must be named corebiz" >&2
  exit 1
fi

echo "[restore] stop application traffic"
"${DC[@]}" stop caddy web worker api

echo "[restore] replace database content"
"${DC[@]}" exec -T postgres pg_restore \
  -U corebiz_owner -d postgres \
  --clean --if-exists --create --exit-on-error < "$PLAIN"

echo "[restore] migrate restored schema to current source"
"${DC[@]}" run --rm migrate

echo "[restore] security gates"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_tenant_rls_gate.sql"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_runtime_function_gate.sql"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_tenant_operability_gate.sql"

"${DC[@]}" up -d --wait --wait-timeout 240 api worker web caddy
echo "[restore] restore completed; run health and business reconciliation checks"
