#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/infrastructure/.env.production"
COMPOSE_FILE="$ROOT/infrastructure/docker-compose.production.yml"
KEY_FILE=/etc/corebiz/backup.key

if [[ "${EUID}" -ne 0 ]]; then
  echo "[install] run as root: sudo bash scripts/install-server.sh" >&2
  exit 1
fi

need_cmd(){ command -v "$1" >/dev/null 2>&1; }
prompt_value(){
  local var_name="$1" label="$2" secret="${3:-false}" current
  current="${!var_name:-}"
  if [[ -n "$current" ]]; then
    printf -v "$var_name" '%s' "$current"
    return
  fi
  if [[ ! -t 0 ]]; then
    echo "[install] missing environment variable $var_name in non-interactive mode" >&2
    exit 1
  fi
  if [[ "$secret" == "true" ]]; then
    read -r -s -p "$label: " current; echo
  else
    read -r -p "$label: " current
  fi
  printf -v "$var_name" '%s' "$current"
}
random_hex(){ openssl rand -hex "$1"; }
random_b64(){ openssl rand -base64 "$1" | tr -d '\n'; }

install_runtime(){
  if need_cmd docker && docker compose version >/dev/null 2>&1; then
    return
  fi
  if ! need_cmd apt-get; then
    echo "[install] automatic Docker installation supports Debian/Ubuntu only" >&2
    exit 1
  fi
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y ca-certificates curl git openssl gnupg unattended-upgrades docker.io
  if ! apt-get install -y docker-compose-v2; then
    apt-get install -y docker-compose-plugin || apt-get install -y docker-compose
  fi
  systemctl enable --now docker
  if ! docker compose version >/dev/null 2>&1; then
    echo "[install] Docker Compose v2 is required; install the Compose plugin and rerun" >&2
    exit 1
  fi
}

install_runtime
if ! need_cmd gpg; then
  if need_cmd apt-get; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y gnupg
  else
    echo "[install] gpg is required for encrypted backups" >&2
    exit 1
  fi
fi
if need_cmd apt-get; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get install -y unattended-upgrades >/dev/null
  systemctl enable --now unattended-upgrades.service >/dev/null 2>&1 || true
fi
for c in git openssl curl gpg flock; do
  if ! need_cmd "$c"; then
    echo "[install] required command missing: $c" >&2
    exit 1
  fi
done

if [[ ! -d "$ROOT/.git" ]]; then
  echo "[install] run this installer from a git checkout of erp-corebiz" >&2
  exit 1
fi

write_initial_config(){
  prompt_value COREBIZ_DOMAIN "Public domain (DNS A/AAAA must point to this server)"
  prompt_value COREBIZ_TLS_EMAIL "Email for Let's Encrypt"
  prompt_value COREBIZ_EMAIL_SENDER "Verified transactional sender email"
  prompt_value COREBIZ_UNISENDER_GO_KEY "Unisender Go API key" true
  COREBIZ_SAAS_BILLING_ENABLED="${COREBIZ_SAAS_BILLING_ENABLED:-false}"
  if [[ "$COREBIZ_SAAS_BILLING_ENABLED" != "true" && "$COREBIZ_SAAS_BILLING_ENABLED" != "false" ]]; then
    echo "[install] COREBIZ_SAAS_BILLING_ENABLED must be true or false" >&2
    exit 1
  fi
  if [[ "$COREBIZ_SAAS_BILLING_ENABLED" == "true" ]]; then
    prompt_value COREBIZ_SAAS_YOOKASSA_SHOP_ID "YooKassa shopId"
    prompt_value COREBIZ_SAAS_YOOKASSA_SECRET "YooKassa secret key" true
    prompt_value COREBIZ_SAAS_FISCAL_VAT_CODE "YooKassa receipt VAT code (1..12)"
    if [[ -z "${COREBIZ_SAAS_TAX_SYSTEM_CODE:-}" && -t 0 ]]; then
      read -r -p "YooKassa tax system code (1..6, blank if not required): " COREBIZ_SAAS_TAX_SYSTEM_CODE
    fi
  else
    COREBIZ_SAAS_YOOKASSA_SHOP_ID=
    COREBIZ_SAAS_YOOKASSA_SECRET=
    COREBIZ_SAAS_FISCAL_VAT_CODE=
    COREBIZ_SAAS_TAX_SYSTEM_CODE=
  fi
  COREBIZ_SAAS_TAX_SYSTEM_CODE="${COREBIZ_SAAS_TAX_SYSTEM_CODE:-}"

  COREBIZ_DOMAIN="${COREBIZ_DOMAIN#https://}"
  COREBIZ_DOMAIN="${COREBIZ_DOMAIN#http://}"
  COREBIZ_DOMAIN="${COREBIZ_DOMAIN%/}"

  if [[ ! "$COREBIZ_DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || [[ "$COREBIZ_DOMAIN" != *.* ]]; then
    echo "[install] invalid domain" >&2
    exit 1
  fi
  if [[ ! "$COREBIZ_TLS_EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
    echo "[install] invalid TLS email" >&2
    exit 1
  fi
  if [[ ! "$COREBIZ_EMAIL_SENDER" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
    echo "[install] invalid sender email" >&2
    exit 1
  fi
  if [[ "$COREBIZ_SAAS_BILLING_ENABLED" == "true" ]]; then
    if [[ ! "$COREBIZ_SAAS_YOOKASSA_SHOP_ID" =~ ^[0-9]{3,30}$ ]]; then
      echo "[install] invalid YooKassa shopId" >&2
      exit 1
    fi
    if [[ "${#COREBIZ_SAAS_YOOKASSA_SECRET}" -lt 8 ]]; then
      echo "[install] YooKassa secret is too short" >&2
      exit 1
    fi
    if [[ ! "$COREBIZ_SAAS_FISCAL_VAT_CODE" =~ ^([1-9]|1[0-2])$ ]]; then
      echo "[install] YooKassa VAT code must be 1..12" >&2
      exit 1
    fi
    if [[ -n "$COREBIZ_SAAS_TAX_SYSTEM_CODE" &&
          ! "$COREBIZ_SAAS_TAX_SYSTEM_CODE" =~ ^[1-6]$ ]]; then
      echo "[install] YooKassa tax system code must be blank or 1..6" >&2
      exit 1
    fi
  fi
  local safe_token safe_email name
  safe_token='^[A-Za-z0-9._+/=-]+$'
  safe_email='^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$'
  if [[ ! "$COREBIZ_TLS_EMAIL" =~ $safe_email || ! "$COREBIZ_EMAIL_SENDER" =~ $safe_email ||
        ! "$COREBIZ_UNISENDER_GO_KEY" =~ $safe_token || "${#COREBIZ_UNISENDER_GO_KEY}" -lt 16 ||
        ( -n "$COREBIZ_SAAS_YOOKASSA_SECRET" && ! "$COREBIZ_SAAS_YOOKASSA_SECRET" =~ $safe_token ) ]]; then
    echo "[install] invalid characters in provider configuration" >&2
    exit 1
  fi

  COREBIZ_DB_OWNER_PASSWORD="${COREBIZ_DB_OWNER_PASSWORD:-$(random_hex 24)}"
  COREBIZ_APP_DB_PASSWORD="${COREBIZ_APP_DB_PASSWORD:-$(random_hex 24)}"
  COREBIZ_REDIS_PASSWORD="${COREBIZ_REDIS_PASSWORD:-$(random_hex 24)}"
  SESSION_SECRET="${SESSION_SECRET:-$(random_b64 48)}"
  COREBIZ_MFA_ENCRYPTION_KEY="${COREBIZ_MFA_ENCRYPTION_KEY:-$(random_b64 32)}"
  CHANNEL_ENCRYPTION_KEY="${CHANNEL_ENCRYPTION_KEY:-$(random_b64 48)}"
  COREBIZ_UNISENDER_WEBHOOK_AUTH="${COREBIZ_UNISENDER_WEBHOOK_AUTH:-$(random_hex 32)}"
  COREBIZ_PAYMENT_ENCRYPTION_KEY="${COREBIZ_PAYMENT_ENCRYPTION_KEY:-$(random_hex 32)}"
  COREBIZ_BACKUP_ENCRYPTION_KEY="${COREBIZ_BACKUP_ENCRYPTION_KEY:-$(random_hex 32)}"
  for name in COREBIZ_DB_OWNER_PASSWORD COREBIZ_APP_DB_PASSWORD COREBIZ_REDIS_PASSWORD; do
    if [[ ! "${!name}" =~ ^[A-Za-z0-9_~-]{24,128}$ ]]; then
      echo "[install] $name must contain 24..128 URL-safe characters" >&2
      exit 1
    fi
  done
  for name in SESSION_SECRET COREBIZ_MFA_ENCRYPTION_KEY CHANNEL_ENCRYPTION_KEY COREBIZ_UNISENDER_WEBHOOK_AUTH; do
    if [[ ! "${!name}" =~ $safe_token ]]; then
      echo "[install] invalid characters in $name" >&2
      exit 1
    fi
  done
  for name in COREBIZ_PAYMENT_ENCRYPTION_KEY COREBIZ_BACKUP_ENCRYPTION_KEY; do
    if [[ ! "${!name}" =~ ^[0-9a-fA-F]{64}$ ]]; then
      echo "[install] $name must contain 64 hex characters" >&2
      exit 1
    fi
  done
  COREBIZ_RELEASE_TAG="$(git -c safe.directory="$ROOT" -C "$ROOT" rev-parse --short=12 HEAD)"

  if [[ ! -e "$KEY_FILE" ]]; then
    (set -o noclobber; printf '%s\n' "$COREBIZ_BACKUP_ENCRYPTION_KEY" > "$KEY_FILE")
  fi
  config_tmp="$(mktemp "$ENV_FILE.XXXXXX")"
  trap 'rm -f "$config_tmp"' EXIT
  cat > "$config_tmp" <<ENV
COREBIZ_DOMAIN=$COREBIZ_DOMAIN
COREBIZ_TLS_EMAIL=$COREBIZ_TLS_EMAIL
COREBIZ_RELEASE_TAG=$COREBIZ_RELEASE_TAG
COREBIZ_DB_OWNER_PASSWORD=$COREBIZ_DB_OWNER_PASSWORD
COREBIZ_APP_DB_PASSWORD=$COREBIZ_APP_DB_PASSWORD
COREBIZ_REDIS_PASSWORD=$COREBIZ_REDIS_PASSWORD
SESSION_SECRET=$SESSION_SECRET
COREBIZ_MFA_ENCRYPTION_KEY=$COREBIZ_MFA_ENCRYPTION_KEY
CHANNEL_ENCRYPTION_KEY=$CHANNEL_ENCRYPTION_KEY
COREBIZ_UNISENDER_GO_KEY=$COREBIZ_UNISENDER_GO_KEY
COREBIZ_EMAIL_SENDER=$COREBIZ_EMAIL_SENDER
COREBIZ_UNISENDER_WEBHOOK_AUTH=$COREBIZ_UNISENDER_WEBHOOK_AUTH
COREBIZ_SAAS_BILLING_ENABLED=$COREBIZ_SAAS_BILLING_ENABLED
COREBIZ_SAAS_YOOKASSA_SHOP_ID=$COREBIZ_SAAS_YOOKASSA_SHOP_ID
COREBIZ_SAAS_YOOKASSA_SECRET=$COREBIZ_SAAS_YOOKASSA_SECRET
COREBIZ_SAAS_FISCAL_VAT_CODE=$COREBIZ_SAAS_FISCAL_VAT_CODE
COREBIZ_SAAS_TAX_SYSTEM_CODE=$COREBIZ_SAAS_TAX_SYSTEM_CODE
COREBIZ_PAYMENT_ENCRYPTION_KEY=$COREBIZ_PAYMENT_ENCRYPTION_KEY
COREBIZ_SUPPORT_ATTACHMENTS_ENABLED=false
COREBIZ_STORAGE_ENDPOINT=
COREBIZ_STORAGE_BUCKET=
COREBIZ_STORAGE_REGION=us-east-1
COREBIZ_STORAGE_ACCESS_KEY=
COREBIZ_STORAGE_SECRET_KEY=
COREBIZ_FILE_SCAN_URL=
COREBIZ_FILE_SCAN_TOKEN=
ENV
  mv -T "$config_tmp" "$ENV_FILE"
  trap - EXIT
}

install -d -m 700 /etc/corebiz
exec 9>/etc/corebiz/install.lock
flock -n 9 || { echo "[install] installation is already running" >&2; exit 1; }

if [[ ! -e "$ENV_FILE" ]]; then
  write_initial_config
else
  echo "[install] reuse $ENV_FILE and the existing backup key"
fi
for file in "$ENV_FILE" "$KEY_FILE"; do
  if [[ ! -f "$file" || -L "$file" || "$(stat -c '%u:%a' "$file")" != "0:600" ]]; then
    echo "[install] expected a root-owned regular file with mode 600: $file" >&2
    exit 1
  fi
done
COREBIZ_DOMAIN="$(sed -n 's/^COREBIZ_DOMAIN=//p' "$ENV_FILE")"
COREBIZ_APP_DB_PASSWORD="$(sed -n 's/^COREBIZ_APP_DB_PASSWORD=//p' "$ENV_FILE")"
if [[ ! "$COREBIZ_DOMAIN" =~ ^[A-Za-z0-9.-]+$ || "$COREBIZ_DOMAIN" != *.* ||
      ! "$COREBIZ_APP_DB_PASSWORD" =~ ^[A-Za-z0-9_~-]{24,128}$ ]]; then
  echo "[install] invalid domain or app database password in $ENV_FILE" >&2
  exit 1
fi

while IFS='=' read -r name _; do
  if [[ "$name" =~ ^[A-Z_][A-Z0-9_]*$ ]]; then
    export -n "$name"
  fi
done < "$ENV_FILE"
DC=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")

echo "[install] build application image"
"${DC[@]}" build migrate

echo "[install] start private data services"
"${DC[@]}" up -d --wait --wait-timeout 120 postgres redis

echo "[install] provision non-owner runtime database role"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='corebiz_app') THEN
    CREATE ROLE corebiz_app
      LOGIN
      PASSWORD '$COREBIZ_APP_DB_PASSWORD'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ELSE
    ALTER ROLE corebiz_app
      WITH LOGIN PASSWORD '$COREBIZ_APP_DB_PASSWORD'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
\$\$;
SQL

echo "[install] apply immutable application migrations"
"${DC[@]}" run --rm migrate

echo "[install] security gates"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_tenant_rls_gate.sql"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_runtime_function_gate.sql"
"${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -v ON_ERROR_STOP=1 < "$ROOT/scripts/security_tenant_operability_gate.sql"

echo "[install] start API, worker, web and HTTPS edge"
"${DC[@]}" up -d api worker web caddy

echo "[install] wait for public readiness"
ready=0
for _ in $(seq 1 40); do
  if curl --fail --silent --show-error --max-time 8 --noproxy "$COREBIZ_DOMAIN" --resolve "$COREBIZ_DOMAIN:443:127.0.0.1" "https://$COREBIZ_DOMAIN/api/v1/health/ready" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 3
done
if [[ "$ready" -ne 1 ]]; then
  echo "[install] public healthcheck failed. Verify DNS/80/443 and inspect:" >&2
  echo "  docker compose --env-file $ENV_FILE -f $COMPOSE_FILE ps" >&2
  echo "  docker compose --env-file $ENV_FILE -f $COMPOSE_FILE logs --tail=200 api web caddy" >&2
  exit 1
fi

install -d -m 700 /var/backups/corebiz
cat > /etc/systemd/system/corebiz-backup.service <<UNIT
[Unit]
Description=CoreBiz PostgreSQL backup
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory="$ROOT"
ExecStart=/bin/bash "$ROOT/scripts/backup-production.sh"
Environment="COREBIZ_ENV_FILE=$ENV_FILE"
Environment=COREBIZ_BACKUP_DIR=/var/backups/corebiz
UNIT

cat > /etc/systemd/system/corebiz-backup.timer <<UNIT
[Unit]
Description=Daily CoreBiz backup

[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true
RandomizedDelaySec=900

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now corebiz-backup.timer

echo "[install] post-deploy security audit"
COREBIZ_ENV_FILE="$ENV_FILE" /bin/bash "$ROOT/scripts/security-production-audit.sh"

echo "[install] OK"
echo "[install] URL: https://$COREBIZ_DOMAIN"
echo "[install] app secrets: $ENV_FILE (mode 600)"
echo "[install] backup key: /etc/corebiz/backup.key (root-only; keep an offline copy)"
echo "[install] daily encrypted backups: /var/backups/corebiz"
echo "[install] configure Unisender webhook auth from COREBIZ_UNISENDER_WEBHOOK_AUTH in the env file"
