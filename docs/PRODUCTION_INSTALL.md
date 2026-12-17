# Production deployment — CoreBiz SaaS

This repository deliberately does **not** use GitHub Actions. Production is
installed and updated directly from reviewed `main` using explicit server-side
release gates.

## Server baseline

Recommended: a dedicated Debian 13 or Ubuntu 24.04 LTS VPS with a public IPv4/IPv6 address,
DNS already pointing the application domain to the server, and inbound TCP
80/443 open. SSH remains an operator concern and is not modified by the
installer.

The production stack is:

- Caddy: public 80/443 and automatic TLS;
- Next.js Web: private container network;
- NestJS API: private container network;
- Worker: private container network;
- PostgreSQL: private container network and persistent volume;
- Redis: private container network and persistent volume.

PostgreSQL and Redis are not published to host ports.

## First install

Clone the repository and stay on `main`:

```bash
git clone https://github.com/venomimonstro/erp-corebiz.git
cd erp-corebiz
git checkout main
sudo bash scripts/install-server.sh
```

The installer asks for:

- public domain;
- TLS/Let's Encrypt email;
- verified transactional sender;
- Unisender Go API key;
- YooKassa settings only if you explicitly set `COREBIZ_SAAS_BILLING_ENABLED=true`
  for the first install. New installations otherwise use manual renewals.

If installation is interrupted, correct the reported problem and rerun the same
command from the same checkout. The installer reuses the saved configuration
and backup key. To deploy a later revision, use the updater.

Internal DB/Redis/session/MFA/channel/payment encryption secrets are generated
locally with OpenSSL and stored in `infrastructure/.env.production` with mode
`600`. The backup encryption key is deliberately separated into the root-only
`/etc/corebiz/backup.key` and is not passed to application containers. Keep an
offline copy of that key: encrypted backups are intentionally unrecoverable
without it.

Before application traffic is accepted the installer:

1. starts isolated PostgreSQL and Redis;
2. creates `corebiz_app` as LOGIN, NOSUPERUSER, NOBYPASSRLS, non-owner;
3. runs migrations under separate `corebiz_owner`;
4. executes tenant RLS/runtime-function/operability security gates;
5. starts API, Worker, Web and Caddy;
6. waits for public HTTPS readiness;
7. installs a daily verified PostgreSQL backup timer.

If any security gate or readiness check fails, installation exits non-zero.

## Direct-main update

```bash
sudo bash scripts/update-production.sh
```

The updater refuses a dirty working tree, creates a database backup first,
fast-forwards `main`, rebuilds the application image, runs migrations and all
database security gates, recreates app containers and waits for public health.

## Backup and restore

Manual backup:

```bash
sudo bash scripts/backup-production.sh
```

Default location: `/var/backups/corebiz`. The custom-format PostgreSQL dump is
validated, encrypted with GnuPG/AES-256 using a separate generated backup key,
then decrypted once more through `pg_restore --list` before it is accepted.
The encrypted archive receives SHA-256 and metadata sidecars.

Restore is intentionally destructive and requires an explicit operator guard:

```bash
sudo COREBIZ_CONFIRM_RESTORE=YES \
  bash scripts/restore-production.sh /var/backups/corebiz/corebiz-....dump.gpg
```

Restore replaces the PostgreSQL database and preserves roles' grants from the
archive. Restore the root-only backup key and application configuration from
protected storage as well, including the original application encryption keys.
On a replacement host, provision the stack first so `corebiz_app` exists.
Run the drill on an isolated host and verify a known record after restore.
Keep the database archive and checksum away from the production server.
Back up enabled object storage separately.

## Attachments

Support attachments are disabled by default. To enable them in production set:

```dotenv
COREBIZ_SUPPORT_ATTACHMENTS_ENABLED=true
COREBIZ_STORAGE_ENDPOINT=https://...
COREBIZ_STORAGE_BUCKET=...
COREBIZ_STORAGE_ACCESS_KEY=...
COREBIZ_STORAGE_SECRET_KEY=...
COREBIZ_FILE_SCAN_URL=https://...
COREBIZ_FILE_SCAN_TOKEN=...
```

Production startup fails closed if attachment storage/scanning is enabled but
the private S3 or malware scanner boundary is incomplete.

## Первый платящий клиент

1. Клиент регистрирует свою компанию. UUID компании виден оператору на
   `/platform-operations`. Проверьте UUID и название командой ниже.
2. Согласуйте тариф и сумму по числу активных пользователей. Проверьте
   поступление денег вне CoreBiz. Запишите уникальный номер операции без
   персональных данных и сумму в копейках. Пример для `START` и одного места
   при цене 150 ₽.

```bash
sudo bash scripts/manual-subscription.sh plans
sudo bash scripts/manual-subscription.sh status TENANT_UUID
sudo bash scripts/manual-subscription.sh record TENANT_UUID START 15000 bank-2026-0001   'Поступление сверено с банковской выпиской'
```

Команда добавляет месяц к оставшемуся сроку или к текущей дате, если срок
истёк. Запись в журнале содержит сумму, ссылку на внешнюю операцию, тариф,
прежний и новый сроки, пользователя сервера и основание. Повтор с тем же
номером, компанией, тарифом и суммой возвращает исходную запись. Повтор с
другими данными завершается ошибкой. CoreBiz не выставляет счёт, не списывает
деньги и не формирует чек за ручную операцию. Клиент проверяет продление в
`/app/settings/billing`. Для новой компании используется 14-дневный пробный
период с ещё семью днями льготного доступа. По истечении периода платный
доступ переходит в режим чтения. Административную приостановку оператор
снимает отдельно в `/platform-operations`.

## SaaS checkout via YooKassa

A configured YooKassa shop provides customer-initiated monthly checkout,
including payment status reconciliation. Configure
`COREBIZ_SAAS_BILLING_ENABLED=true`, `COREBIZ_SAAS_YOOKASSA_SHOP_ID`,
`COREBIZ_SAAS_YOOKASSA_SECRET`, `COREBIZ_SAAS_FISCAL_VAT_CODE` and, if required,
`COREBIZ_SAAS_TAX_SYSTEM_CODE` in the protected production env file and apply
the update. Validate checkout, return, notification, status, and receipts with
the provider test shop on an isolated instance before connecting the live shop.
Automatic recurring debit requires a separate implemented and provider-approved
consent and saved payment method flow.

## Platform operator bootstrap

Do not create a default admin password during installation. Register the
operator as a normal user, verify the email and enable MFA first. Then activate
the existing account offline through the schema-owner database path:

```bash
sudo bash scripts/platform-operator.sh activate operator@example.ru \
  "Initial production platform operator"
```

To revoke platform administration:

```bash
sudo bash scripts/platform-operator.sh suspend operator@example.ru \
  "Operator access revoked"
```

Every activation/suspension is written to `platform_operator_audit`, and all
existing sessions of that account are revoked so the next privileged session
must authenticate again under the current MFA policy.

## Health and backups

```bash
curl -fsS https://YOUR_DOMAIN/api/v1/health/ready
sudo bash scripts/security-production-audit.sh
sudo systemctl status corebiz-backup.timer
sudo bash scripts/backup-production.sh
```

The owner should validate real DNS and certificate issuance, account verification
and password recovery through Unisender Go, provider sandbox and receipts when
checkout is enabled, scheduled/off-host backups and an isolated restore before
offering access from a production VPS.

## Приёмка перед первой продажей

На изолированном стенде с локальными имитациями почтового и платёжного
провайдеров проверены регистрация с MFA, письмо и одноразовое подтверждение
почты, выбор тарифа, отмена оплаты, активация после подтверждения и повторная
доставка уведомления без второго продления. Ручная выдача опирается на внешнее
подтверждение платежа и записывается в журнал подписки.

Для платежей по кнопке нужен отдельный тестовый магазин ЮKassa. Примите один
успешный и один отменённый платёж на тестовой площадке, сверьте чек, возврат
в CoreBiz, результат фоновой сверки и срок подписки. Для запуска на VPS
проверьте публичный сертификат, исходящую почту и резервную копию с реальным
расписанием. Рекуррентные списания не входят в этот сценарий.

## Release acceptance

The automatic installer is not a substitute for the full commercial gate.
Before declaring a release commercially ready run the disposable/staging
acceptance program, including:

```bash
bash scripts/production-gate.sh
```

This gate requires explicitly confirmed disposable databases/environments and
covers build/typecheck/tests, migration replay, RLS/function grants, tenant
lifecycle, business journeys, reconciliation, browser smoke, backup/restore,
noisy-neighbor and session load checks.

Provider sandbox acceptance (YooKassa, Unisender and other enabled providers),
DNS/TLS, browser E2E, restore drill and measured load remain environment-level
evidence and cannot be proven by source inspection alone.
