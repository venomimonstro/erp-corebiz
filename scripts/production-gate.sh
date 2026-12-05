#!/usr/bin/env bash
set -euo pipefail

# Full local/server production gate. It never deploys and never targets
# production. API/web targets must be LOCAL and both database URLs must point
# to explicitly disposable databases.
required=(
  COREBIZ_DISPOSABLE_DATABASE_URL
  COREBIZ_RESTORE_DATABASE_URL
  COREBIZ_SMOKE_BASE_URL
  COREBIZ_SMOKE_WEB_URL
  REDIS_URL
)
for name in "${required[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    echo "[production-gate] BLOCKED: $name is required" >&2
    exit 1
  fi
done

if [[ "${COREBIZ_CONFIRM_DISPOSABLE_DB:-}" != "YES" ]]; then
  echo "[production-gate] BLOCKED: set COREBIZ_CONFIRM_DISPOSABLE_DB=YES only for disposable DBs" >&2
  exit 1
fi

if [[ -n "${DATABASE_URL:-}" && "${DATABASE_URL}" == "${COREBIZ_DISPOSABLE_DATABASE_URL}" ]]; then
  echo "[production-gate] BLOCKED: disposable DB must differ from DATABASE_URL" >&2
  exit 1
fi

if [[ -n "${DATABASE_URL:-}" && "${DATABASE_URL}" == "${COREBIZ_RESTORE_DATABASE_URL}" ]]; then
  echo "[production-gate] BLOCKED: restore DB must differ from DATABASE_URL" >&2
  exit 1
fi

if [[ "${COREBIZ_DISPOSABLE_DATABASE_URL}" == "${COREBIZ_RESTORE_DATABASE_URL}" ]]; then
  echo "[production-gate] BLOCKED: replay DB and restore DB must be different" >&2
  exit 1
fi

for binary in psql pg_dump pg_restore node pnpm sha256sum git; do
  if ! command -v "$binary" >/dev/null 2>&1; then
    echo "[production-gate] BLOCKED: $binary is required" >&2
    exit 1
  fi
done

# Business journey smoke scripts can CREATE orders, transactions and accounts.
# A production URL must never be accepted as a disposable test target.
for smoke_var in COREBIZ_SMOKE_BASE_URL COREBIZ_SMOKE_WEB_URL; do
  smoke_url="${!smoke_var}"
  if ! node - "$smoke_url" <<'NODE'
const raw = process.argv[2];
try {
  const url = new URL(raw);
  const allowed = new Set(["localhost", "127.0.0.1", "[::1]"]);
  if (!["http:", "https:"].includes(url.protocol) ||
      !allowed.has(url.hostname) ||
      url.username || url.password) process.exit(1);
} catch {
  process.exit(1);
}
NODE
  then
    echo "[production-gate] BLOCKED: $smoke_var must point to a local loopback staging instance" >&2
    exit 1
  fi
done

EVIDENCE_DIR="${COREBIZ_RELEASE_EVIDENCE_DIR:-./artifacts/release-gate}"
mkdir -p "$EVIDENCE_DIR"
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$"
RELEASE_SHA="$(git rev-parse HEAD)"
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "[production-gate] BLOCKED: tracked source changes must be committed" >&2
  exit 1
fi
MANIFEST="$EVIDENCE_DIR/release-gate-$RUN_ID.json"
BACKUP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$BACKUP_DIR"
}
trap cleanup EXIT

PASS_STEPS=()

pass_step() {
  PASS_STEPS+=("$1")
}

write_manifest() {
  local status="$1"
  local joined=""
  local first=1
  for step in "${PASS_STEPS[@]}"; do
    if [[ "$first" -eq 0 ]]; then joined+=","; fi
    first=0
    joined+="\"$step\""
  done

  cat > "$MANIFEST" <<JSON
{
  "schemaVersion": 2,
  "commitSha": "$RELEASE_SHA",
  "runId": "$RUN_ID",
  "status": "$status",
  "generatedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "passedSteps": [$joined],
  "requiredEvidenceKinds": [
    "CORE:MIGRATIONS",
    "CORE:TYPECHECK",
    "CORE:TESTS",
    "CORE:BUILD",
    "CORE:SECURITY",
    "CORE:STABILITY",
    "CORE:PERFORMANCE",
    "CORE:RESTORE",
    "CORE:NOISY_NEIGHBOR",
    "AUTH:RUNTIME_RLS",
    "BILLING:SUBSCRIPTION_INTEGRITY",
    "API:INTEGRATION",
    "API:BUSINESS_JOURNEYS",
    "API:BROWSER_SMOKE",
    "FINANCE:RECONCILIATION",
    "ACCOUNTING:RECONCILIATION",
    "WMS:RECONCILIATION"
  ]
}
JSON
}

trap 'write_manifest "FAIL"; cleanup' ERR

echo "[production-gate] commercial controls source contracts"
node --test scripts/commercial-sprint-contract.test.mjs

echo "[production-gate] 1/13 source + disposable migration release check"
bash scripts/release-check.sh
pass_step "CORE:MIGRATIONS"
pass_step "CORE:TYPECHECK"
pass_step "CORE:TESTS"
pass_step "CORE:BUILD"
pass_step "CORE:STABILITY"

echo "[production-gate] 2/13 tenant RLS / runtime-role ownership gate"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/security_tenant_rls_gate.sql
pass_step "AUTH:RUNTIME_RLS"

echo "[production-gate] 3/13 SECURITY DEFINER grant gate"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/security_runtime_function_gate.sql

echo "[production-gate] OWNER-role integrity and RBAC escalation gate"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/security_rbac_owner_gate.sql

echo "[production-gate] commercial tenant-subscription integrity gate"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/security_subscription_integrity_gate.sql
pass_step "BILLING:SUBSCRIPTION_INTEGRITY"

echo "[production-gate] tenant lifecycle / public-worker operability gate"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/security_tenant_operability_gate.sql
pass_step "CORE:SECURITY"

echo "[production-gate] 4/13 API business journey"
node scripts/smoke-user-journey.mjs
pass_step "API:INTEGRATION"

echo "[production-gate] 5/13 owner first-day + golden vertical business journeys"
node --test scripts/owner-industry-journeys.test.mjs
echo "[production-gate] multi-role API E2E requires SEPARATE isolated Redis/API to avoid rate-limit exhaustion; NOT counted as PASS here"
node scripts/owner-17-vertical-api-e2e.mjs
node scripts/owner-business-setup-e2e.mjs
node scripts/owner-first-day-journey.mjs
node scripts/golden-business-journeys.mjs

echo "[production-gate] 6/13 100-user business contention simulation"
node scripts/simulate-100-users.mjs
pass_step "API:BUSINESS_JOURNEYS"

echo "[production-gate] 7/13 public commerce / booking diagnostics"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/public_commerce_booking_diagnostics.sql

echo "[production-gate] commerce carrier/checkout/payment incident blocker"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/merchant-incident-gate.sql

echo "[production-gate] workflow worker lease recovery blocker"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/worker-outbox-release-gate.sql

echo "[production-gate] rollback-only workflow crash/recovery drill"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/workflow-lease-recovery-drill.sql

echo "[production-gate] 8/13 Finance / bank / Accounting reconciliation"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/finance_bank_reconciliation_diagnostic.sql
pass_step "FINANCE:RECONCILIATION"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/accounting_period_audit_reconcile.sql
pass_step "ACCOUNTING:RECONCILIATION"

echo "[production-gate] 9/13 WMS / 3PL reconciliation"
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/wms_3pl_reconcile.sql
psql "${COREBIZ_DISPOSABLE_DATABASE_URL}" -X -q -v ON_ERROR_STOP=1 \
  -f scripts/finance_3pl_reconcile.sql
pass_step "WMS:RECONCILIATION"

echo "[production-gate] 10/13 browser journey"
node scripts/smoke-browser-journey.mjs
node scripts/service-desk-browser-journey.mjs
pass_step "API:BROWSER_SMOKE"

echo "[production-gate] 11/13 backup -> restore drill"
DATABASE_URL="${COREBIZ_DISPOSABLE_DATABASE_URL}" \
  BACKUP_DIR="$BACKUP_DIR" \
  bash scripts/backup-postgres.sh

BACKUP_FILE="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'corebiz-*.dump' | sort | tail -n 1)"
if [[ -z "$BACKUP_FILE" || ! -f "$BACKUP_FILE" ]]; then
  echo "[production-gate] BLOCKED: backup file was not produced" >&2
  exit 1
fi

DATABASE_URL="${COREBIZ_RESTORE_DATABASE_URL}" \
  BACKUP_FILE="$BACKUP_FILE" \
  ALLOW_RESTORE=1 \
  bash scripts/restore-postgres.sh

RESTORED_MIGRATIONS="$(psql "${COREBIZ_RESTORE_DATABASE_URL}" -X -q -t -A -v ON_ERROR_STOP=1 \
  -c "SELECT count(*) FROM schema_migration;")"
if [[ -z "$RESTORED_MIGRATIONS" || "$RESTORED_MIGRATIONS" -le 0 ]]; then
  echo "[production-gate] BLOCKED: restored DB has no schema_migrations" >&2
  exit 1
fi

for relation in schema_migration tenant; do
  source_count="$(psql "$COREBIZ_DISPOSABLE_DATABASE_URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM $relation;")"
  restored_count="$(psql "$COREBIZ_RESTORE_DATABASE_URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM $relation;")"
  if [[ "$source_count" != "$restored_count" ]]; then
    echo "[production-gate] FAIL: restored $relation count differs from source" >&2
    false
  fi
done
for gate in security_tenant_rls_gate.sql security_runtime_function_gate.sql security_subscription_integrity_gate.sql; do
  psql "$COREBIZ_RESTORE_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -f "scripts/$gate"
done
pass_step "CORE:RESTORE"

echo "[production-gate] 12/13 noisy-neighbor / runtime pressure gate"
pnpm --filter @corebiz/api exec tsx src/scripts/noisy-neighbor-gate.ts
pass_step "CORE:NOISY_NEIGHBOR"

# A semaphore test is NOT evidence of application response-time SLO.
# Pre-seed 1000 independent disposable sessions; never use production cookies.
if [[ -z "${COREBIZ_LOAD_SESSIONS_FILE:-}" ]]; then
  echo "[production-gate] BLOCKED: COREBIZ_LOAD_SESSIONS_FILE is required for real performance evidence" >&2
  exit 1
fi
echo "[production-gate] 1000 authenticated-session performance gate"
COREBIZ_LOAD_BASE_URL="${COREBIZ_SMOKE_BASE_URL}" \
  node scripts/load-1000-sessions.mjs
pass_step "CORE:PERFORMANCE"

echo "[production-gate] 13/13 release-readiness structural diagnostics"
echo "[production-gate] NOTE: tenant-specific readiness diagnostics must be run with app.tenant_id set for each pilot tenant."

if [[ "$(git rev-parse HEAD)" != "$RELEASE_SHA" || -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "[production-gate] FAIL: source changed during acceptance" >&2
  false
fi
write_manifest "PASS"
trap - ERR

echo "[production-gate] PASS: disposable migration, runtime RLS, API/browser journeys, reconciliation, restore and noisy-neighbor gates completed."
echo "[production-gate] evidence manifest: $MANIFEST"
echo "[production-gate] This command does not deploy. Production rollout still requires immutable evidence recording and owner approval."
