# Ревизия кода перед продакшеном — 02.12.2026, 12:15 UTC

Ревизия по коду, без правок. Всё ниже — проверяемые факты из репозитория на коммите `905bc67`;
ссылки даны на файл и строку. Продакшен не трогался.

## Как проверялось

- Прочитаны точки входа и сквозные пути: `server/src/index.ts`, `auth/`, `billing/`, `storage/`,
  `sandbox/`, `preview/`, `hosting/`, `security/`, `jobs/`, `health/`, `deploy/`, `docker-compose.yml`,
  `server/Dockerfile`, `.github/workflows/`.
- Запущено: `tsc -p server/tsconfig.json --noEmit` — 0; `tsc -b --noEmit` — 0;
  `npm test` (server) — 2626 тестов, 2615 pass, 0 fail, 11 skip (10 — нет Chromium в этой среде,
  1 — только под root); `npx biome lint src` — 2 warning.
- Не проверялось: браузерный интерфейс, реальные запросы к проду, чтение `.env` на ВМ.

## Цифры

| | |
|---|---|
| Серверный код | 115 376 строк TS, 1124 файла (из них 490 тестовых) |
| Фронтенд | 25 618 строк TS/TSX + `styles.css` 4918 |
| Тесты | 505 файлов, 54 319 строк; 67 из 71 файла маршрутов имеют тест |
| Прямые зависимости сервера | 11 (+5 dev) |
| Конфигурация | 376 имён переменных окружения в коде, 322 в `docker-compose.yml` |
| Документация | 58 файлов в `docs/`, 23 218 строк |

## Что действительно сделано хорошо

- Песочница: `--read-only`, `--cap-drop ALL`, `no-new-privileges`, uid 1000, лимиты CPU/памяти/PID,
  gVisor (`server/src/sandbox/docker/args.ts:48`), egress-allowlist, отдельный Docker-брокер вместо
  прямого `docker.sock`.
- CSRF: единый origin-guard на все мутирующие `/api/*` (`server/src/security/same-origin.ts`),
  отдельная проверка Origin у WebSocket (`routes/agent-ws.ts`).
- Оплата: сначала подпись, потом счёт, потом сумма; идемпотентность через
  `UPDATE … WHERE status <> 'paid' RETURNING` (`billing/store.ts:395-405`).
- Схема поднимается под advisory-локом, чтобы две реплики не делали DDL одновременно
  (`storage/init-lock.ts`, `storage/pg.ts:273`).
- Лимиты входа/кодов лежат в PostgreSQL, а не в памяти процесса (`storage/rate-limit-store.ts`).
- Дренаж при SIGTERM: новые запуски не принимаются, активные ждут до 120 с, `stop_grace_period: 135s`.
- Выкатка гейтится тестами (`deploy.yml`: `npm ci` → `npm test` → `test:broker` → `build` → деплой),
  есть откат на предыдущий образ и проверка `/api/ready`.

## P1 — до продакшена

### 1. Нет обработчиков `unhandledRejection` / `uncaughtException`

`grep` по `server/src` не находит ни одного. В Node 15+ необработанный reject завершает процесс.
В коде много «выстрелил и забыл» (`void …`, 24 `setInterval`, фоновые таймеры); один пропущенный
`.catch` убивает весь API вместе с идущими запусками агента.
**Что сделать:** `process.on("unhandledRejection")` с логом и политикой (не падать на известных
ошибках, падать на остальных осознанно), плюс тест.

### 2. У контейнеров нет общих лимитов памяти и CPU

В `docker-compose.yml` нет ни `resources:`, ни `mem_limit`, ни `cpus:` — ни у `webnestdev-server`,
ни у `postgres`, ни у `caddy`. Ограничены только песочницы (`webnestdev-sandbox.slice`). Утечка или
пик в API/БД съедает всю машину (3.8 ГБ на ноде), и OOM-killer выбирает жертву сам.
**Что сделать:** `mem_limit`/`cpus` для server и postgres с запасом, отдельный slice для API.

### 3. Логи Docker не ограничены

`logging:`/`max-size`/`max-file` в compose отсутствуют (проверено grep — 0 совпадений). Формат по
умолчанию — `json-file` без ротации: логи растут до заполнения диска. Это уже лечили вручную
режимом `mode=cleanup` в `vm-deploy.sh`, но автоматики нет.
**Что сделать:** драйвер `json-file` с `max-size: 50m`, `max-file: 5` для всех сервисов.

### 4. Нет общего ограничения частоты запросов

`@fastify/rate-limit` не установлен, в Caddy нет `rate_limit`. Свои лимиты есть только у входа,
SMS и донатов (`auth/auth-rate-limit.ts`, `routes/phone-auth.ts`, `routes/donations.ts`). Всё
остальное (`/api/preview/*`, `/api/projects/*`, `/ws`) держится на авторизации и квотах, а
неавторизованный флуд упирается только в 2 vCPU.
**Что сделать:** лимит на IP в Caddy или плагин Fastify для неаутентифицированных маршрутов.

### 5. Одна проблемная клиентская база ломает проверку квот для всех

`applyClientDatabaseQuotas` обходит арендаторов без `try/catch` на итерацию
(`server/src/database/client-db/service.ts:294-299`): исключение на одном тенанте прерывает весь
проход. В проде это уже видно: `webnestdev-client-db-quota.service` падает в 03:15 на
`cannot change owner of sequence "orders_id_seq"`, и остальные базы в этот день квоту не получают.
**Что сделать:** изолировать ошибку на тенант, писать её в результат, продолжать обход.

### 6. Схема БД без версий и миграций

Схема создаётся и дополняется идемпотентным DDL при каждом старте: `CREATE TABLE IF NOT EXISTS` и
`ALTER TABLE … ADD COLUMN` (`storage/pg.ts:273-380+`). Таблицы версии схемы и каталога миграций нет.
Следствия: нельзя применить изменение пошагово, нельзя откатить, нельзя узнать, какая версия схемы
на ноде; переименование/constraint потребуют ручной операции.
**Что сделать:** таблица `schema_migrations` + пронумерованные SQL-шаги, DDL только через них.

### 7. Пул PostgreSQL без таймаутов

`new Pool({ connectionString, max: 10 })` (`storage/pg.ts:266`) — без `statement_timeout`,
`idle_in_transaction_session_timeout` и `connectionTimeoutMillis`. Зависший запрос держит
соединение бесконечно; десять таких — и API остаётся без БД при живом PostgreSQL.
**Что сделать:** `statement_timeout` (например 30 с), `idle_in_transaction_session_timeout`,
`connectionTimeoutMillis`; долгие операции — явно через отдельный пул.

### 8. Нет внешнего мониторинга и аптайм-проверки

`/metrics` отдаётся только на loopback (`routes/health.ts`), но в репозитории нет ни одного
конфига Prometheus/Grafana/коллектора — скрейпить его некому. Алерты идут письмом с самого сервера,
и это прямо признано в коде: «Если сервер лежит целиком, письмо отправить некому — для этого нужен
внешний монитор» (`health/alerts.ts:1-12`). `ALERT_EMAIL` при отсутствии падает на
`ADMIN_BOOTSTRAP_EMAIL`, а без обоих письма выключены (`alerts.ts:402-403`).
**Что сделать:** внешний uptime-чек на `/api/ready` и `/`, скрейп `/metrics` хотя бы с соседней ноды.

## P2 — серьёзный долг, запуск не блокирует

9. **Два хранилища на каждый стор.** `isYdbEnabled()` встречается в 54 файлах: у каждого стора две
   реализации (JSON-файлы и PostgreSQL). Они уже расходятся по свойствам: в файловом режиме нет
   межпроцессной атомарности (это зафиксировано в `storage/rate-limit-store.ts`). Любая правка —
   дважды, тесты — на обоих путях.
10. **Имена `ydb*` — это PostgreSQL.** `storage/ydb.ts`, `ydbQuery()`, `isYdbEnabled()`; при этом
    `WEBNESTDEV_STORAGE=postgres`. `.env.example` до сих пор описывает YDB: 19 переменных, из них
    `YDB_CONNECTION_STRING`, `YDB_TOKEN`, `YDB_TABLE_PREFIX`, а `DATABASE_URL` нет вовсе. Новый
    человек настраивает несуществующий бэкенд.
11. **Ошибки глотаются.** 59 пустых `catch` в сервере (111 вместе с фронтом) и много
    `.catch(() => undefined)` в значимых местах: прогресс задания (`jobs/worker.ts`), остановка
    контейнера нарушителя (`security/abuse-watch.ts`), миграция сессий (`index.ts`).
12. **Во фронтенде нет ErrorBoundary.** Ни `ErrorBoundary`, ни `componentDidCatch` в `src`.
    Исключение при рендере `AgentPanel.tsx` (2276 строк) оставляет пустой экран без объяснения.
13. **Нет самостоятельного удаления аккаунта и экспорта данных.** В `routes/account.ts` таких
    маршрутов нет; юридический текст говорит «удаление доступно через поддержку»
    (`src/features/legal/legal-docs.ts:243`). Процесс ручной, в коде его нет.
14. **Журнал блокировок без адреса.** `productionAbuseWatch` подставляет `userId` в поле `email`
    (`security/abuse-watch.ts:295-297`), поэтому в аудите `targetLabel` и в логе «аккаунт …» стоит
    идентификатор вместо почты.
15. **Сервер не линтуется.** Biome настроен на `src/**` (`biome.json`), 115 тыс. строк сервера не
    проверяются линтером вообще.
16. **Фронтенд почти без тестов.** 15 тестовых файлов на 25.6 тыс. строк, e2e нет. Серверная часть
    покрыта несопоставимо лучше (67/71 файл маршрутов).
17. **`/api/sandbox/status` без авторизации.** `routes/health.ts:337` отдаёт режим, версию Docker,
    память и число контейнеров, а Caddy проксирует весь `/api` наружу (`deploy/Caddyfile:46`).
18. **Клиентская БД без TLS.** В оверрайдах `CLIENT_DB_SSL: "0"` — PgBouncer слушает открытым
    текстом в приватной сети, пароль в строке подключения.
19. **Второй Dockerfile в корне.** `./Dockerfile` (835 Б) не используется ни compose, ни workflow
    (везде `server/Dockerfile`), и он нерабочий для прода: без entrypoint, брокера, Playwright и
    docker-cli. Ловушка для того, кто соберёт «по привычке».
20. **`production-ci.yml` ставит `npm install`,** а не `npm ci`, в отличие от `ci.yml`; сборка образа
    может уехать с другим деревом зависимостей.
21. **Нет Dependabot/Renovate** — обновления зависимостей и Chromium только вручную.
22. **20 файлов больше 700 строк** при собственном правиле «600–700» из `AGENTS.md`:
    `styles.css` 4918, `AgentPanel.tsx` 2276, `site-store.ts` 1318, `agent-runtime.ts` 1178,
    `pg.ts` 1067, `admin-infra.ts` 1092, `git-repo.ts` 996, `admin-economics.ts` 958.

## P3 — гигиена

23. В корне лежат артефакты замеров `eval-before.json`, `eval-after.json`, `eval-run.mjs`; в `docs/` —
    `7277-removebg-preview.png`. В коде они не используются.
24. Документация разрослась: 58 файлов, 23 тыс. строк, параллельные планы на одну тему
    (`SCALING_PLAN.md` и `SCALING_3000_PLAN.md`, `DEVELOPMENT_PLAN.md` и `DEVELOPMENT_ROADMAP.md`,
    три `HA_*`). `PRODUCTION_STATE.md` — 1800+ строк. Читать целиком уже никто не будет.
25. 287 `console.log` рядом с логгером Fastify: у части сообщений нет структурных полей, уровней и
    идентификатора запроса.
26. Код телефонного входа и SMS сохранён, хотя продукт его не поддерживает (решение от 10.11.2026).
    Это не дефект, но мёртвый вес в health, маршрутах и зависимостях.

## Что не включено и что проверить на ВМ перед запуском

- `HOSTING_ENABLED` по умолчанию `0` (`docker-compose.yml:202`) — новые публикации сайтов выключены.
- `PROJECT_ARCHIVE_ENABLED` по умолчанию `0` (`docker-compose.yml:383`) — холодный ярус не работает.
- Все `AGENT_*` экспериментальные флаги по умолчанию `0` (`agent/features.ts`); в проде включён
  только `AGENT_REPO_MAP=1` (по `PRODUCTION_STATE.md`).
- `ALERT_EMAIL`: без него алерты уходят на адрес администратора, а без обоих писем нет.
- `ROBOKASSA_RECEIPT`: без него Робокасса не формирует чек — при старте только warning (`index.ts`).
- `PLATFORM_*` (S3, image/video, поиск), `POSTBOX_*`, `CLIENT_DB_*` — включаются только при заданных
  ключах; health показывает их состояние, но не заменяет проверку.
- PITR: `stable` всё ещё от 17.11, окно WAL фактически 15 дней; restore-прогон и `promote` не сделаны.

## Чек-лист проверок (обновлён 02.12.2026, 16:10 UTC)

Выкатка `a2ef27c` прошла в 15:06 UTC: обе ноды на `build=a2ef27c80f2ce4e3f2e6c83d1e75e82bd6f47a07`,
схема `1|baseline`. Выполнено на живой `node-1` и `node-2`:

- `webnestdev-client-db-quota.service` вручную — `Result=success`, `ExecMainStatus=0` на обеих
  нодах (до выкатки — `exit-code`/1).
- Зависший тенант `tenant_99c61efa1a0574d4`: `orders` и `orders_id_seq` во владении
  `nestdev_client_admin`, данные на месте (80 кБ), роль с `CONNECTION LIMIT 0`; на `node-2`
  (standby) тот же владелец.
- Пул: в `pg_stat_activity` соединения `webnestdev-api` — новый `application_name` применяется;
  `node-1` — primary, `node-2` client — standby.

Отмечать здесь, а не в переписке: сессии не помнят прошлый разговор. Проверки без ВМ
(точечные тесты, `tsc`, линтер) уже пройдены и указаны в каждой задаче.

### Задача 1. Клиентская база на бесплатном тарифе

Код:
`src/features/database/ClientDatabaseCard.tsx` (кнопка подключения `disabled` на free, рядом
«Посмотреть тарифы»), `server/src/account/plans.ts` (`databaseBytes: 0`),
`server/src/database/client-db/service.ts` (403 `DATABASE_PLAN_REQUIRED`),
`server/src/database/client-db/access.ts` (`UNLINKED_SEQUENCE_SQL` — привязанные к таблицам
sequence не переносятся отдельно), `client-db-quota.ts` (код выхода 1 при сбоях).

Уже пройдено: client-db `18/18`, `tsc -p server/tsconfig.json --noEmit` — 0, `tsc -b --noEmit`
фронта — 0.

Тесты после выкатки:
- Кнопка на бесплатном тарифе видна и не кликается (`disabled`), рядом есть «Посмотреть тарифы»;
  на платном тарифе подключение работает как раньше.
- `POST /api/projects/:id/client-database` на бесплатном тарифе → 403 `DATABASE_PLAN_REQUIRED`,
  живым аккаунтом без подписки (не только тестом).
- Ночной проход на node-1: `sudo -n systemctl start webnestdev-client-db-quota.service`
  завершается кодом 0, в выводе пусто в `failures`; повторный запуск не падает на `orders_id_seq`.
- Для аккаунта `7fbd0efe-424c-4c9c-b47a-98fca71de97b` (`tenant_99c61efa1a0574d4`): владение
  таблицами и привязанными sequence перешло суперпользователю, роль с `CONNECTION LIMIT 0`,
  данные на месте (88 кБ); второй тенант `7ea09899…` не тронут (`read_only=f`, 128 МБ).
- Общий `npm test` в `server` на живой ноде — 0 fail.

### Задача 2. Пул PostgreSQL (сделано и выкачено 15:06 UTC)

Живые тесты 02.12.2026, 16:10–16:20 UTC: `pg_sleep(35)` обрывается `57014` на 30 033 мс;
транзакция без запросов закрывается сервером; исчерпанный пул падает за 501 мс; 25 запросов при
`max=20` — все 25, 150 запросов при concurrency 20 — p95 = 9 мс, `waiting=0`,
`max_connections=100`. Исчерпание пула API прогнано на стенде 02.12.2026, 17:20 UTC (второй
контейнер того же образа, `PG_POOL_MAX=5`, блокировка `webnestdev_projects` от `postgres`):
5 запросов заняли все слоты и оборвались на 30 с, 6-й упал за 5.04 с по `connectionTimeoutMillis`;
прод в это время — `/api/ready` 200 за 53 мс, `/api/auth/me` 200 за 5.7 мс; после снятия
блокировки стенд восстановился без перезапуска. 403 на бесплатном тарифе проверен живым аккаунтом 02.12.2026, 16:30–16:45 UTC: интерфейс на
«Старте» — кнопка «Подключить базу» `disabled` и «Посмотреть тарифы»; реальный роут на реальном
хранилище отдаёт `403 DATABASE_PLAN_REQUIRED`. Попутно найден и исправлен дефект: тот же запрос с
`Content-Type: application/json` и пустым телом давал `500` — Fastify отвечает
`400 FST_ERR_CTP_EMPTY_JSON_BODY`, а глобальный обработчик отправлял любую незнакомую ошибку в
общую ветку 500 (`server/src/http/client-error.ts`, тесты 3/3).

Про 30 с: общий таймаут не поднимается. Долгие операции (миграции, отчёты админки) идут по
длинной полосе `long-pool.ts` — `PG_LONG_POOL_MAX=2`, `PG_LONG_STATEMENT_TIMEOUT_MS=300000`,
`application_name=webnestdev-long`; операция, следящая за временем сама, снимает таймаут локально
(`SET LOCAL statement_timeout = 0`).

Код: `server/src/storage/pool-config.ts` — размер и таймауты пула из env с проверкой значений;
`server/src/storage/pg.ts` — пул создаётся с этими настройками и обработчиком `error`
(ошибка простаивающего соединения больше не убивает процесс); `server/src/storage/schema/runner.ts`
— миграции выполняются с `SET LOCAL statement_timeout = 0` (DDL не обрывается таймаутом API);
`docker-compose.yml` — `PG_POOL_MAX` (20), `PG_STATEMENT_TIMEOUT_MS` (30000),
`PG_IDLE_TX_TIMEOUT_MS` (15000). Значения по умолчанию: `max=20`, connect 5 с, idle 30 с,
statement 30 с, idle-in-transaction 15 с, `application_name=webnestdev-api`.

Уже пройдено: `node --import tsx --test src/storage/pool-config.test.ts
src/storage/schema/runner.test.ts src/storage/pg.test.ts` — `19/19`; `tsc -p
server/tsconfig.json --noEmit` — 0. Biome серверные файлы не проверяет (п. 15 аудита).

Тесты после выкатки:
- `statement_timeout` действует: `SELECT pg_sleep(35)` через пул/скрипт прерывается ошибкой
  `canceling statement due to statement timeout`; следующее соединение из пула работает.
- `idle_in_transaction_session_timeout`: транзакция, оставленная открытой без запросов, закрывается
  сервером; пул не считает соединение занятым навсегда.
- `connectionTimeoutMillis`: при исчерпанном пуле новый запрос падает с понятной ошибкой за ~5 с, а
  не висит бесконечно.
- Под нагрузкой: 10+ (`PG_POOL_MAX`) одновременных зависших запросов не оставляют API без базы —
  `/api/ready` и обычные маршруты отвечают; после снятия нагрузки пул восстанавливается.
- Занятость соединений: под нагрузкой 150 прогонов на ноду снять `totalCount`/`waitingCount` пула и
  `pg_stat_activity` по `application_name=webnestdev-api`; очередь ожидания нулевая или короткая;
  сверить число соединений с `max_connections` PostgreSQL (две ноды × 20 = 40) и зафиксировать p95
  запроса до/после.
- Миграции: после выкатки в журнале нет ошибок таймаута на DDL, схема на текущей версии на обеих
  нодах.
- Сервис после выкатки: `RestartCount=0`, процесс не падал на ошибке простаивающего соединения
  (проверить после рестарта PostgreSQL/разрыва соединения, если такой случай будет).

### Задача 3 и далее

Следующее задание: его тесты добавляются сюда же отдельным разделом, чтобы ничего не потерялось
до выкатки.

## Порядок работ

1. Три однодневные правки: обработчики процесса, лимиты и ротация логов Docker, `mem_limit`.
2. Изоляция ошибок в проверке квот клиентских БД (уже падает в проде).
3. Версионированные миграции и таймауты пула.
4. Внешний мониторинг и uptime-чек.
5. Долгий хвост: JSON/PG, имена `ydb*`, `.env.example`, ErrorBoundary, линт сервера, `npm ci` в CI.

## Этап 0 чек-листа (02.12.2026, 17:10 UTC)

Закрыто в рабочем дереве, не выкачено:

- `/api/sandbox/status` — снаружи `404` (был открыт: версия Docker, память, диск, пути).
- `ErrorBoundary` во фронте — белого экрана при падении рендера больше нет.
- Корневой `Dockerfile` удалён — сборка везде через `server/Dockerfile`.
- `.env.example` — без YDB, с PostgreSQL и пулом (было 19 переменных «из прошлой жизни»).
- Линт сервера и тесты фронта (пункты 6 и 7 хвоста) — **не начаты**: это этап 2.

Мониторинг: код (`METRICS_SCRAPE_ALLOW`, счётчик ответов, метрики пула и диска) и конфиги
Prometheus/алертов готовы; запуск на нодах, Alertmanager и внешний uptime требуют выкатки и
решения по доставке уведомлений.
