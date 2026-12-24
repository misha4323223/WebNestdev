# Переход serverless-функций сайтов на Yandex Cloud Functions (FaaS)

Дата: 24.12.2026. Время в документе — UTC.
Статус: этап 0 (Yandex Cloud) выполнен пользователем (24.12.2026); этап 1 (код) и код этапа 3 выкачены на прод 24.12.2026, 23:18 UTC (коммит `e8bd83e2`, workflow `deploy`/`CI`/`production-ci` — success, `/api/health` — `build=e8bd83e2`). Миграция 18 применена. Флаг `YANDEX_FUNCTIONS_ENABLED` и список сайтов пилота (`fotograf`) задаются в GitHub Variables и приезжают в `.env` при выкатке. Следующий шаг — пилот (этап 2) после шагов этапа 3 в консолях (NLB, DNS, ротация сертификата).

## 1. Цель

Снять с наших ВМ выполнение функций опубликованных сайтов. Сейчас каждый запрос
`/api/*` к сайту запускает одноразовый Docker-контейнер на `node-1` или `node-2`
(`server/src/functions/invoke.ts`). При 100 сайтах с функциями это упирается в CPU и
память ВМ, в лимит `SANDBOX_MAX_CONCURRENT` и в ручное масштабирование.

Целевая схема: **наша дверь остаётся на ВМ, код функций исполняется в Yandex Cloud
Functions**. Дверь по-прежнему отвечает за домен, тариф, лимиты, кэш, очередь заданий
и единый JSON-контракт с функциями. Облако отвечает только за запуск кода.

Тёплые исполнители (prepared/provisioned instances) не делаем: это отдельная платная
функция и отдельное решение позже.

## 2. Что уже есть и что не меняется

Уже работает и остаётся без изменений по смыслу:

- Caddy: статика сайтов, `/api/*` на дверь функций, отдельный API-хост
  `api.<домен>/<slug>/api/*` для POST в обход CDN.
- `server/src/functions/host-server.ts` — дверь: находит сайт по `Host`, проверяет
  `live` и `activeReleaseId`, читает `.functions/manifest.json`, проверяет метод и путь,
  считает лимиты (локальный token bucket, лимит API-хоста, общий бюджет в БД), смотрит
  кэш, вызывает функцию, ставит фоновые задания, сбрасывает кэш после успешных
  POST/PUT/PATCH/DELETE.
- `server/src/functions/response-cache.ts` — кэш публичных GET/HEAD (15 с по умолчанию;
  в рабочем дереве уже есть правка `allowNoStore`, чтобы кэшировались ответы
  `cache-control: no-store` без `private`/`Set-Cookie`/`Vary: *`).
- `server/src/functions/invoke.ts` + `worker.mjs` — локальный контракт:
  `FunctionRequest`, `FunctionResponse`, фоновые задания, ограничения 1 МиБ запрос,
  100 КиБ env, 2 МиБ ответ, 10 заданий по 64 КиБ.
- `server/src/functions/runtime-env.ts` — секреты проекта (`projectFunctionEnv`).
- `server/src/hosting/background-jobs-run.ts` — фоновые задания (`runBackgroundJob`).
- `server/src/functions/build.ts` — сборка функций esbuild в `index.mjs` (сейчас
  `format: esm`, `target: node24`), проверка секретов в бандле.
- `server/src/hosting/publisher.ts` — публикация релиза: сборка функций, архив в S3,
  `switchCurrent`, `finishPublish`, очистка старых релизов.
- Предпросмотр (`preview-runtime.mjs` в preview-контейнере) **остаётся локальным**:
  он нужен разработчику до публикации и в FaaS не переезжает.

Незакоммиченные правки в рабочем дереве (не потерять при работе):
`deploy/ha/status.py` и тест, `server/src/health/ha.ts`,
`deploy/ha/needrestart-webnestdev.conf`, `deploy/monitoring/external-watch.sh`,
`server/src/functions/response-cache.ts` (+ тесты, `host-server.ts`),
`server/src/organizations/store.ts`, запись в `docs/PRODUCTION_STATE.md`.
Их нужно закоммитить/выкатить отдельно или вместе с этапом 1, не смешивая с FaaS-кодом
без необходимости.

## 3. Целевая архитектура

```
Посетитель
  │ HTTPS
  ▼
Caddy (статика + /api/*)
  │
  ▼
Дверь функций на ВМ (host-server.ts, Fastify)
  ├─ сайт по Host, тариф, лимиты, rate limit
  ├─ кэш ответов (память ноды)
  ├─ выбор исполнителя: local (Docker) или cloud (Yandex)
  │
  ├─ local: invokeFunction() → одноразовый контейнер (как сейчас)
  │
  └─ cloud: HTTPS POST https://functions.yandexcloud.net/<function_id>?tag=<release_tag>
          Authorization: Bearer <IAM-токен>
          тело: JSON-конверт { v, kind, functionName, request, env, ... }
                │
                ▼
        Yandex Cloud Functions, runtime nodejs22, приватная функция
        router (index.js) → import('./functions/<name>/index.mjs')
                │
                ▼
        ответ-конверт { ok, status, headers, bodyBase64, jobs? }
                │
                ▼
        дверь: очередь заданий → инвалидация кэша → ответ клиенту
```

Поток запроса:

1. Дверь делает всё то же, что сейчас, до вызова исполнителя.
2. Если для сайта включён облачный режим и в БД/манифесте есть привязка релиза к
   версии функции, дверь вызывает облачную функцию.
3. Иначе — локальный Docker (предпросмотр, старые релизы, выключенный флаг).
4. Конверт ответа разбирается тем же кодом, что и локальный ответ: статус, заголовки,
   тело, фоновые задания; ошибки маппятся в `FunctionInvokeError` /
   `FunctionCapacityError`.
5. Успешный POST/PUT/PATCH/DELETE, как и сейчас, сбрасывает кэш сайта через
   `invalidateFunctionCache` (pg_notify/БД), чтобы кэш на обеих нодах стал свежим.

Фоновые задания (`runBackgroundJob`):

- дверь ставит задание в очередь (как сейчас) до ответа клиенту;
- воркер задания (`job-worker`) выбирает исполнителя по релизу задания;
- в облаке задание идёт через тот же конверт (`kind: "job"`, `functionName`), но с
  `maxTimeoutMs` до 60 с; проверка «сайт live и активен тот же релиз» остаётся;
- если задание упало на облаке, оно не повторяется автоматически без решения: ошибка
  пишется в журнал задания, как у локального сбоя.

## 4. Ключевые решения по реализации

### 4.1. Одна облачная функция на сайт

- Облачная функция создаётся только для сайтов с функциями (`static-functions`).
- Имя: `wnd-site-<siteId>` (латиница/цифры/дефис, префикс фиксированный; `siteId`
  неизменяем, поэтому переименование slug безопасно). В labels: `site_id`, `app=webnestdev`.
- В одном ZIP-пакете: router `index.js`, `package.json` с `{"type":"module"}`,
  `manifest.json`, `functions/<name>/index.mjs`, `jobs/<name>/index.mjs`.
- Точка входа: `index.handler`; среда: `nodejs22`; память: из манифеста, округлённая
  вверх до шага Yandex (128 МиБ, не меньше 128 МиБ); таймаут: `timeoutMs` функции +
  запас, строкой вида `"15s"`.
- Один пакет на сайт, но модули функций импортируются router'ом **по требованию**:
  cold start не запускает top-level код всех функций сайта, только выбранной.
- Пакет собирается с `target: node22` (или параметром сборки), чтобы локальный
  предпросмотр и облако исполняли одинаковый JS. Проверить, что сайты не используют
  API Node 24+, которых нет в Node 22; сборка и пилот это покажут.

### 4.2. Версии, теги и откат

- На каждый релиз сайта создаётся новая версия функции.
- Версии назначается тег `r-<releaseId>` (префикс `r-`, т.к. тег обязан начинаться
  с буквы; допустимы `[a-z][-_0-9a-z]*`). Вызов идёт по точному тегу релиза, а не по
  `$latest`.
- Дверь берёт привязку `(siteId, activeReleaseId) → functionId, versionId, tag` из БД
  (или из метаданных релиза в JSON-режиме). Поэтому:
  - публикация нового релиза не влияет на работающий старый, пока не переключён
    `activeReleaseId`;
  - откат (`startRollback`) просто возвращает `activeReleaseId` на старый релиз, и
    дверь сразу вызывает старую версию облачной функции — без переключения тегов;
  - гонки между двумя нодами при публикации отсутствуют.
- Хранить в облаке версии только для релизов, которые остаются в истории
  (`limits.keepReleases`, сейчас 2 активных/последних + активный). При удалении
  старого релиза (`pruneOldReleases`, удаление сайта/проекта) удалять его версию,
  тег и объект пакета в S3. Саму функцию сайта удалять при удалении сайта/проекта
  (или при снятии с публикации — по решению этапа 1; безопаснее удалять при удалении
  сайта, а при unpublish оставлять до повторной публикации).
- Ошибка удаления в облаке не отменяет публикацию/удаление релиза, а пишется в лог и
  попадает в `reconcile` для повторной уборки.
- Идемпотентность: `ensureFunction` ищет функцию по имени/метке, при гонке 409
  перечитывает; `createVersion` при сбое оставляет старую активную версию.

### 4.3. Порядок публикации

В `publisher.ts` (ветка `static-functions`) порядок меняется так:

1. Собрать функции (`buildFunctions`) с `target: node22`, получить манифест.
2. Собрать ZIP-пакет: router + `package.json` + `manifest.json` + бандлы функций и
   заданий; посчитать sha256.
3. Загрузить пакет в Object Storage (префикс `functions-packages/` в существующем
   бакете `PLATFORM_S3_*`; если пакет ≤ 3,5 МиБ и бакета нет — можно `content`, но
   для единообразия лучше всегда S3).
4. Создать/найти облачную функцию, создать версию, дождаться операции, поставить тег
   `r-<releaseId>`.
5. Записать привязку версии к релизу (таблица/поля, см. 4.4); если релиз ещё не
   активен, это просто запись «версия готова».
6. Записать локальный `manifest.json` релиза (как сейчас; `.functions/manifest.json`
   нужен двери для маршрутов и метаданных).
7. Загрузить архив релиза в S3 (`releaseStore.put`), как сейчас. На время перехода
   `.functions` можно оставлять в архиве как локальный fallback; позже — исключить
   бандлы из архива, оставив только манифест.
8. `switchCurrent`, `finishPublish`, refresh SEO/Caddy, `invalidateCache`.
9. После успешной фиксации — `pruneOldReleases` (удаляет и облачные версии старых
   релизов), очистка локального кэша, purge CDN.

Ошибка на шагах 1–8: старый релиз и его облачная версия остаются активными; созданная
новая облачная версия/тег/объект S3 удаляются одной попыткой; ошибка уборки — в лог;
релиз помечается `failed`. Ошибка уборки на шаге 9 публикацию не отменяет.

### 4.4. Хранение привязок

**Решение при реализации (24.12.2026):** привязки живут в двух отдельных таблицах, а не в
колонках `sites`/`site_releases`: `site_functions` (ключ — `site_id`) и
`site_release_deployments` (ключ — `release_id`, поля версии, тега, пакета, статуса).
Так миграция не переписывает каждый SELECT большого `site-store.ts`. Функции стора —
`server/src/hosting/cloud-deployments.ts` (`getSiteCloudFunction`,
`setSiteCloudFunction`, `clearSiteCloudFunction`, `getReleaseCloudDeployment`,
`setReleaseCloudDeployment`, `clearReleaseCloudDeployment`, `listUnsettledReleaseDeployments`);
в JSON-режиме — отдельный файл `hosting/cloud-deployments.json`.

Миграция `server/src/storage/schema/018-site-functions-faas.ts` (номер следующий после
`017-enterprise-access.ts`; регистрация в `migrations.ts`):

- `sites`: колонки `cloud_function_id TEXT NOT NULL DEFAULT ''`,
  `cloud_function_name TEXT NOT NULL DEFAULT ''` (или отдельная таблица
  `site_functions`; выбор фиксируем при реализации, ключ — `site_id`).
- `site_releases`: колонки `cloud_function_id`, `cloud_version_id`,
  `cloud_version_tag`, `cloud_runtime`, `cloud_memory_mb`, `cloud_timeout_ms`,
  `cloud_package_bucket`, `cloud_package_object`, `cloud_package_sha256`,
  `cloud_deploy_status` (`''|creating|ready|failed|deleting`), `cloud_deploy_error`.
- JSON-режим `site-store.ts` (локальная разработка/тесты) получает те же поля в
  `HostingSite`/`HostingRelease`.
- Функции стора: `setSiteCloudFunction`, `setReleaseCloudDeployment`,
  `getReleaseCloudDeployment(siteId, releaseId)`, `clearReleaseCloudDeployment`.
- Дверь читает привязку по `(siteId, activeReleaseId)` с коротким кэшем в памяти
  (например 5 с) или напрямую из стора; при отсутствии — локальный fallback.

### 4.5. Исполнитель в коде

Новый модуль `server/src/functions/cloud/`:

- `config.ts` — чтение env/панели: `YANDEX_FUNCTIONS_ENABLED` (`0` по умолчанию),
  `YANDEX_FUNCTIONS_FOLDER_ID` (по умолчанию `YANDEX_FOLDER_ID`),
  `YANDEX_FUNCTIONS_SA_KEY` / `YANDEX_FUNCTIONS_SA_KEY_FILE`,
  `YANDEX_FUNCTIONS_BUCKET` (по умолчанию `PLATFORM_S3_BUCKET`),
  `YANDEX_FUNCTIONS_PREFIX` (`functions-packages`),
  `YANDEX_FUNCTIONS_SITE_SLUGS` (allowlist для пилота),
  `YANDEX_FUNCTIONS_FALLBACK_LOCAL` (`1` на время перехода),
  `YANDEX_FUNCTIONS_CACHE_TTL_SECONDS` (если решим поднять TTL кэша двери).
- `iam.ts` — обмен ключа сервисного аккаунта на IAM-токен (JWT PS256), кэш токена до
  истечения, повтор при 401, общий код подхода с `auth/yandex-notify.ts`.
- `api.ts` — REST-клиент:
  - `POST https://serverless-functions.api.cloud.yandex.net/functions/v1/functions`
    (создать функцию, `folderId`, `name`, `labels`);
  - `GET .../functions?folderId=...` / `GET .../functions/{id}`;
  - `POST .../functions/v1/versions` (`functionId`, `runtime: "nodejs22"`,
    `entrypoint: "index.handler"`, `resources.memory` в байтах строкой,
    `executionTimeout: "Ns"`, `package.bucketName/objectName/sha256`,
    `logOptions`);
  - `GET https://operation.api.cloud.yandex.net/operations/{id}` — ожидание операции
    с таймаутом и повтором;
  - `POST .../versions/{versionId}:setTag` (`{ "tag": "r-..." }`);
  - `POST .../versions/{versionId}:removeTag` и `DELETE .../versions/{versionId}` —
    уборка; `DELETE .../functions/{id}` — удаление функции сайта;
  - `POST https://functions.yandexcloud.net/<functionId>?tag=<tag>` — вызов с
    `Authorization: Bearer <IAM>`, `Content-Type: application/json`,
    `AbortSignal.timeout(timeoutMs + 5000)`;
  - ошибки: 401 → обновить токен; 403/404 — понятная ошибка с `requestId` из ответа
    (без секретов); 429/503 — `FunctionCapacityError` (503 + `Retry-After: 1`);
    502/504 — `FunctionInvokeError` 502/504; тело ошибки Yandex обрезать и
    вычищать секреты.
- `executor.ts` — `invokeSiteFunction(input)`: выбирает cloud/local по конфигу,
  allowlist и наличию привязки; `acquireSlot` для облака не нужен (лимиты Yandex
  сами ограничивают параллелизм), но `requestGate` ноды и лимиты двери остаются.
  При `FALLBACK_LOCAL=1` и ошибке облака (сеть/5xx) можно повторить локально, если
  локальный бандл ещё лежит в релизе; по умолчанию на пилоте — включить, после
  перевода — выключить.
- `package.ts` — сборка ZIP для облака: router, `package.json`, `manifest.json`,
  бандлы; запись ZIP во временный файл/буфер, sha256, загрузка в S3 (через
  существующий `object-store.ts`/`PLATFORM_S3_*`), ключ объекта
  `functions-packages/<siteId>/<releaseId>.zip`; удаление старого объекта.
- `deploy.ts` — `deploySiteFunctions({ site, releaseId, manifest, builtDir })`,
  `removeReleaseDeployment`, `removeSiteFunction`; вызывается из `publisher.ts` и
  уборки.
- `adapter/` — код, который кладётся в ZIP:
  - `router.mjs` (или генерируемый `index.js`): читает `manifest.json`, принимает
    событие HTTPS-вызова Yandex (`event.body`, при `isBase64Encoded` декодирует),
    разбирает конверт, находит функцию/задание, ставит env, импортирует
    `./functions/<name>/index.mjs` или `./jobs/<name>/index.mjs`, вызывает
    `handler`, нормализует ответ (как `preview-runtime.mjs`), ловит ошибки и
    возвращает внешний HTTP-ответ `{ statusCode: 200, headers, body: JSON.stringify(envelope) }`;
  - env из конверта: только безопасные имена (как `safeEnv` в `invoke.ts`),
    `WEBNESTDEV_*`/`PATH`/`NODE_OPTIONS` не переопределяются; при смене env между
    вызовами на тёплом экземпляре — перезагрузка модуля функции (или сброс кэша
    модулей по хэшу env);
  - секреты вычищаются из текста ошибок; наружу отдаётся только безопасное
    сообщение;
  - `CA` клиентской БД: если в env есть `CLIENT_DB_CA_PEM_B64`/`CLIENT_DB_CA_FILE`,
    записать CA в `/tmp/webnestdev-db-ca.crt` и заменить путь в `DATABASE_URL` на
    этот файл; если `DATABASE_URL` указывает на приватный хост, заменить хост на
    публичный `CLIENT_DB_PUBLIC_HOST` (см. раздел 6), не логируя строку.

Изменения в существующих файлах:

- `host-server.ts`: `invoke`/`acquireSlot` берутся из `executor.ts` (или deps
  остаются, но default `invoke` — диспетчер); для cloud не вызывать
  `functionLimiter.acquire`; лог/метрики различают local/cloud; при отсутствии
  привязки — local fallback.
- `background-jobs-run.ts`: выбирать исполнителя по релизу задания; если cloud —
  вызвать `invokeSiteFunction` с `action: "job"`.
- `build.ts`: параметр `target` (по умолчанию `node22` для облачной сборки, либо
  общий `node22` после проверки); точка входа `index.handler`; сборка router и
  пакета — в `cloud/package.ts`.
- `publisher.ts`: встроить шаги 4.3; при `static-functions` без включённого облака
  оставить локальный путь; `pruneOldReleases`/удаление сайта/проекта вызывают
  облачную уборку.
- `reconcile.ts`: подобрать «зависшие» `cloud_deploy_status=creating/deleting` и
  удалить лишние версии/теги/объекты S3.
- `platform-env.ts`: новая группа `functions` (или `yandex-functions`) с ключом
  `YANDEX_FUNCTIONS_SA_KEY` (json-key), `YANDEX_FUNCTIONS_SA_KEY_FILE` (path),
  `YANDEX_FUNCTIONS_FOLDER_ID`, `YANDEX_FUNCTIONS_BUCKET`, `YANDEX_FUNCTIONS_ENABLED`,
  `YANDEX_FUNCTIONS_SITE_SLUGS`; ключ не показывать в логах и ответах.
- `docker-compose.yml`: пробросить новые переменные в API и job-worker (и в
  override обеих нод, если они задаются там).
- `.github/workflows/deploy.yml`: пробросить секрет
  `YANDEX_FUNCTIONS_SA_KEY_JSON` в файл
  `/var/lib/webnestdev/secrets/yandex-functions-sa-key.json` (права 600) на обе
  ноды (в двух местах: обычный деплой и раннер), плюс переменные
  `YANDEX_FUNCTIONS_FOLDER_ID` и `YANDEX_FUNCTIONS_ENABLED`; пустой секрет не
  должен стирать уже настроенное.
- `server/src/hosting/types.ts`, `site-store.ts`, `paths.ts` — поля привязок.
- Тесты (unit, без реального Yandex): `cloud/config.test.ts`,
  `cloud/iam.test.ts`, `cloud/api.test.ts` (подменённый fetch/operation),
  `cloud/package.test.ts` (ZIP содержит router, `package.json`, бандлы; manifest
  без секретов), `cloud/executor.test.ts` (выбор cloud/local, ошибки 429/503/504,
  fallback), `host-server` тесты с подменённым invoke, `publisher` тесты с
  подменённым deploy, `prune` с подменённой уборкой, `site-store` тесты новых
  полей, `schema/runner.test.ts`.
- `docs/PRODUCTION_STATE.md`: обновить после выкатки (этап 1+).

### 4.6. Контракт конверта (черновик)

Запрос двери → облако:

```json
{
  "v": 1,
  "kind": "http",
  "functionName": "orders",
  "request": {
    "method": "POST",
    "path": "/api/orders",
    "query": { "x": "1" },
    "search": "?x=1",
    "headers": { "content-type": "application/json" },
    "bodyBase64": "..."
  },
  "env": { "DATABASE_URL": "...", "OTHER": "..." }
}
```

Для задания: `"kind": "job"`, `"functionName": "<имя задания>"`, тело — payload.
Ответ облака → дверь (внутри внешнего HTTP 200 от Yandex):

```json
{
  "ok": true,
  "status": 200,
  "headers": { "content-type": "application/json" },
  "bodyBase64": "...",
  "jobs": [{ "name": "notify", "payload": {}, "idempotencyKey": "..." }]
}
```

Ошибка: `{ "ok": false, "error": "<без секретов>" }`; дверь превращает её в
`FunctionInvokeError` 502 (или 504 при таймауте).

Ограничения конверта:

- запрос: 1 МиБ тело → ~1,37 МиБ base64 + env ≤ 100 КиБ + заголовки; ниже лимита
  Yandex 3,5 МиБ;
- ответ: 2 МиБ тело → ~2,67 МиБ base64; плюс задания до 10×64 КиБ могут приблизить
  к 3,5 МиБ. В адаптере проверять общий размер JSON ответа (например, не больше
  3 МиБ) и при превышении возвращать понятную ошибку, а не обрыв от Yandex; при
  необходимости снизить максимум тела ответа до 1,5 МиБ для облака;
- env не кладём в переменные версии Yandex (лимит 4 КиБ), только в конверт; значит,
  ротация секретов не требует новой версии функции.

## 5. Yandex Cloud: что нужно от тебя (этап 0)

Сделай по порядку. Ключи и JSON-файлы **не присылай в чат**.

### Шаг 1. Аккаунт, облако и платёжный аккаунт

1. Войди в консоль: https://console.yandex.cloud/ под тем же аккаунтом, где уже
   работают Postbox/SMS (в репозитории уже есть секреты `YANDEX_CLOUD_ID` и
   `YANDEX_FOLDER_ID`).
2. Проверь, что платёжный аккаунт активен (не приостановлен, пробный период или
   платный). Cloud Functions и Object Storage работают только с активным биллингом.
   Если облако уже используется, новый платёжный аккаунт не нужен.
3. Возьми существующее облако и каталог (папку). Если хочешь порядок — создай в этом
   же облаке отдельный каталог с именем `webnestdev-functions` (каталог не влияет на
   квоты: квоты Cloud Functions считаются на облако).
4. Запиши себе **Cloud ID** (`b1g…`) и **Folder ID** (`b1g…`) этого каталога. Они не
   секретные.

### Шаг 2. Сервисный аккаунт и его роли

1. Открой IAM: https://console.yandex.cloud/link/iam (или в каталоге → «Права
   доступа» → «Сервисные аккаунты»).
2. Создай сервисный аккаунт с именем `webnestdev-functions`.
3. Назначь ему роли **на каталог** (Folder), в котором будут функции:
   - `functions.editor` — создавать, обновлять, вызывать и удалять функции и версии;
   - `storage.viewer` — читать объекты бакета при создании версии из S3.
   Если позже понадобится загружать пакеты напрямую от этого аккаунта, добавим
   `storage.uploader` точечно на бакет; сейчас не нужно.
4. Не давай роли `admin`/`editor` на всё облако — только перечисленные на каталог.

### Шаг 3. Авторизованный ключ сервисного аккаунта

1. Открой созданный сервисный аккаунт → вкладка «Ключи» → «Создать новый ключ» →
   «Создать авторизованный ключ».
2. Скачай JSON-файл ключа. В нём есть `id`, `service_account_id` и `private_key`.
   Файл показывается один раз; храни его как пароль.
3. Сохрани ключ в GitHub: репозиторий → **Settings → Secrets and variables →
   Actions → New repository secret**:
   - имя: `YANDEX_FUNCTIONS_SA_KEY_JSON`;
   - значение: всё содержимое JSON-файла целиком.
   Это отдельный секрет от `YANDEX_SA_KEY_JSON` (тот ключ не трогаем: у него роли
   SMS/Postbox/Search).
4. Если ты создал отдельный каталог и его Folder ID отличается от существующего
   секрета `YANDEX_FOLDER_ID`: там же создай **переменную** репозитория (вкладка
   **Variables**) `YANDEX_FUNCTIONS_FOLDER_ID` со значением Folder ID. Если каталог
   тот же — можно ничего не добавлять, код возьмёт `YANDEX_FOLDER_ID`.
5. Пока код выкатки не обновлён, новый секрет просто лежит в GitHub и ни на что не
   влияет. Я добавлю его приём в `deploy.yml` на этапе 1.

### Шаг 4. Бакет для пакетов функций (Object Storage)

Пакет сайта с функциями — ZIP; через консоль Yandex принимает только до 3,5 МБ,
а из Object Storage — до 128 МБ. Поэтому используем бакет.

1. Открой Object Storage в консоли. Проверь, есть ли уже бакет, который использует
   платформа (он задан в `PLATFORM_S3_*` и уже хранит архивы релизов хостинга).
   Если есть — **новый бакет не нужен**: пакеты будем класть в него с префиксом
   `functions-packages/`. Роль `storage.viewer` на каталог уже даёт новому
   сервисному аккаунту чтение из него.
2. Если бакета нет или не хочешь использовать общий: создай в этом же каталоге
   бакет `webnestdev-faas-<Cloud ID>` (стандартное хранилище, доступ **приватный**,
   без публичного доступа и без хостинга сайта). Тогда позже надо будет выдать
   сервисному аккаунту `storage.viewer` на этот бакет и настроить загрузку пакетов
   (отдельный статический ключ или доступ через существующий `PLATFORM_S3_*`) — я
   скажу, что именно, после этапа 1.
3. Никаких публичных ссылок и анонимного доступа к бакету быть не должно.

### Шаг 5. Квоты Cloud Functions

Сейчас по умолчанию: 10 функций на облако, 10 одновременных вызовов на зону
доступности, 10 экземпляров на зону, 20 ГБ RAM на зону. Для ~100 сайтов с функциями
этого мало.

1. Открой квоты: https://console.yandex.cloud/cloud?section=quotas → найди
   **Cloud Functions**.
2. Запроси увеличение (кнопка запроса квот; если формы нет — через поддержку
   https://center.yandex.cloud/support):
   - количество функций в облаке (`serverless.functions.count`): **200**;
   - одновременно выполняемых вызовов всех функций в каждой зоне доступности
     (`serverless.request.count`): **100**;
   - экземпляров функций в каждой зоне доступности (`serverless.workers.count`):
     **100**;
   - суммарный объём RAM всех запущенных функций в каждой зоне
     (`serverless.memory.size`): **100 ГБ**;
   - одновременные операции над функциями/версиями (все функции каталога/облака):
     **100** (на одну функцию хватает 10 — публикации одного сайта и так
     сериализованы).
3. Обоснование для поддержки: «Хостим около 100 сайтов, у каждого одна облачная
   функция (Node.js 22). Ожидаем до 100 одновременных вызовов на зону доступности,
   память экземпляра 128–1024 МБ, средняя 256–512 МБ. Одновременные операции нужны
   на время публикаций». Квоты бесплатны сами по себе; платим только за фактические
   вызовы, ГБ·секунды и трафик.
4. Квоты общие на облако; если у тебя в этом облаке уже есть другие функции —
   учитывай их при запросе.
5. Не запрашивай подготовленные экземпляры (provisioned instances) — мы их не
   используем.

### Шаг 6. Что НЕ надо делать сейчас

- Не создавай API Gateway, домены и сертификаты в Yandex Cloud: вход в функции идёт
  через нашу дверь на ВМ по прямому HTTPS-вызову; свой домен и API Gateway не нужны.
- Не делай функции публичными: они приватные, вызов только с IAM-токеном нашего
  сервисного аккаунта. Публичный URL `functions.yandexcloud.net` без токена должен
  отвечать 403.
- Не включай подготовленные/тёплые экземпляры.
- Не трогай существующий сервисный аккаунт и секрет `YANDEX_SA_KEY_JSON`.
- Не создавай VPC/VPN для базы сейчас: это отдельное решение (раздел 6), и для
  первого теста без БД оно не нужно.

### Шаг 7. Что написать мне после этого

Напиши коротко: «Yandex-шаги сделаны», укажи Folder ID (и Cloud ID, если новый),
имя бакета (если создавал новый), и подтверди, что секрет
`YANDEX_FUNCTIONS_SA_KEY_JSON` сохранён в GitHub Secrets. Сам ключ не присылай.

## 6. Доступ к клиентской БД из Yandex Cloud Functions

Это главный риск перехода: функции с `DATABASE_URL` сейчас ходят на приватные
адреса `10.0.0.4:6432` / `10.0.0.5:6432` (PgBouncer на наших ВМ). Из Yandex Cloud
Functions эти адреса недоступны.

Два варианта:

**Вариант A (рекомендуемый для старта): публичный TLS-вход `db.nestdev.ru:6432`.**
- На нашей стороне нужен публичный адрес с DNS-именем `db.nestdev.ru`, который
  ведёт на PgBouncer (NLB/HAProxy перед `node-1`/`node-2`) и сертификат с SAN
  `db.nestdev.ru` (сейчас в сертификате только IP-адреса). Порт 6432 открыт только
  для TLS, без plaintext; `sslmode=verify-full` и проверка CA обязательны.
- В `CLIENT_DB_PUBLIC_HOST` ставим `db.nestdev.ru`; в облачном адаптере заменяем
  хост в `DATABASE_URL` на публичный (если в секретах ещё старый приватный) и путь
  `sslrootcert=/workspace/.webnestdev-db-ca.crt` на `/tmp/webnestdev-db-ca.crt`,
  куда адаптер пишет CA из защищённого поля конверта. Строки секретов не логируем.
- Плюс: не нужны VPC и VPN, работает сразу для всех сайтов. Минус: PgBouncer
  становится доступен из интернета; защита — TLS verify-full, стойкие пароли
  tenant-ролей, ограничение частоты неудачных логинов, отсутствие доступа к
  административной роли и порту 5432, мониторинг.

**Вариант B: VPC в Yandex Cloud + VPN до нашей сети.**
- В Yandex Cloud создаётся VPC-сеть, подсеть, функция подключается к сети
  (`connectivity.networkId/subnetId`), трафик до `10.0.0.0/24` идёт через
  IPsec/OpenVPN-шлюз (небольшая ВМ в Yandex Cloud или наш роутер), на нашей
  стороне открывается доступ из туннеля к PgBouncer.
- Плюс: база не торчит в интернет. Минус: дополнительная ВМ, сеть, туннель и
  сопровождение; функции без VPC не достучатся, нужен статический NAT/маршруты,
  больше точек отказа. Это отдельная инфраструктурная работа.

Решение: начинаем с пилота **без БД-функций** (статические/публичные API), а для
БД-функций готовим Вариант A. Если ты против публичного TLS-входа — скажи сразу,
тогда планируем Вариант B и добавляем его в этапы. В любом случае код адаптера
делаем так, чтобы адрес БД и CA брались из конверта, а не из файловой системы
контейнера.

Что проверить перед включением БД-функций в облаке:
- DNS `db.nestdev.ru` резолвится в публичный адрес с обеих нод и из интернета;
- TLS-сертификат с SAN `db.nestdev.ru` валиден, `verify-full` проходит;
- PgBouncer принимает tenant-роль, `search_path` её схемы, запись в `public`
  запрещена;
- при отключении `node-1` подключение уходит на `node-2` (или NLB);
- в логах функций и двери нет `DATABASE_URL` и пароля.

## 7. Ограничения Yandex Cloud, которые учесть в коде

- 10 функций на облако по умолчанию → квота 200 (шаг 5).
- 10 одновременных вызовов/экземпляров на зону, 20 ГБ RAM на зону → квоты 100/100/100 ГБ.
  Вызовы распределяются по зонам случайно, ровного деления нет.
- ZIP через консоль — до 3,5 МБ, из S3 — до 128 МБ (распакованный — до 680 МБ).
- JSON запроса и ответа HTTPS-вызова — до 3,5 МБ (см. 4.6).
- Переменные окружения версии — до 4 КБ; поэтому секреты проекта передаём в
  конверте, а не в env версии.
- Время выполнения — до 1 часа; у нас лимиты функций 10–30 с, заданий до 60 с.
- Память — до 8 ГБ на экземпляр; у нас 128–1024 МБ из манифеста.
- Один экземпляр Yandex обрабатывает один вызов одновременно (concurrency не
  включаем); масштабирование — числом экземпляров в пределах квот.
- Тёплых экземпляров нет: первый вызов после простоя — холодный старт. Смягчаем
  кэшем ответов двери (публичные GET) и тем, что кэш живёт на обеих нодах.
- Логи функций уходят в Yandex Cloud Logging (отдельная оплата за объём, обычно
  небольшой); не логировать секреты и тела запросов.
- Ошибки квот/перегрузки Yandex (429/503) дверь отдаёт как 503 с `Retry-After`.

## 8. Этапы работ

### Этап 0. Ты в Yandex Cloud (сейчас)
- Шаги 1–5 из раздела 5; шаг 7 — короткий отчёт мне.
- Критерий готовности: сервисный аккаунт и ключ созданы, ключ в GitHub Secrets,
  Folder ID известен, квоты запрошены/повышены, бакет понятен.

### Этап 1. Код облачного исполнителя (без включения на проде) — ГОТОВ В РАБОЧЕМ ДЕРЕВЕ (24.12.2026)

Что сделано:
- миграция 018 (`site_functions`, `site_release_deployments`) и `hosting/cloud-deployments.ts`;
- `functions/cloud/{config,iam,api,zip,package,deploy,executor}.ts`, `adapters/router.mjs`
  (точка входа `index.handler`, runtime `nodejs22`);
- `build.ts`: цель esbuild по умолчанию `node22` (тот же бандл для Docker и облака);
- `host-server.ts`: облачный вызов не занимает слот локального лимитера, в вызов передаются
  `siteId/slug/releaseId`; `background-jobs-run.ts`: задания идут через тот же диспетчер
  (`kind: "job"`);
- `publisher.ts`: развёртывание в облако до `switchCurrent`/`finishPublish` (при ошибке релиз
  `failed`, старый тег остаётся), уборка при ошибке и в `pruneOldReleases`;
- `reconcile.ts`: доводит зависшие `creating/deleting` старше 10 минут, удаляет функцию
  удалённого сайта;
- `platform-env.ts`: группа «Облачные функции сайтов» (8 ключей);
- `docker-compose.yml`, `deploy.yml`, `vm-deploy.sh`: секрет `YANDEX_FUNCTIONS_SA_KEY_JSON`
  ставится файлом `/var/lib/webnestdev/secrets/yandex-functions-sa-key.json` (600) на node-1,
  в `.env` только путь `YANDEX_FUNCTIONS_SA_KEY_FILE`; переменные
  `YANDEX_FUNCTIONS_ENABLED` (по умолчанию 0), `YANDEX_FUNCTIONS_SITE_SLUGS`,
  `YANDEX_FUNCTIONS_FOLDER_ID` (иначе `YANDEX_FOLDER_ID`), `YANDEX_FUNCTIONS_FALLBACK_LOCAL` (1);
- тесты: 43 новых (config, iam, api, package, router, executor, deploy, store, host-server),
  пройдены 95 точечных серверных тестов, `tsc -p server/tsconfig.json --noEmit` чистый,
  `bash -n deploy/scripts/vm-deploy.sh` и YAML-проверка workflow пройдены.

Что учесть на пилоте (этап 2):
- включить `YANDEX_FUNCTIONS_ENABLED=1` и `YANDEX_FUNCTIONS_SITE_SLUGS=<slug>` (переменные
  репозитория или панель «Ключи сервера»); секрет `YANDEX_FUNCTIONS_SA_KEY_JSON` — в GitHub
  Secrets;
- на node-2 переменных функций пока нет (`YANDEX_FUNCTIONS_ENABLED=0`) — пилот идёт на node-1,
  node-2 на это время отдаёт релиз локальным Docker-бандлом (он остаётся в архиве релиза до
  этапа 5); перед этапом 4 синхронизировать ключ и переменные на node-2 (`node2-sync.sh`);
- сервисный аккаунт `webnestdev-functions` должен читать пакеты из существующего бакета:
  роль `storage.viewer` на каталог функций помогает, только если бакет в том же каталоге;
  иначе выдать `storage.viewer` на сам бакет;
- функция `wnd-site-<siteId>` создаётся API при публикации; созданная вручную функция из
  консоли (проверка `Hello World`) в работе не участвует и её можно удалить;
- `PLATFORM_S3_*` должен быть настроен (пакеты кладутся в `PLATFORM_S3_BUCKET` с префиксом
  `<PLATFORM_S3_PREFIX>/functions-packages/`).

Исходный план этапа 1:
- Миграция 018, поля в `site-store.ts`, `types.ts`.
- `functions/cloud/{config,iam,api,package,deploy,executor}.ts`, адаптер/router.
- `build.ts` (`target: node22`, сборка ZIP), `publisher.ts`, `pruneOldReleases`,
  `reconcile.ts`, `host-server.ts`, `background-jobs-run.ts`.
- `platform-env.ts`, `docker-compose.yml`, `deploy.yml` (секрет и переменные на
  обе ноды), тесты.
- Проверки: `node_modules/.bin/tsc -p server/tsconfig.json --noEmit`, точечные
  серверные тесты (`functions/cloud/*`, `host-server`, `publisher`, `prune`,
  `site-store`, `schema/runner`). Коммит/выкатка — по твоей команде; на проде
  `YANDEX_FUNCTIONS_ENABLED=0`, поведение не меняется.
- Критерий: тесты и typecheck зелёные, прод работает как раньше.

### Этап 2. Пилот на одном тестовом сайте (без БД)
- Включить `YANDEX_FUNCTIONS_ENABLED=1` и `YANDEX_FUNCTIONS_SITE_SLUGS=<тестовый
  сайт>` на одной ноде/окружении (или через панель ключей).
- Опубликовать тестовый сайт с функциями: GET с кэшем, POST, заголовки, cookies,
  фоновое задание, лимиты, 404/405, ответ >2 МиБ (ошибка), холодный старт.
- Проверить в облаке: функция приватная (без токена 403), версия с тегом
  `r-<releaseId>`, логи без секретов, старая версия остаётся после публикации,
  откат возвращает старую версию.
- Проверить откат флага на local: сайт снова идёт через Docker.
- Критерий: все сценарии пилота пройдены, замечаний нет.

### Этап 3. Клиентская БД для облачных функций — КОД ГОТОВ (24.12.2026), НУЖНЫ ШАГИ В КОНСОЛЯХ

Выбран Вариант A: публичный TLS-вход `db.nestdev.ru:6432` через NLB → PgBouncer обеих нод →
текущий primary (PgBouncer на standby уже смотрит на соседа, см. `failover.py`).

Что сделано в коде:
- `functions/cloud/db-env.ts`: если в env функции есть `DATABASE_URL`, в конверт облачного
  вызова добавляются `CLIENT_DB_PUBLIC_HOST` (`CLIENT_DB_CLOUD_HOST` или `db.nestdev.ru` по
  умолчанию) и `CLIENT_DB_CA_PEM_B64` (публичный CA из `CLIENT_DB_CA_FILE`, по умолчанию
  `/var/lib/webnestdev/secrets/pg-ca.crt`). Строка подключения не логируется; CA — не секрет.
- `adapter/router.mjs` (был готов на этапе 1): приватный хост в `DATABASE_URL` заменяется на
  `CLIENT_DB_PUBLIC_HOST`, CA пишется в `/tmp/webnestdev-db-ca.crt`, `sslrootcert` переводится
  на этот путь;
- `pki_kms.py` и `pg_pki.sh`: в лист ноды добавлен SAN `DNS:db.nestdev.ru` (подпись тем же CA);
  `switch_node` после смены листа делает `reload pgbouncer` (SIGHUP, без разрыва соединений);
- ключ `CLIENT_DB_CLOUD_HOST` добавлен в панель «Ключи сервера» (группа «Облачные функции
  сайтов»); пусто — используется `db.nestdev.ru`;
- тесты: `db-env.test.ts`, `config.test.ts`, `executor.test.ts` (конверт с полями БД),
  `deploy/pki-kms/test_pki_kms.py` (SAN с `db.nestdev.ru`).

Шаги в консолях (один раз, до повторной публикации сайта):
1. **MWS NLB** `webnestdev-nlb-main`: добавить TCP-листенер `6432` на ту же target group
   (`node-1`, `node-2`), health check — TCP `6432` (или оставить общий). Если NLB не может
   достучаться до нод по 6432 — открыть 6432 для NLB в группе безопасности MWS.
2. **DNS reg.ru**: `A db → 178.236.27.102`, TTL 300.
3. **GitHub Actions → PostgreSQL PKI via Yandex KMS → Run workflow**: `mode=rotate`,
   `confirm=ROTATE` — перевыпустит листья обеих нод с SAN `db.nestdev.ru` тем же CA
   (доверие и строки проектов не меняются), PgBouncer перечитает лист.
4. Проверка снаружи (не с нод): `openssl s_client -connect db.nestdev.ru:6432
   -starttls postgres -verify_hostname db.nestdev.ru -CAfile pg-ca.crt` → код 0; обычный
   текст без TLS → `ERROR SSL required`.
5. После этого — повторная публикация сайта пилота (создастся облачная функция и версия).

Критерий: БД-функция работает из облака (чтение/запись/отказ в `public`), секреты не
светятся в логах; при отказе одной ноды подключение идёт через вторую (NLB).

### Этап 4. Перевод сайтов и выкатка на обе ноды
- Расширить allowlist на все сайты (или пустой список = все), выкатить на
  `node-1` и `node-2`, проверить `deploy` и `production-ci`, `/api/health`.
- Наблюдать: ошибки 5xx, 429/503 от Yandex, холодные старты, latency, расход квот.
- Критерий: 100 сайтов с функциями (или текущий объём) работают в облаке, локальные
  контейнеры функций на проде не запускаются для облачных релизов.

### Этап 5. Уборка и экономия
- После стабилизации: убрать бандлы функций из архива релиза (оставить манифест),
  уменьшить/выключить локальный fallback, обновить документацию и
  `docs/PRODUCTION_STATE.md`.
- Критерий: архив релиза не дублирует облачный пакет; откат на local остаётся
  возможным только намеренно (флаг).

## 9. Проверка и откат

- Флаги: `YANDEX_FUNCTIONS_ENABLED=0` — всё как раньше (локальные контейнеры);
  `YANDEX_FUNCTIONS_SITE_SLUGS` — пилот только на перечисленных сайтах;
  `YANDEX_FUNCTIONS_FALLBACK_LOCAL=1` — при сбое облака пробовать локальный бандл
  (пока бандлы лежат в релизе).
- Быстрый откат: выключить флаг в панели ключей/окружении и перезапустить API (или
  выкатить предыдущий образ). Релизы и привязки в БД остаются; сайт продолжает
  работать локально, пока бандлы есть на диске/S3.
- Проверять после каждой выкатки в `main`: GitHub Actions `deploy` и
  `production-ci`, затем `build` в `/api/health` (см. правила эксплуатации).
- Точечные тесты сервера — до выкатки; `tsc -p server/tsconfig.json --noEmit` из
  корня — обязательно.

## 10. Риски и открытые вопросы

1. **Публичный доступ к PgBouncer** (Вариант A): нужно решение и проверка
   безопасности; до этого облачные функции с БД не включаем.
2. **Сертификат `db.nestdev.ru`**: текущий сертификат выписан на IP; нужен новый с
   DNS SAN и обновление CA/строк подключения.
3. **Холодные старты**: без тёплых экземпляров первый запрос может быть медленнее;
   кэш двери снижает эффект для публичных GET. Если станет проблемой — вернёмся к
   вопросу платных подготовленных экземпляров отдельно.
4. **Лимит 3,5 МБ JSON**: большие ответы функций (близко к 2 МиБ) + задания могут
   не влезть; адаптер должен проверять размер и отдавать понятную ошибку.
5. **Квота 10 функций**: без повышения квоты пилот возможен (1–2 функции), массовый
   перевод — только после повышения.
6. **Python-функции**: `buildFunctions` сейчас отклоняет runtime `python`
   (`build.ts`), в FaaS тоже только Node.js 22.
7. **Стоимость**: считается по факту; тёплых экземпляров нет, поэтому постоянной
   оплаты простоя нет. После пилота снимем фактические цифры и заложим в тарифы.
8. **Секреты в логах**: адаптер и дверь обязаны вычищать env и `DATABASE_URL` из
   ошибок; отдельный тест на это.
9. **Совместимость Node 22**: код сайтов, собранный под Node 24+, может использовать
   недоступные API; сборка с `target: node22` и пилот покажут; при необходимости
   ограничим допустимые API или поднимем runtime, когда Yandex его добавит.

## 11. Ссылки

- Квоты и лимиты Cloud Functions: https://yandex.cloud/ru/docs/functions/concepts/limits
- Список квот: https://yandex.cloud/ru/docs/quota-manager/all-quotas
- Создать версию функции: https://yandex.cloud/ru/docs/functions/operations/function/version-manage
- REST CreateVersion: https://yandex.cloud/ru/docs/functions/functions/api-ref/Function/createVersion
- REST SetTag: https://yandex.cloud/ru/docs/functions/functions/api-ref/Function/setTag
- Вызов приватной функции: https://yandex.cloud/ru/docs/functions/operations/function/auth
- Роли Cloud Functions: https://yandex.cloud/ru/docs/functions/security/index
- Пример ESM-функции Node.js: https://yandex.cloud/ru/docs/lockbox/tutorials/nodejs-cron-restart-vm
- Клиентская БД: `docs/CLIENT_DATABASE_PLAN.md`
- Хостинг и функции: `docs/STATIC_HOSTING_PROGRESS.md`, `server/src/functions/`
