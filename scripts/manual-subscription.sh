#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${COREBIZ_ENV_FILE:-$ROOT/infrastructure/.env.production}"
COMPOSE_FILE="$ROOT/infrastructure/docker-compose.production.yml"
ACTION="${1:-}"

usage(){
  echo "usage: sudo bash scripts/manual-subscription.sh plans" >&2
  echo "       sudo bash scripts/manual-subscription.sh status TENANT_UUID" >&2
  echo "       sudo bash scripts/manual-subscription.sh record TENANT_UUID PLAN RUB_KOPECKS EXTERNAL_REFERENCE 'reason'" >&2
  exit 2
}

[[ -f "$ENV_FILE" ]] || { echo "[subscription] missing $ENV_FILE" >&2; exit 1; }
DC=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
PSQL=("${DC[@]}" exec -T postgres psql -U corebiz_owner -d corebiz -X -v ON_ERROR_STOP=1)
TENANT="${2:-}"
UUID_PATTERN='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

case "$ACTION" in
  plans)
    [[ "$#" -eq 1 ]] || usage
    "${PSQL[@]}" -c "SELECT code,name,currency,billing_mode,monthly_price_minor,seat_price_minor,min_seats,publicly_available FROM billing_plan WHERE status='ACTIVE' ORDER BY sort_order,code"
    ;;
  status)
    [[ "$#" -eq 2 && "$TENANT" =~ $UUID_PATTERN ]] || usage
    "${PSQL[@]}" -v tenant="$TENANT" -f /dev/stdin <<'SQL'
SELECT t.id,t.name,t.status AS company_status,p.code,s.status AS subscription_status,
       s.current_period_end,s.grace_until,s.provider,s.provider_reference
FROM tenant t
LEFT JOIN tenant_subscription s ON s.tenant_id=t.id
LEFT JOIN billing_plan p ON p.id=s.plan_id
WHERE t.id=:'tenant'::uuid;
SQL
    ;;
  record)
    [[ "$#" -eq 6 && "$TENANT" =~ $UUID_PATTERN ]] || usage
    [[ "$4" =~ ^[1-9][0-9]{0,17}$ ]] || usage
    "${PSQL[@]}" -qAt -v tenant="$TENANT" -v plan="$3" -v minor="$4" \
      -v reference="$5" -v actor="${SUDO_USER:-$(id -un)}" -v reason="$6" \
      -f /dev/stdin <<'SQL'
SELECT public.corebiz_record_manual_subscription_payment(
  :'tenant'::uuid, :'plan', :'reference', :'minor'::bigint, :'actor', :'reason'
);
SQL
    ;;
  *) usage ;;
esac
