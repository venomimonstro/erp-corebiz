#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${COREBIZ_ENV_FILE:-$ROOT/infrastructure/.env.production}"
COMPOSE_FILE="$ROOT/infrastructure/docker-compose.production.yml"
BACKUP_DIR="${COREBIZ_BACKUP_DIR:-/var/backups/corebiz}"
RETENTION_DAYS="${COREBIZ_BACKUP_RETENTION_DAYS:-14}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "[backup] missing $ENV_FILE" >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "[backup] Docker Compose v2 is required" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SHA="$(git -C "$ROOT" rev-parse --short=12 HEAD 2>/dev/null || echo unknown)"
TARGET="$BACKUP_DIR/corebiz-${STAMP}-${SHA}.dump"
TMP="${TARGET}.partial"

cleanup(){ rm -f "$TMP"; }
trap cleanup EXIT

echo "[backup] PostgreSQL consistent dump -> $TARGET"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres \
  pg_dump -U corebiz_owner -d corebiz --format=custom --compress=6 > "$TMP"

if [[ ! -s "$TMP" ]]; then
  echo "[backup] empty dump" >&2
  exit 1
fi

docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres \
  pg_restore --list < "$TMP" >/dev/null

mv "$TMP" "$TARGET"
sha256sum "$TARGET" > "$TARGET.sha256"
printf 'created_at=%s\nrelease=%s\n' "$STAMP" "$SHA" > "$TARGET.meta"
chmod 600 "$TARGET" "$TARGET.sha256" "$TARGET.meta"

find "$BACKUP_DIR" -type f -name 'corebiz-*' -mtime "+$RETENTION_DAYS" -delete
trap - EXIT
echo "[backup] OK: $TARGET"
