# BUSINESS OS / CoreBiz

Единая SaaS-платформа для микро-, малого и среднего бизнеса: CRM, задачи, продажи, закупки, склад, финансы, бухгалтерия РФ, сквозная аналитика, сервисные сценарии, OMS/WMS и дальнейшие модули без изменения Core.

## Статус

- **Коммерческая готовность: NO-GO** до реальных проверок. Обязательная программа: [спринты 01–21](docs/COMMERCIAL_FINAL_RELEASE_SPRINTS_2026_10_16.md) и [дополнение 22–28](docs/COMMERCIAL_ADDITIONAL_SPRINTS_22_28_2026_10_16.md). Прямые коммиты в `main`, без GitHub Actions. Для продажи отдельных ниш требуется отдельный подтверждённый GO.
- [Фактическое выполнение спринтов 22–28 и незакрытые коммерческие блокеры](docs/COMMERCIAL_22_28_IMPLEMENTATION_2026_10_16.md).


- Основные модули присутствуют в исходниках; не считать их готовыми без сквозных проверок.
- Source of Truth: `docs/MASTER_SPEC.md`.
- Текущий этап: **аудит и стабилизация основного контура после спринтов 54–66**. Основа этих спринтов есть в коде, но production-приёмка не пройдена.
- Актуальный аудит: [Стабильность, безопасность, UX и сравнение с МойСклад](docs/AUDIT_PRODUCT_SECURITY_UX_MOYSKLAD_2026_10_08.md).
- Архитектура всех бизнес-вертикалей, интеграции, роли и масштабирование: [Business architecture + security + 1M SKU](docs/ARCHITECTURE_SECURITY_SCALING_BUSINESS_VERTICALS_2026_10_11.md).
- Проверка **runtime** RLS на сервере: `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/security_tenant_isolation_gate.sql` (от имени непривилегированного app role).
- Нагрузочный тест 1000 отдельных пользовательских сессий: `scripts/load-1000-sessions.mjs` — только локальный одноразовый стенд, требует фикстуры и `COREBIZ_CONFIRM_DISPOSABLE_DB=YES`.
- API большого каталога: `GET /api/v1/catalog/products/page?limit=100&cursor=...&q=...`; индексы `222_catalog_million_sku_indexes.sql`. Создание trigram-индексов может блокировать запись на большом существующем каталоге, сначала проверять на копии.

- Исправления входа при RLS: [Auth/RLS gate](docs/AUTH_RUNTIME_RLS_2026_10_09.md).
- Проверка миграций: `node scripts/migration-preflight.mjs` (предупреждения по историческим номерам проверяются сквозным прогоном на чистой базе).
- Симуляция клиента (только одноразовая тестовая БД): `scripts/smoke-user-journey.mjs`; браузерная симуляция: `scripts/smoke-browser-journey.mjs` (требует локальный Playwright).
- Последние P0-исправления: строгая валидация публичных форм, защита повторов платежей, проверка runtime DB-прав авторизации; профильное меню и быстрый старт.
- Перечень открытых release-блокеров: [Sprints 54–60](docs/SPRINTS_54_TO_60_IMPLEMENTATION_STATUS.md).
- Первый коммерческий контур: **ERP Core + CRM + Tasks + Catalog + Sales + Procurement + Inventory + Finance Lite + Billing + Support**.

## Production SaaS deployment

- Автоустановка на Debian/Ubuntu: `sudo bash scripts/install-server.sh`.
- Обновление напрямую из `main` с backup-first: `sudo bash scripts/update-production.sh`.
- Backup: `scripts/backup-production.sh`; guarded restore: `scripts/restore-production.sh`.
- Production stack: Caddy HTTPS + Web + API + Worker + private PostgreSQL/Redis.
- API/Worker используют отдельную PostgreSQL-роль `corebiz_app` без SUPERUSER/BYPASSRLS; миграции выполняются владельцем схемы.
- Project collaboration: `/app/boards` (Kanban/WIP/checklists/labels/dependencies) и `/app/whiteboards` (brainstorm boards with incremental sync).
- Подробно: [Production install/update/restore](docs/PRODUCTION_INSTALL.md).

## Главный принцип

> Пользователь видит свой бизнес, а не устройство ERP.

Business OS должна:
- запускаться без программиста;
- адаптировать интерфейс под отрасль и роль;
- сохранять единый обновляемый SaaS Core;
- показывать владельцу, где деньги и где проблема;
- показывать сотруднику следующее действие;
- не требовать миграции на другой продукт при росте компании.

## Документация

- [MASTER SPEC](docs/MASTER_SPEC.md)
- [Архитектура](docs/ARCHITECTURE.md)
- [Продукт и UX](docs/PRODUCT_UX.md)
- [Roadmap и спринты](docs/ROADMAP.md)
- [Бухгалтерия РФ](docs/domains/ACCOUNTING_RU.md)
- [Сквозная аналитика / Growth](docs/domains/GROWTH_ANALYTICS.md)
- [Безопасность](docs/SECURITY.md)
- [Правила для AI-разработчика](docs/AI_DEVELOPMENT_RULES.md)

## План первой разработки

1. Sprint 0 — monorepo, стандарты, окружения, Design System, архитектурные границы.
2. Sprint 1 — Tenant, User, TenantMembership, auth/session.
3. Sprint 2 — RLS, RBAC/ABAC, Audit.
4. Sprint 3 — Organization + Party.
5. Sprint 4–6 — CRM + Kanban + Tasks.
6. Sprint 7–12 — Catalog, Sales, Procurement, Inventory, Finance Lite, Dashboard.
7. Sprint 13–18 — onboarding, migration, billing, tickets, customization, automation, production hardening.

## Технологический baseline

- Frontend: TypeScript, React, Next.js
- Backend: TypeScript, NestJS
- DB: PostgreSQL
- Cache/locks: Redis
- Files: S3-compatible storage
- Queue: adapter-based worker queue
- Analytics later: ClickHouse
- Search later: OpenSearch
- AI/ML later: Python services only where justified

## Правило разработки

Если бизнес-логика не описана в спецификации — это **SPEC_GAP**. Разработчик или AI не имеет права самостоятельно придумывать новую сущность, статус, permission, переход или финансовую логику.

