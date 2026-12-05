# Production deployment — CoreBiz SaaS

This repository deliberately does **not** use GitHub Actions. Production is
installed and updated directly from reviewed `main` using explicit server-side
release gates.

## Server baseline

Recommended: a dedicated Debian/Ubuntu VPS with a public IPv4/IPv6 address,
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
- YooKassa shop ID and secret;
- the YooKassa fiscal VAT code and, when required by the merchant account,
  taxation-system code. These legal/fiscal values are never guessed.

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
  bash scripts/restore-production.sh /var/backups/corebiz/corebiz-....dump
```

After restore the current migrations and security gates are rerun before
application traffic resumes.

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

## SaaS billing

The production compose enables the existing CoreBiz SaaS payment path.
A confirmed YooKassa payment extends `tenant_subscription` by one month.
The launch CoreBiz tariff is calculated per active company user; the checkout
stores seat count, unit price and final amount as an immutable payment snapshot.
Payment reconciliation is enabled to recover from lost webhooks.

Current billing is a user-initiated monthly renewal. Automatic recurring debit
requires a separate, provider-approved saved-payment-method/consent lifecycle
and must not be represented as implemented until sandbox and legal acceptance
are complete.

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
