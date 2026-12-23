# План: «Плюс» личный, «Премиум» командный, «Интерпрайз» для компаний

Дата: 23.12.2026, 10:00 UTC. Статус: выполнен (23.12.2026, 11:15 UTC).

## 1. Модель тарифов

| Тариф | Кто покупает | Основное |
| --- | --- | --- |
| Старт (free) | личный | 3 проекта, 10 запусков в день, без кредитов |
| Плюс (pro) | личный | 6 проектов, 8 000 кредитов, 2 ГБ, без компаний |
| Премиум (team) | командный | компания до 5 мест, общие кредиты (16 000), приглашения, роли |
| Интерпрайз (enterprise) | компании | без ограничения мест, 32 000 кредитов, 50 ГБ, SSO, журнал аудита, приоритетная поддержка |

Правила:
- «Плюс» — личный тариф. Компаний в нём нет.
- «Премиум» — командный тариф. Он открывает компании и отделы.
- «Интерпрайз» — тариф для компаний. Продаётся через отдел продаж, по счёту или вручную через администратора.

## 2. Что меняем в коде

### 2.1. Доступ к компаниям (`entitlements.ts`)

- `companyWorkspace`: `false` для `free` и `pro`; `true` для `team` и `enterprise`.
- `REQUIRED_PLAN.companyWorkspace = "team"`.
- Тест `entitlements.test.ts` обновить: «Премиум открывает компании», «Интерпрайз открывает компании».

### 2.2. Уровни тарифа компании (`CompanyPlanLevel`)

- Тип: `"pro" | "team" | "enterprise"`.
- `DEFAULT_PLAN_CREDITS`: `pro: 8 000`, `team: 16 000`, `enterprise: 32 000`.
- `cleanPlans` в `billing-settings.ts`: принимает все три уровня, иначе `pro`.
- `companyPlanSchema` в `admin-actions.ts`: `z.enum(["pro", "team", "enterprise"])`.
- `owner-console.ts`: `usage.level: CompanyPlanLevel`.
- `owner-console.ts` возвращает `seatLimit: number | null` (`null` — без ограничения).

### 2.3. Лимит мест (`billing-state.ts`, `routes.ts`)

- `CompanyLimits.seats: number | null`: `null` — без ограничения мест (для уровня `enterprise`).
- `companyLimits`: для `enterprise` в тарифе компании ставит `seats: null` независимо от введённого числа мест.
- Пилот и ручное продление остаются на `pro`: 5 мест, 3 проекта, 4 000 кредитов, 14 дней.
- В `routes.ts` (добавление участника): проверка `limits.seats !== null && members.length >= limits.seats`.
- В `billing.ts` (`companyBillingView`): `seats` в ответе API равен `limits.seats ?? 0` (0 = без ограничения, как у проектов).
- Сумма в счёте: для `enterprise` текст «без ограничения мест» (и `seats: 0` в счёте).

### 2.4. Возможности компании на уровне (`billing.ts`)

- `CompanyWorkspaceUsage` и `CompanyBillingView.included` дополняются полями:
  - `sso: boolean` — `true` только для `enterprise`;
  - `auditLog: boolean` — журнал аудита (`/api/organizations/:id/audit`) работает на всех уровнях, но в тарифной таблице помечается как возможность `enterprise`; фактически журнал не отключаем, только показываем в составе;
  - `prioritySupport: boolean` — `true` только для `enterprise`.
- Источник — `PLAN_CATALOG[limits.level]` (единый каталог).

### 2.5. Каталог тарифов (`plans.ts`)

- `enterprise.features`: добавить «Компании без ограничения мест», «SSO», «Журнал аудита», «Приоритетная поддержка».
- `enterprise.details`: обновить описание — компании без лимита мест, 32 000 кредитов, 50 ГБ, SSO, журнал аудита, приоритетная поддержка.
- В `team` добавить компанию до 5 мест (общие кредиты, приглашения, роли) — «Премиум» командный тариф.

### 2.6. Фронтенд

- `AccountSettingsPanel.tsx`: вкладка «Компании» видна при `activePlanId(billing)` равном `team` или `enterprise`.
- `organizations-api.ts`: `OrgPlanLevel = "pro" | "team" | "enterprise"`, `CompanyBilling.seats: number` (0 = без ограничения).
- `OwnerSettingsPanel.tsx`: в select уровня добавить `enterprise`; при выборе `enterprise` поле мест отключается (без ограничения), кредиты по умолчанию 32 000.
- `CompanyBillingSection.tsx`:
  - плитка «Места»: если `billing.seats === 0` — `seatsUsed / без лимита`, без предупреждения;
  - плитки/строки возможностей: SSO, журнал аудита, приоритетная поддержка (по `included.sso/auditLog/prioritySupport`).
- `OwnerCompaniesList.tsx`: `org.billing.seats > 0 ? ... : «Мест: без ограничения»`.
- i18n RU/EN: `org.usage.level.enterprise` («Интерпрайз» / “Enterprise”), `org.owner.planLevelHint` (уровни Плюс/Премиум/Интерпрайз), `org.billing.seatsUnlimited`, `org.usage.sso`, `org.usage.audit`, `org.usage.prioritySupport`.

### 2.7. Админ-кабинет и API

- `docs/ADMIN_API.md`: `level` — `pro | team | enterprise`; для `enterprise` места не ограничены.
- В `owner-console.ts`/`CompanyBillingSection` показывать те же возможности.

### 2.8. SSO, журнал аудита, приоритетная поддержка

- SSO как вход (SAML/OIDC) в этой итерации не реализуется: в интерфейсе и API показывается как возможность тарифа `enterprise` (пометка в составе тарифа и `included.sso`), фактическая настройка — отдельная задача.
- Журнал аудита уже есть (`/api/organizations/:id/audit`), для `enterprise` он входит в тариф явно.
- Приоритетная поддержка — признак тарифа (`included.prioritySupport`), почта поддержки остаётся той же.

## 3. Тесты

- `server/src/account/entitlements.test.ts`: `team` — `companyWorkspace: true`, `requiredPlanFor("companyWorkspace") === "team"`.
- `server/src/organizations/company-workspace.test.ts`: добавить проверки `companyLimits` для тарифа уровня `enterprise` (seats `null`, 32 000 кредитов, 50 ГБ), для `team` — 5 мест.
- `server/src/routes/admin-company-billing.test.ts`: сохранение тарифа с `level: "enterprise"` и `seats` → в ответе тариф с уровнем `enterprise`; возможность без мест.
- `server/src/organizations/org-levels.test.ts` (новый, рядом с модулем): `cleanPlans` принимает три уровня, `companyLimits` возвращает верные лимиты для `pro/team/enterprise`.

## 4. Документы

- `docs/PLANS_AND_LIMITS.md`: раздел «Plans: enterprise» — новая модель (Плюс личный, Премиум командный, Интерпрайз — компании без лимита мест, SSO, журнал аудита, приоритетная поддержка); `CompanyPlanLevel` — три уровня.
- `docs/ADMIN_API.md`: раздел 16 — уровень `enterprise`, места без лимита.
- `docs/BUSINESS_PLAN_RU.md`: запись в журнал с временем UTC.

## 5. Проверки

1. `npx tsc -p server/tsconfig.json --noEmit`
2. `npx tsc -b --noEmit`
3. Точечный `npx biome check` по изменённым файлам
4. Профильные тесты: `entitlements.test.ts`, `company-workspace.test.ts`, `admin-company-billing.test.ts`, `org-levels.test.ts`, `plan-settings.test.ts`
5. `npm run build` и `cp dist/llms.txt public/llms.txt && cp dist/llms-full.txt public/llms-full.txt`

## 6. Чего не делаем

- Не трогаем `host.nestdev.ru` и первый экран главной.
- Не коммитим и не пушим без явной просьбы.
- Не меняем `/legal/subprocessors`.
- Не раскрываем поставщика ИИ.
