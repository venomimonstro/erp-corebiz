import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root=resolve(import.meta.dirname,"..");
const source=(path)=>readFile(resolve(root,path),"utf8");

test("collaboration schema is tenant isolated and versioned",async()=>{
  const migration=await source("infrastructure/postgres/269_project_collaboration_boards.sql");
  for(const table of [
    "project_board","project_board_column","project_board_card",
    "task_checklist","task_checklist_item","task_comment",
    "task_label","task_label_link","task_dependency",
    "project_whiteboard","project_whiteboard_element"
  ]){
    assert.match(migration,new RegExp("CREATE TABLE "+table+"\\b"),table+" missing");
    assert.match(migration,new RegExp("ALTER TABLE "+table+" ENABLE ROW LEVEL SECURITY"),table+" RLS missing");
  }
  assert.match(migration,/version integer NOT NULL DEFAULT 1/);
  assert.match(migration,/CHECK\(kind IN \('STICKY','TEXT','RECT','ELLIPSE','ARROW','FRAME'\)\)/);
  assert.match(migration,/GRANT SELECT,INSERT,UPDATE ON/);
  assert.doesNotMatch(migration,/GRANT[^;]*BYPASSRLS/i);
});

test("kanban columns synchronize the canonical task state",async()=>{
  const migration=await source("infrastructure/postgres/272_project_board_state_semantics.sql");
  const service=await source("apps/api/src/modules/business/collaboration/collaboration.service.ts");
  assert.match(migration,/ADD COLUMN IF NOT EXISTS task_state/);
  assert.match(migration,/WHEN name='Готово' THEN 'DONE'/);
  assert.match(service,/task_state/);
  assert.match(service,/SET state=\$3/);
  assert.match(service,/completed_at=CASE WHEN \$3='DONE'/);
});

test("collaboration service enforces scoped authorization and concurrency",async()=>{
  const service=await source("apps/api/src/modules/business/collaboration/collaboration.service.ts");
  assert.match(service,/AuthorizationService/);
  assert.match(service,/resolveScope\(context,permission\)/);
  assert.match(service,/membershipIdsForScope\(context,scope\)/);
  assert.match(service,/responsible_membership_id=ANY/);
  assert.match(service,/wip_limit/);
  assert.match(service,/version=version\+1/);
  assert.match(service,/Карточка уже была изменена другим пользователем/);
  assert.match(service,/Лимит 5000 элементов на доске/);
  assert.match(service,/Недопустимое поле элемента/);
  assert.match(service,/\["text","fill","stroke"\]/);
  assert.match(service,/JSON\.stringify\(record\)/);
  assert.match(service,/encoded\.length>20000/);
});

test("collaboration routes remain permission protected",async()=>{
  const controller=await source("apps/api/src/modules/business/collaboration/collaboration.controller.ts");
  assert.match(controller,/@Controller\("collaboration"\)/);
  assert.match(controller,/@RequirePermission\("tasks\.read"\)/);
  assert.match(controller,/@RequirePermission\("tasks\.write"\)/);
  assert.match(controller,/@RequirePermission\("projects\.read"\)/);
  assert.match(controller,/@RequirePermission\("projects\.write"\)/);
  assert.doesNotMatch(controller,/@Public\(\)/);
});

test("client exposes task boards and brainstorming whiteboards",async()=>{
  const taskBoard=await source("apps/web/app/app/boards/page.tsx");
  const whiteboard=await source("apps/web/app/app/whiteboards/page.tsx");
  const sidebar=await source("apps/web/components/app-sidebar.tsx");
  assert.match(taskBoard,/collaboration\/task-boards/);
  assert.match(taskBoard,/draggable/);
  assert.match(taskBoard,/checklist/);
  assert.match(taskBoard,/comments/);
  assert.match(taskBoard,/TIMELINE/);
  assert.match(taskBoard,/LIST/);
  assert.match(taskBoard,/startLocal/);
  assert.match(whiteboard,/collaboration\/whiteboards/);
  assert.match(whiteboard,/STICKY/);
  assert.match(whiteboard,/ARROW/);
  assert.match(whiteboard,/FRAME/);
  assert.match(whiteboard,/setInterval/);
  assert.match(whiteboard,/changes\?since=/);
  assert.match(sidebar,/\/app\/boards/);
  assert.match(sidebar,/\/app\/whiteboards/);
});

test("production deployment separates schema owner from runtime and hides data services",async()=>{
  const compose=await source("infrastructure/docker-compose.production.yml");
  const dockerfile=await source("Dockerfile");
  assert.match(compose,/DATABASE_URL: postgresql:\/\/corebiz_app:/);
  assert.match(compose,/MIGRATION_DATABASE_URL: postgresql:\/\/corebiz_owner:/);
  assert.match(compose,/backend:\n\s+internal: true/);
  const postgresBlock=compose.slice(compose.indexOf("  postgres:"),compose.indexOf("\n  redis:"));
  const redisBlock=compose.slice(compose.indexOf("  redis:"),compose.indexOf("\n  migrate:"));
  assert.doesNotMatch(postgresBlock,/\n\s+ports:/);
  assert.doesNotMatch(redisBlock,/\n\s+ports:/);
  assert.match(compose,/no-new-privileges:true/);
  assert.match(compose,/NEXT_PUBLIC_APP_HOST: \$\{COREBIZ_DOMAIN\}/);
  assert.match(dockerfile,/USER corebiz/);
});

test("server installer fails closed around database security and health",async()=>{
  const installer=await source("scripts/install-server.sh");
  assert.match(installer,/NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
  assert.match(installer,/security_tenant_rls_gate\.sql/);
  assert.match(installer,/security_runtime_function_gate\.sql/);
  assert.match(installer,/security_tenant_operability_gate\.sql/);
  assert.match(installer,/https:\/\/\$COREBIZ_DOMAIN\/api\/v1\/health\/ready/);
  assert.match(installer,/corebiz-backup\.timer/);
  assert.match(installer,/umask 077/);
  assert.match(installer,/stat -c '%u:%a'/);
});

test("browser mutation and web response hardening remain enabled",async()=>{
  const origin=await source("apps/api/src/modules/platform/auth/browser-origin.guard.ts");
  const next=await source("apps/web/next.config.ts");
  assert.match(origin,/sec-fetch-site/);
  assert.match(origin,/same-origin/);
  assert.match(origin,/origin !== env\.webOrigin/);
  assert.match(next,/poweredByHeader: false/);
  assert.match(next,/Content-Security-Policy/);
  assert.match(next,/frame-ancestors 'none'/);
  assert.match(next,/X-Content-Type-Options/);
});


test("authentication bounds abandoned sessions and weak new passwords",async()=>{
  const auth=await source("apps/api/src/modules/platform/auth/auth.service.ts");
  const idle=await source("infrastructure/postgres/274_session_idle_expiry.sql");
  const signup=await source("apps/web/app/signup/page.tsx");
  assert.match(auth,/password\.length < 12/);
  assert.match(auth,/new Set\(password\)\.size < 4/);
  assert.match(auth,/OFFSET 9/);
  assert.match(idle,/interval '14 days'/);
  assert.match(idle,/REVOKE ALL ON FUNCTION public\.corebiz_auth_resolve_session_v2\(text\) FROM PUBLIC/);
  assert.match(signup,/minLength=\{12\}/);
});

test("whiteboard incremental sync is bounded and cursor based",async()=>{
  const service=await source("apps/api/src/modules/business/collaboration/collaboration.service.ts");
  const controller=await source("apps/api/src/modules/business/collaboration/collaboration.controller.ts");
  assert.match(service,/async whiteboardChanges/);
  assert.match(service,/updated_at>\$3 AND updated_at<=\$4/);
  assert.match(service,/LIMIT 5000/);
  assert.match(service,/Cursor устарел/);
  assert.match(controller,/@Get\("whiteboards\/:boardId\/changes"\)/);
  assert.match(controller,/@ApiCost\("HEAVY"\)/);
  assert.match(controller,/@ApiCost\("SEARCH"\)/);
});

test("SaaS checkout snapshots per-seat pricing and fiscal setup",async()=>{
  const migration=await source("infrastructure/postgres/275_per_seat_saas_billing.sql");
  const pay=await source("apps/api/src/modules/platform/payments/commerce-payments.service.ts");
  const billing=await source("apps/api/src/modules/platform/billing/billing.service.ts");
  const web=await source("apps/web/app/app/settings/billing/page.tsx");
  const landing=await source("apps/web/app/page.tsx");
  const env=await source("apps/api/src/infrastructure/config/env.ts");
  assert.match(migration,/billing_mode/);
  assert.match(migration,/seat_price_minor=15000/);
  assert.match(migration,/seat_count integer/);
  const publicPlan=await source("infrastructure/postgres/276_public_corebiz_plan.sql");
  const publication=await source("infrastructure/postgres/277_plan_publication_fail_closed.sql");
  assert.match(publicPlan,/publicly_available/);
  assert.match(publicPlan,/entitlement_value=to_jsonb\(ARRAY\['\*'\]::text\[\]\)/);
  assert.match(publicPlan,/max_branches/);
  assert.match(publication,/ALTER COLUMN publicly_available SET DEFAULT false/);
  assert.match(pay,/publicly_available=true OR id=\$2::uuid/);
  assert.match(pay,/activeSeats/);
  assert.match(pay,/seat_count,unit_price_minor/);
  assert.match(pay,/snapshotMatches/);
  assert.match(billing,/checkoutAmountMinor/);
  assert.match(billing,/publicly_available=true/);
  assert.match(web,/seatPriceMinor/);
  assert.match(web,/checkoutAmountMinor/);
  assert.match(landing,/150 ₽ \/ активный пользователь \/ месяц/);
  assert.match(env,/COREBIZ_SAAS_FISCAL_ENABLED/);
  assert.match(env,/COREBIZ_SAAS_FISCAL_VAT_CODE/);
});

test("production backups are encrypted with a key outside application env",async()=>{
  const backup=await source("scripts/backup-production.sh");
  const restore=await source("scripts/restore-production.sh");
  const installer=await source("scripts/install-server.sh");
  assert.match(backup,/\/etc\/corebiz\/backup\.key/);
  assert.match(backup,/--symmetric --cipher-algo AES256/);
  assert.match(backup,/pg_restore --list/);
  assert.match(restore,/--decrypt/);
  assert.match(installer,/\/etc\/corebiz\/backup\.key/);
  assert.match(installer,/stat -c '%u:%a'/);
  assert.doesNotMatch(installer,/^COREBIZ_BACKUP_ENCRYPTION_KEY=/m);
});

test("ordinary JSON bodies are bounded and migration gets explicit larger parser",async()=>{
  const main=await source("apps/api/src/main.ts");
  assert.match(main,/regularJson=json\(\{limit:"2mb"/);
  assert.match(main,/migrationJson=json\(\{limit:"22mb"/);
  assert.match(main,/path==="\/api\/v1\/migration\/ingest"/);
  assert.match(main,/urlencoded\(\{ extended: false, limit: "256kb" \}\)/);
});

test("post-deploy audit verifies real container and network boundaries",async()=>{
  const audit=await source("scripts/security-production-audit.sh");
  const installer=await source("scripts/install-server.sh");
  const updater=await source("scripts/update-production.sh");
  assert.match(audit,/PostgreSQL is published to host/);
  assert.match(audit,/ReadonlyRootfs/);
  assert.match(audit,/HostConfig\.Privileged/);
  assert.match(audit,/security_tenant_rls_gate\.sql/);
  assert.match(audit,/strict-transport-security/);
  assert.match(installer,/security-production-audit\.sh/);
  assert.match(updater,/security-production-audit\.sh/);
});


test("platform operator provisioning is offline, MFA-gated and audited",async()=>{
  const migration=await source("infrastructure/postgres/278_platform_operator_offline_audit.sql");
  const script=await source("scripts/platform-operator.sh");
  assert.match(migration,/CREATE TABLE platform_operator_audit/);
  assert.match(migration,/REVOKE ALL ON platform_operator_audit FROM PUBLIC/);
  assert.match(script,/email_verified_at IS NOT NULL/);
  assert.match(script,/user_mfa m/);
  assert.match(script,/m\.status='ACTIVE'/);
  assert.match(script,/INSERT INTO platform_operator_audit/);
  assert.match(script,/UPDATE user_session/);
  assert.doesNotMatch(script,/CREATE USER|password=.*admin/i);
});


test("every project receives a collaboration board automatically",async()=>{
  const migration=await source("infrastructure/postgres/279_project_board_autocreate.sql");
  assert.match(migration,/CREATE TRIGGER work_project_seed_collaboration_board/);
  assert.match(migration,/AFTER INSERT ON work_project/);
  assert.match(migration,/WHERE NOT EXISTS\(/);
  assert.match(migration,/'В работе',300,'#f59e0b','IN_PROGRESS'/);
  assert.match(migration,/'Готово',500,'#10b981','DONE'/);
});
