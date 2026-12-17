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
if ! command -v gpg >/dev/null 2>&1; then
  echo "[backup] gpg is required for encrypted backups" >&2
  exit 1
fi

KEY_PATH="${COREBIZ_BACKUP_KEY_FILE:-/etc/corebiz/backup.key}"
if [[ ! -f "$KEY_PATH" ]]; then
  echo "[backup] missing encryption key file: $KEY_PATH" >&2
  exit 1
fi
BACKUP_KEY="$(tr -d '\r\n' < "$KEY_PATH")"
if [[ ! "$BACKUP_KEY" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "[backup] backup encryption key must be 64 hex characters" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%S.%NZ)"
SHA="$(git -c safe.directory="$ROOT" -C "$ROOT" rev-parse --short=12 HEAD 2>/dev/null || echo unknown)"
PLAIN="$BACKUP_DIR/.corebiz-${STAMP}-${SHA}.dump.partial"
TARGET="$BACKUP_DIR/corebiz-${STAMP}-${SHA}.dump.gpg"
ENC_TMP="${TARGET}.partial"
KEYFILE="$BACKUP_DIR/.backup-key-$$"

cleanup(){ rm -f "$PLAIN" "$ENC_TMP" "$KEYFILE"; }
trap cleanup EXIT

printf '%s' "$BACKUP_KEY" > "$KEYFILE"
chmod 600 "$KEYFILE"

echo "[backup] create consistent PostgreSQL dump"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres \
  pg_dump -U corebiz_owner -d corebiz --format=custom --compress=6 > "$PLAIN"

if [[ ! -s "$PLAIN" ]]; then
  echo "[backup] empty dump" >&2
  exit 1
fi

docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres \
  pg_restore --list < "$PLAIN" >/dev/null

echo "[backup] encrypt archive -> $TARGET"
gpg --batch --yes --quiet --pinentry-mode loopback \
  --passphrase-file "$KEYFILE" \
  --symmetric --cipher-algo AES256 --compress-algo none \
  --output "$ENC_TMP" "$PLAIN"

rm -f "$PLAIN"
if [[ ! -s "$ENC_TMP" ]]; then
  echo "[backup] encrypted archive is empty" >&2
  exit 1
fi

# Verify the ciphertext can be decrypted into a valid PostgreSQL archive.
gpg --batch --quiet --pinentry-mode loopback \
  --passphrase-file "$KEYFILE" --decrypt "$ENC_TMP" 2>/dev/null |
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres \
    pg_restore --list >/dev/null

mv "$ENC_TMP" "$TARGET"
(cd "$BACKUP_DIR" && sha256sum "$(basename "$TARGET")") > "$TARGET.sha256"
printf 'created_at=%s\nrelease=%s\nencrypted=gpg-aes256\n' "$STAMP" "$SHA" > "$TARGET.meta"
chmod 600 "$TARGET" "$TARGET.sha256" "$TARGET.meta"

find "$BACKUP_DIR" -type f -name 'corebiz-*' -mtime "+$RETENTION_DAYS" -delete
rm -f "$KEYFILE"
trap - EXIT
echo "[backup] OK: $TARGET"
