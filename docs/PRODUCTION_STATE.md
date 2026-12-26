# Состояние production и оперативная память

Дата среза: **18.12.2026, 10:40 UTC**. Документ фиксирует факты, которые нельзя терять
между сессиями.
Секреты здесь не хранятся: только имена переменных, пути и способы проверки.

**26.12.2026, 09:35 UTC — ускорение индексации: свежий lastmod, image-sitemap, короткие title/description, ссылки на статьи с главной.**
Правки закоммичены 26.12.2026, 10:35 UTC и отправлены push в `main` (выкатка идёт через workflow `deploy`). Что сделано:

- `scripts/page-lastmod.mjs`: дата изменения страницы берётся из истории git (для страниц из общих
  файлов данных — по строкам блока через `git blame`), затем сливается с датой из данных. В CI
  (`deploy.yml`, checkout с `fetch-depth: 0`) карта считается до сборки образа и передаётся
  аргументом `PAGE_LASTMOD`; `scripts/prerender.mjs` применяет её к sitemap и JSON-LD. Без git
  остаются даты из данных. Тест: `node --test scripts/page-lastmod.test.mjs`.
- `src/site/sitemap.ts`: обложки страниц добавлены в sitemap (`xmlns:image`, `image:image`), 22 image-записи.
- `src/site/routes.ts`, `src/features/landing-pages/landing-pages.ts`, `src/features/blog/blog-posts.ts`,
  `src/lib/legal.ts`: заголовки 20–60 знаков, описания 70–160 знаков; у `/blog` и `/legal` — новые
  заголовки с ключевыми словами; у длинных статей — `seoTitle`. Тесты в `routes.test.ts` и
  `landing-pages.test.ts` проверяют длину.
- `src/features/landing/LandingScreen.tsx`: блок «Свежие статьи» с тремя последними статьями блога
  (ссылки с главной на `/blog/<slug>`); стили — `landing-pages.css` (`.lp-posts`).
- Проверено: `npm run build` — 42 страницы, sitemap.xml — 40 адресов, 22 image-записи; все
  индексируемые страницы в `dist` укладываются в лимиты title/description; `tsc -b --noEmit` — 0;
  точечные vitest — 28/28; `node --test scripts/page-lastmod.test.mjs` — 3/3; biome — 0.
- В кабинетах вручную (кодом не делается): Яндекс Вебмастер — привязать Метрику и включить «Обход
  по счётчикам», переобход важных страниц, проверить `sitemap.xml`; Google Search Console —
  проверить отправку `sitemap.xml` и запросить индексирование ключевых страниц.

**25.12.2026, 20:10 UTC — маршрут API панели выкачен и проверен на node-1 и node-2; выбор сохраняется в админке.**
Выкачено push в `main` (`fa3f032d`, `d0275491`, `357d02f5`); workflow `deploy` #573 и #574,
`production-ci` #636 и #637 — `success`. `build` на `node-1`, `node-2` и в `/api/health` —
`357d02f5a20dacbebc8efbca1de306c638a88648`, `/api/ready` — 200.

- На живой проверке нашлась ошибка: `getPlatformEnv` читает кэш процесса, поэтому `GET` на соседней
  ноде возвращал «выбора нет», а `PUT` мог опираться на устаревший выбор. Исправлено в `357d02f5`:
  `refreshPlatformEnv()` перед чтением в `buildView`, `PUT` и `syncPanelApiMapOnStartup`; добавлен тест.
- Проверка через временную сессию администратора (создана и удалена после теста, файл токена удалён):
  без входа — 401; `PUT` без `confirm` — 400 `BAD_REQUEST`; неизвестная нода — 400 `UNKNOWN_TARGET`;
  выбор `node-2` → оба Caddy отвечают API `node-2` (`localNodeId=node-2`); выбор `node-1` → оба Caddy
  отвечают API `node-1` (Caddy `node-2` идёт на `10.0.0.4:8787`), в ответе `warning` про `draining`
  `node-1`; выключение (`target: null`) → каждая нода отвечает локально (`node-2` — несмотря на
  `PANEL_API_VIA_NODE1=1`); без сохранённого выбора и с пустым map `node-2` снова уходит на API `node-1`
  по `PANEL_API_VIA_NODE1=1`, `node-1` — локально. `panel-api.map` на обеих нодах совпадает; Caddy
  перечитывает его в пределах таймера (~30 с).
- Итоговое состояние: `PANEL_API_ROUTE` сохранён с `target: "node-1"`; `panel-api.map`: `node-1 "local"`,
  `node-2`/`node-3` — `"10.0.0.4:8787"`, `default "local"`. Оба Caddy (проверено `GET` через каждый)
  отвечают API `node-1`. `PANEL_API_VIA_NODE1=1` в `node2.env` оставлена, но перекрыта сохранённым выбором.
- Безопасность на выкаченной сборке: тесты из образа `node-1` — `access-core` (отказ при сбое поиска
  компании), `path-guard` (10 тестов) и `admin-panel-api-route` — 12/12; в `caddy-map` 3/4 (проверка
  файла `deploy/Caddyfile` в образе не идёт — в образе нет каталога `deploy`; в CI она прошла).
- Замечания по нодам: `node-1` в реестре `draining`; `node-3` числится `online`, но health-check Caddy
  на `10.0.0.6:8787` не проходит (таймаут). Эти статусы не менялись.

**25.12.2026, 18:34 UTC — маршрут API панели выбирается в удалённой админке (код готов, ждёт выкатки).**
Пока не выкачено и не включено; текущий прод работает по записи ниже (`PANEL_API_VIA_NODE1=1` на `node-2`).

- Выбор в админке: `GET/PUT /api/admin/nodes/panel-api-route` (`server/src/routes/admin-panel-api-route.ts`,
  `server/src/panel-api/`): `target` = id ноды (`node-1`, `node-2`, `node-3`) или `null` — выключено.
  Контракт и тексты экрана — `docs/ADMIN_API.md`, раздел 7.11.2. Админ-приложение отдельное,
  экран в нём добавляется по этому контракту; веб-панель не меняется.
- Хранение: общий секрет платформы `PANEL_API_ROUTE` (скрыт в каталоге ключей); API пишет
  map-файл `panel-api.map` в `CUSTOM_DOMAINS_CADDY_DIR`; таймер `webnestdev-caddy-reload` уже
  хеширует `*.map` и перечитывает Caddy на всех нодах в пределах ~30 с. Выкатка ничего не
  делает с выбором: без сохранённого выбора работает прежняя `PANEL_API_VIA_NODE1` (как сейчас).
- `deploy/Caddyfile`: `import /etc/caddy/custom/panel-api.map` в блоке панели; отдельные
  статические `handle` для `10.0.0.4:8787`, `10.0.0.5:8787`, `10.0.0.6:8787` (активный
  health-check `/api/ready` Caddy не работает для upstream-placeholder'а), второй upstream —
  локальный `webnestdev-server:8787`. Старый `handle` для `PANEL_API_VIA_NODE1=1` остался для
  случая, когда выбор ещё не сохранён (`{panel_api_upstream}` пуст, нода не `node-1`).
- Ноды: `deploy/node2/docker-compose.override.yml` публикует `10.0.0.5:8787:8787` и
  `WEBNESTDEV_NODE_ID: node-2` в `caddy`; `deploy/node1/...` — `WEBNESTDEV_NODE_ID: node-1`;
  `node-3` получает то же из override `node-2` (sed). `WEBNESTDEV_TRUSTED_PROXIES` на node-2:
  `172.30.0.0/24,10.0.0.4,10.0.0.5,10.0.0.6`.
- Выкатка создаёт `panel-api.map` по умолчанию (`vm-deploy.sh`, `node2-sync.sh`).
- Проверено до выкатки (25.12.2026, 18:20–18:35 UTC, на `node-1`, образ `caddy:2.11.8-alpine`):
  полный `deploy/Caddyfile` — `Valid configuration` для map «не сохранён», «выбран node-1»,
  «выключено»; функционально — `node-2` с `PANEL_API_VIA_NODE1=1` и пустым map уходит по
  старому маршруту на node-1, `node-1` — локально; сохранённый выбор важнее переменной;
  `docker compose config` для node-1/node-2/node-3 — нужные env/порты сливаются верно;
  `panel-api` тесты и `tsc -p server/tsconfig.json --noEmit` — зелёные.
- После выкатки: открыть в админке экран маршрута (выбор «node-1», затем «выключено» и снова
  «node-1»), проверить `https://nestdev.ru/api/version` и `GET` ответ; затем можно убрать
  `PANEL_API_VIA_NODE1=1` из `node2.env` — сохранённый выбор главнее.

**25.12.2026, 17:13 UTC — API панели направлен на `node-1` с `node-2` (переключается `PANEL_API_VIA_NODE1`).**
Выкачено 25.12.2026, 17:21–17:25 UTC, сборка `d8238377`; на `node-2` переключатель включён в 17:28 UTC.

- API `node-1` опубликован по приватной сети: `10.0.0.4:8787` (только между нодами, плюс
  прежний `127.0.0.1:8787`). Доступность с `node-2` проверена временным слушателем: `200`.
- `deploy/Caddyfile`, блок домена панели: при `PANEL_API_VIA_NODE1=1` Caddy отправляет API
  на `10.0.0.4:8787` и держит локальный `webnestdev-server:8787` вторым upstream
  (`lb_policy first`, health `/api/ready` каждые 3 с, `lb_try_duration 3s`). На стенде
  проверено: живой первый upstream отвечает; после его остановки первый же запрос уходит
  на второй за ~1 с; после возврата первого трафик возвращается через пару проверок (~4 с).
  Переменная пустая или `0` (значение по умолчанию) — прежнее поведение, без обращений
  к `node-1`.
- Переменная проброшена в `docker-compose.yml` (caddy) и `deploy/node2/docker-compose.override.yml`
  (caddy) со значением по умолчанию `0`. `node-3` получает то же через свой override.
- `node-1`: в `WEBNESTDEV_TRUSTED_PROXIES` добавлены `10.0.0.5,10.0.0.6` — Caddy соседних нод
  ходит на API по приватной сети; без этого все клиенты выглядели бы как адрес прокси.
- Проверка конфигурации: `caddy validate` с `PANEL_API_VIA_NODE1=1`, `0`, пустой и без
  переменной — `Valid configuration`; `docker compose config` для node-1 и node-2 — слияние
  портов и env верное. Проекты, превью, терминалы и БД остаются на своих нодах; меняется
  только путь запросов API панели.

Включено на `node-2`: в `/home/ubuntu/webnestdev/src/node2.env` добавлена строка
`PANEL_API_VIA_NODE1=1`, caddy пересоздан (`docker compose --env-file runtime.env
--env-file node2.env -f docker-compose.yml -f docker-compose.override.yml up -d --no-deps caddy`).
Проверено 25.12.2026, 17:30 UTC: caddy `node-2` держит соединение `10.0.0.4:8787`, запрос
`https://nestdev.ru/api/version` через caddy `node-2` попал в лог API `node-1` (`host: nestdev.ru`),
а локальный API `node-2` внешних запросов не получил; `/api/ready` и `/api/version` на обеих
нодах и публичный — `200`, `build` `d8238377`. В админке `localNodeId = node-1` не проверялся
(нужен вход администратора) — смотреть вручную.

Как включить на другой ноде (после выкатки): дописать `PANEL_API_VIA_NODE1=1` в env-файл
этой ноды (`node2.env` на `node-2`, `node3.env` на `node-3`) и пересоздать caddy той же командой.

Как отвязать: убрать строку `PANEL_API_VIA_NODE1=1` (или поставить `=0`) в том же env-файле
и пересоздать caddy той же командой. Выкатка не нужна; переменной нет или она пустая —
прежнее поведение. Аварийно Caddy сам уходит на локальный API `node-2`, если `node-1` не
проходит health-check. Порт `10.0.0.4:8787` при отвязке можно оставить: без переменной
Caddy его не использует.

**25.12.2026, 14:48 UTC — primary возвращён на `node-1`, `node-2` снова standby.**
`node-1` не выключали: его PostgreSQL был остановлен при switchover. Rejoin в 14:46:48–14:46:56
(`standby.sh 10.0.0.5 5433 node1`), streaming, лаг 0. Плановый switchover `node-2 → node-1`
через `control.py`: `requested` 14:47:32 → `target_ready` 14:47:35 → `source_stopped`
14:47:44 → `promoted` 14:47:45. Проверено: `node-1` — `pg_is_in_recovery()=f`, temp insert/
select проходит, `archive_mode=on`, `pg_stat_archiver` — 6 архивов, 0 ошибок, `/api/ready` на
обеих нодах и публичный — 200, `build` `c7086628`. Затем rejoin `node-2` в 14:48:05–14:48:14
(`standby.sh 10.0.0.4 5433 node2`), слот `node2` создан, streaming, лаг 0. Снимки HA: `node-1`
primary/done, `node-2` standby/passive. Gluster: `quorum-type=auto` на `data`/`sites`/`sandboxes`,
`heal ... info` — 0 записей.

**25.12.2026, 13:20 UTC — разобран повторный алерт «нет свежего standby: node-2».**
После выкатки `a673edc` письмо снова сообщило: «Резервная нода: 0 при пороге 1 (нет свежего
статуса: node-2)» и «HA-контроллер: 1 при пороге 0 (нет свежего статуса: node-2)». По логам
причина — окно выкатки: API на node-1 поднялся в 12:51:37 UTC и через 30 с сделал первую
проверку, а HA-скрипты и `status.py` на node-2 обновились только в 12:55:50 UTC (failover
перезапущен после контейнеров). В эти минуты node-2 ещё писал снимок старым `os.replace`, а
node-1 читал его через FUSE/Gluster и получал устаревшее содержимое. Сейчас на обеих нодах
`collectHaChecks` внутри контейнеров возвращает `replication/standby/controller = true`, снимок
node-2 обновляется каждые ~6 с, чтение после 150 с простоя тоже свежее; `gluster volume heal
data info` — 0 записей. Чтобы окно выкатки и лаг чтения не давали ложных писем:
- первый цикл алертов после старта API — через 5 минут, а не через 30 с (`alerts.ts`);
- устаревший снимок перечитывается до 3 раз с шагом 300 мс (`ha.ts`);
- порог свежести снимка `haStatusMaxAgeSeconds` — 180 с вместо 60 (проверка всё равно раз в
  5 минут, а такт контроллера может занять до ~60 с при таймауте `docker inspect`).

**24.12.2026, 21:00 UTC — разобраны алерты «Сбой платформы» и 502 внешней проверки.**
Причины по логам: (1) 06:17 UTC `unattended-upgrades` обновил `libc6`/`locales`, и
`needrestart` в режиме `a` перезапустил glusterd, PostgreSQL, containerd, haproxy и
failover-контроллер; FUSE-моунты `/var/lib/webnestdev/*` на ~40 с отдали ESTALE.
(2) 15:39:40 UTC контроллер node-1 перезаписывал `ha-status-node-1.json` через
`os.replace`, меняя inode/gfid; FUSE node-2 кэшировал старый gfid и получал
`Stale file handle`/`ENOENT`, поэтому health видел «нет снимка: node-1» и слал push/письмо.
(3) 07:17:57 UTC письмо external-watch о 502 совпало с выкаткой (пересоздание контейнеров),
а не с отказом платформы.
Исправлено в рабочем дереве (в сервер вступит после коммита/выкатки): `deploy/ha/status.py`
пишет снимок на месте с дополнением до 1024 байт (inode/gfid не меняются);
`server/src/health/ha.ts` — 5 попыток чтения с шагом 50 мс; `deploy/ha/needrestart-webnestdev.conf`
(`$nrconf{restart} = 'l'`) ставится в `/etc/needrestart/conf.d/` скриптами установки;
`deploy/monitoring/external-watch.sh` повторяет проверку через 3 с при не-200;
`server/src/functions/response-cache.ts` кеширует read-only GET-функции по умолчанию, даже
если шаблон отвечает `cache-control: no-store` (при `private`, Set-Cookie и credential-заголовках
запись по-прежнему запрещена); `server/src/organizations/store.ts` упорядочивает журнал JSON
по индексу при равном `at` (флак CI `audit-export.test.ts`).
На нодах вручную уже применены и проверены: `/opt/webnestdev-ha/status.py` (inode снимков
постоянный, обновление каждые 5 с, `Stale file handle` после 20:56:50 UTC нет), конфиг
needrestart загружается (`needrestart -v -b`), external-watch с повтором установлен на node-2.
Проверки: 36 серверных тестов pass, `tsc` pass, 3 Python-теста pass, `bash -n` pass.
Кэш на живом `/api/content` ещё не даёт HIT до выкатки правки про `no-store`.

**19.12.2026, 21:35 UTC — добавлен IndexNow для ускорения индексации в Яндексе и Bing.**
Ключ `2cbb45e8848bea640808247eb2cbd858` лежит в `public/2cbb45e8848bea640808247eb2cbd858.txt`
(публичный адрес `https://nestdev.ru/2cbb45e8848bea640808247eb2cbd858.txt`). Скрипт
`scripts/indexnow.mjs` берёт адреса из `dist/sitemap.xml`, проверяет, что прод отдаёт файл
ключа, и отправляет список POST-запросом в `https://api.indexnow.org/indexnow` (до 10 000
адресов за запрос, повторы при 429/5xx). Workflow `deploy` запускает его в job `deploy`
после раскатки на все ноды и только при push в `main`; сбой шага не отменяет выкатку
(`continue-on-error`). Google IndexNow не поддерживает. Проверка вручную после выкатки:
`node scripts/indexnow.mjs --dry-run` и статус шага `Notify IndexNow` в Actions.

**19.12.2026, 20:30 UTC — GitHub Actions работает; push в `main` сам выкатывает прод.**
Коммит `9d7387d` (SEO-каркас, посадочные, витрина `/showcase`, `noindex` для входа и
регистрации) отправлен в `main`; GitHub Actions для него запустил `production-ci` (success),
`CI` и `deploy` (сборка образа, тесты, публикация в GHCR и раскатка на `node-1`, `node-2`,
выключенная `node-3` пропускается). Ручная выкатка не требуется: после пуша в `main` нужно
только проверить итог запусков `deploy` и `production-ci` в Actions и `build` в
`GET /api/health`. Правило записано в `AGENTS.md`.

**19.12.2026, 07:50 UTC — ежедневный бэкап PostgreSQL переехал на локальные systemd-таймеры.**
Причина: GitHub Actions не мог снять бэкап, пока `node-1` была выключена кнопкой питания MWS
(простои 14–18.12), и последний дамп был от 13.12 16:21 UTC. `deploy/scripts/pg-backup.sh`
получил режим `setup`, который ставит `webnestdev-pg-backup`, `-check` и `-drill` таймеры на
`node-1` и `node-2`; работают они только на primary, пропущенный запуск догоняют после
включения. Вручную снят свежий дамп `20261219T073535Z.dump` (12,9 МБ), `check` — `ok`.
В GitHub workflow осталась только внешняя проверка свежести в 13:00 МСК. Журналы:
`journalctl -u webnestdev-pg-backup.service`; на `node-2` (standby) шаг пропускается.

**18.12.2026, 10:40 UTC — платформа в продакшене: выкатка `ce4b09b`, живые проверки, `node-3` выключена.**
Все изменения 17.12–18.12 закоммичены и выкачены на три ноды: `46f9de2` (09:42–09:48 UTC),
`a008ecc` (10:04–10:10 UTC), `ce4b09b` (10:27–10:33 UTC). На проверенной сборке `ce4b09b`:
`node-1` и `node-2` — `ok: true`, `storage=postgres ok`, `workspace.mode=local`,
`ownerRouting=true`; публичный `nestdev.ru` — `/api/health` 200 `build=ce4b09b`, `/`, `/blog`,
`/legal`, `/sitemap.xml`, `/api/ready` — 200. `webnestdev_nodes`: у всех `workspace_mode=local`;
диски `node-1` 48 527 МБ, `node-2` 98 122 МБ (100 ГБ), `node-3` 28 690 МБ. В живом образе
проверены кредиты 8 000/16 000 и защита промпта (один закрывающий маркер обёртки).
Живой `rebalanceOnce()` перенёс проект `e4656066-…` (52 МБ) с `node-1` на `node-2`
(snapshot, epoch 1). По ходу найдены и исправлены два дефекта ребалансировки: байты
`workspaceBytes` складывались с мегабайтами (`a008ecc`) и список проектов узла ограничивался
первыми 10 холодными (`ce4b09b`). `node-3` выключена через MWS (`before ON → after OFF` около
10:36 UTC), SSH недоступен, `last_seen_at` застыл на 10:35:50 UTC; `node-1` — PostgreSQL primary
(`f`), `node-2` — streaming standby (`t`); публичный прод отвечает 200. Ожидаемый алерт
`WitnessUnreachable`. Локально: 169 тестов pass, `tsc` без ошибок. Не проверялось живьём:
`terminal.start` 5 мин/75 с, живые агентские задачи (hybrid, защита промпта, расширение
запроса, `repo.find`), ручной перенос через админку и UI кредитов. Полный журнал —
[`WORKLOG_2026-12-18.md`](WORKLOG_2026-12-18.md). Пуш коммита документации штатно обновит
`node-1`/`node-2` на сборку без изменений кода и пропустит выключенную `node-3`
(`NODE3_ALLOW_ABSENT=1`).

**18.12.2026, 09:18 UTC — диск `node-2` увеличен до 100 ГБ.** Пользователь поднял диск второй
ноды до 100 ГБ (было 19 ГБ). Прежние записи про 19 ГБ в этом документе и журналах — история.
Код и конфигурация не менялись: тормоз роста диска и алерты считают проценты, размещение и
ребалансировка берут свободный диск из heartbeat runner'а. На `node-2` запас под локальные
проекты, превью и снапшоты больше не узкое место; у `node-1` по-прежнему 48 ГБ. Проверить после
включения `node-2`: `df -h` для раздела с Docker и `/var/lib/webnestdev/workspaces` (ожидается
около 100 ГБ), свободный диск в `/api/health` и `GET /api/admin/nodes`.

**17.12.2026, 21:57 UTC — итог дня: всё в рабочем дереве, не закоммичено и не выкачено.**
Сделано за день: лимиты `node-2` (16 ГБ, 14 ГБ песочницам, `PREVIEW_MAX_CONTAINERS=3`,
`PREVIEW_MAX_HYBRID=12`, `SANDBOX_MAX_JOBS=4`, `SANDBOX_CPU_LIMIT=0.75`; `node-3` возвращает
2048 МБ и 2 задания); фоновые задания — максимум 5 минут, зависшие без вывода и CPU снимаются
через ~75 с с сохранённым выводом; новые full-stack проекты планируются сразу под hybrid; ребалансировка
в local-режиме через snapshot/restore; кредиты Плюс 8 000 и Премиум 16 000; переименование
`isYdbEnabled` → `isPostgresEnabled`; защита промпта от закрытия недоверенного блока маркером;
расширение русского запроса (`AGENT_QUERY_EXPANSION`, по умолчанию выкл.) и директивное правило
первых шагов в карте репозитория. На нодах пока `12a1c42`. Полный журнал и **сводный чек-лист
живой проверки** — [`WORKLOG_2026-12-17.md`](WORKLOG_2026-12-17.md).

**17.12.2026, 21:12 UTC — ребалансировка в local-режиме (в рабочем дереве, не выкачено).**
`WEBNESTDEV_REBALANCE_PROJECTS=1` прописан в override `node-1` и `node-2` (на `node-3` приедет из
`node-2`), ребалансировка переведена на миграцию через snapshot/restore, runner сообщает режим
`workspace.mode`, ручной и массовый перенос в админке тоже идут через миграцию. На нодах пока
версия `12a1c42`, флаг не активен. **Надо протестить на живой ноде** — чек-лист в
[`WORKLOG_2026-12-17.md`](WORKLOG_2026-12-17.md).

**11.12.2026, 11:36 UTC — у нас три ноды, `node-3` не терять.** В проекте не две, а три
production-ВМ: `node-1` (`10.0.0.4`, primary, сейчас `ON`), `node-2` (`10.0.0.5`, standby,
сейчас `OFF`), `node-3` (`10.0.0.6`, внешний NAT `2.59.81.203`, capacity/arbiter, сейчас `OFF`).
`node-3` создана 05.12.2026, поднимает API, Caddy, broker, `node3-runner` и арбитр кворума
`:8792`, своей базы не имеет. Выкатка раскатывает образ на неё отдельным шагом CI
(`Deploy to node-3 (capacity + witness)`); при выключенной ВМ шаг пропускается с предупреждением
(`NODE3_ALLOW_ABSENT=1`), поэтому её версию надо проверять отдельно по
`127.0.0.1:8787/api/health` после включения. Прежние записи «две ноды» описывают HA-контур базы,
а не состав ВМ: в расчётах, чек-листах и отчётах учитывать все три.

**11.12.2026, 11:53 UTC — выкатка `a066865` на node-1 и живая проверка агента.** Push в `main`
(`a066865`, до него `399de3a`), CI `552` и production-ci — success, workflow `deploy`
(`48774826480`) — **failure**, но по одной причине: шаг «Deploy to node-2 over SSH» упал,
потому что `node-2` выключена (шаг не необязательный, `SYNC_NODE2` не задан); шаг
«Deploy to node-3» пропущен (`NODE3_ALLOW_ABSENT=1`, нода выключена). `node-1` пересоздан в
11:44 UTC на образе `ghcr.io/misha4323223/webnestdev:sha-a066865446f8`, `/api/ready` и
`/api/health` отдают `build=a066865446f80a91a8549d6800818f3214364e52`.

Проверено на живом контейнере `node-1` (не в рабочем дереве):

- в env контейнера `AGENT_RUN_TOKEN_BUDGET=8000000`, в `~/webnestdev/src/.env` — 1 совпадение;
- вызов модулей из `server/dist` образа: «исправь баг в авторизации» → `default`, «переименуй
  переменную» → `default`, «добавь endpoint /api/orders» → `architecture`, «поправь цвет
  кнопки» → `mechanical`; с `miniForCode=1` кодовые правки снова уходят на `mechanical`;
  27 000-значное ТЗ → `isLongSpec=true`, в контексте 9 214 знаков;
- живой запуск агента `node dist/scripts/agent-eval.js --live --plan free` (3 минуты):
  `[agent] model router: task=default tier=main model=nestdev`, 6 шагов, 13 вызовов
  инструментов, 2 файла изменены, 172 969 токенов; в отчёте появилась строка
  «Чтения файлов 3 (повторных 0, после среза 0)». Задача закрылась ошибкой провайдера
  `ETIMEDOUT` (бесплатная Agnes AI не успела за 90 с), не ошибкой кода.

**11.12.2026, 16:19 UTC — выкатка `8e79d55`, уровни DeepSeek и замер кэша на живых прогонах.**
На `node-1` стоит сборка `8e79d55` (проверено по `build` в `/api/health`). В ней:
`medium` для DeepSeek переводится в `high` и пишется в лог строкой `[reasoning]`; в `[cache]`
добавлен профиль по шагам; health получил проверку `cache` (тревога ниже 40% входа из кэша за 5 минут);
размер пакетного среза читается из `AGENT_CONTEXT_CUT_BATCH` (по умолчанию 16).

Замеры одной и той же задачи `landing-contact-section` (`--live --plan pro --max-tasks 1`):

Замер расширен до девяти прогонов (`8` — пять, `16` — четыре):

| Пакет | Кэш, % по прогонам | Вход на шаг, токенов | Эффективная стоимость шага | Шаги |
| --- | --- | --- | --- | --- |
| 8 | 48, 67, 62, 74, 79 | 42 268 (медиана) | 14 515 | 10–18 |
| 16 | 73, 76, 74, 77 | 47 877 (медиана) | 12 728 | 12–19 |

Эффективная стоимость — вход с учётом цены кэша (попадание у DeepSeek около 2% от промаха).
Вывод: пакет 16 даёт стабильные 73–77% кэша против разброса 48–79% у 8 и около 12% меньше
эффективной стоимости на шаг, число шагов не меняется. **Умолчание переведено на 16**;
переменная `AGENT_CONTEXT_CUT_BATCH` остаётся для сравнения и отката.
Проверка `cache` в живом контейнере: без данных `ok`, при 10% кэша — `ok: false`, `value: 10`.
Все три прогона прошли (`EVAL-RUN=ok`), повторных чтений 0.

**11.12.2026, 15:01 UTC — главная модель, Max и Mini работают через Polza.ai (живой контейнер `node-1`).**
В панели «Ключи сервера» (`platform/env.json`, сохранён 29.11.2026, 22:07 UTC) лежит Polza, а не
Яндекс: `PLATFORM_AI_PROVIDER=Polza.ru`, `PLATFORM_AI_BASE_URL=https://polza.ai/api/v1`,
`PLATFORM_AI_MODEL=deepseek/deepseek-v4.1-flash-1017`, ключ задан. Проба через
`getPlatformProviderConfig()` → `chat/completions` вернула 200. Каталог `platform/models.json`:
`mini` — Polza `openai/gpt-oss-20b`, включена, тарифы `pro`/`team`, ответ 200; `max` — Polza
`openai/gpt-6.1-sol-pro`, ключ есть, ответ 200, но в каталоге `enabled: false`.
Живой прогон агента `agent-eval --live --plan pro --max-tasks 1`: `EVAL-RUN=ok`, задача
`landing-contact-section` пройдена, 13 шагов, 27 вызовов инструментов, 582 347 входных токенов
(67% из кэша), провайдер `morph/fp8` отвечал за 2.0–2.3 с. Итог: «Плюс» и «Премиум» работают на
Polza.ai, значения заданы в удалённой админке.

Запись ниже была ошибочной и оставлена как история: **11.12.2026, 12:16 UTC — «платные тарифы
не работают»**. Скрипт пробы запустили без `WEBNESTDEV_DATA_DIR`, поэтому он прочитал не панель
(`/app/.webnestdev`), а устаревшие значения Яндекса из env процесса, и получил
`401 The apikey has expired`. При `WEBNESTDEV_DATA_DIR=/app/.webnestdev` панель побеждает
окружение; старый ключ Яндекса в env прода ничего не ломает.

**11.12.2026, 12:25 UTC — питание нод.** `node-2` (`10.0.0.5`) и `node-3` (`10.0.0.6`) выключены:
ping с `node-1` не проходит. Отдельного выключения не требовалось — обе уже в состоянии `OFF`.
Прод работает на одной `node-1`, сборка `a359d5408f70`. Повторная проверка 11.12.2026, 15:01 UTC:
оба адреса не отвечают, `/api/ready` на `node-1` отвечает (308 на `http://127.0.0.1`, то есть
редирект на HTTPS — норма).

**11.12.2026, 09:27 UTC — правки агента (код в рабочем дереве, выкатка НЕ выполнена):**

- `AGENT_ROUTER_MINI_FOR_CODE` — новый флаг, по умолчанию `0`: правки кода (баг, ошибка, логика,
  авторизация, api, тест, имя файла с код-расширением, стек-трейс) больше не уходят на Mini.
  `1` возвращает старое поведение. Закрепление в выкатке не требуется: `0` — безопасный дефолт.
- `AGENT_RUN_TOKEN_BUDGET=8000000` — жёсткий потолок токенов одного запуска. Значение выше
  реального расхода длинной задачи (30–40 шагов дают 3–6 млн), поэтому нормальный запуск не
  обрывается на середине; `0` выключает лимит. Добавлен в `add_platform_env` (`.github/workflows/deploy.yml`,
  обе точки) и в `pin_platform_flag` (`deploy/scripts/node2-sync.sh`). На `node-1` стоит с
  выкаткой `a066865` (11.12.2026, 11:44 UTC); на `node-2` появится при её включении.
- Длинное ТЗ (>12 000 знаков) целиком пишется в `.nestdev/SPEC.md` проекта; в контекст идут начало,
  хвост и путь к файлу. `.nestdev` исключён из zip и холодного архива.
- В eval добавлена метрика повторных чтений: `reads`, `rereads`, `rereadsAfterCut`; строка
  «Чтения файлов» в markdown-отчёте.

Проверка после выкатки: `grep -c '^AGENT_RUN_TOKEN_BUDGET=8000000$'
/home/Misha/webnestdev/src/.env` на `node-1` и тот же файл на `node-2`.

**Актуально на 22.11.2026, 15:36 UTC:** обе ноды включены, `node-1` — primary,
`node-2` — streaming standby; production image `462efa5` (облачные интеграции и защита
мутаций). Публичный `/api/ready` и локальный ready обеих нод отдают
`build=462efa5336c075539ab063cc56e4500999435c73`. PostgreSQL TLS включён на обеих нодах:
`ssl=on`, HBA только `hostssl`, HAProxy — TLS с проверкой CA и `alpn postgresql`, standby —
`sslmode=verify-full`; все соединения приложения — TLS 1.3. PostgreSQL TLS переведён на
отдельный CA и уникальные сертификаты нод: `pg_pki.sh` на `node-1`, лист 90 дней, CA 10 лет
(подробности — [`PG_PKI_2026-11-22.md`](PG_PKI_2026-11-22.md); backup старого CA и restore
drill — [`PG_PKI_BACKUP.md`](PG_PKI_BACKUP.md)). **22.11.2026, 13:10 UTC — выполнено:**
PostgreSQL PKI переведён на Yandex KMS (workflow `45025874998`): корневой CA создан из
асимметричного ключа KMS `abjifbufu59nah6fth34`, `ca.key` и `ca.srl` удалены с `node-1`,
маркер `ca-mode=kms`, локальный `webnestdev-pg-tls-rotate.timer` отключён; листья 89 дней,
доверие только к новому CA. Ротация — еженедельный `auto` workflow `PostgreSQL PKI via
Yandex KMS` (понедельник 04:23 UTC; `rotate` при остатке ≤ 30 дней). Порядок — в
[`PG_PKI_YANDEX_KMS.md`](PG_PKI_YANDEX_KMS.md). Audit salt лежит
отдельно от ключа
шифрования в `/var/lib/webnestdev/data/audit-salt` (600) на обеих нодах; preview-логи
проходят редакцию значений сохранённых секретов. Production работает в
`WEBNESTDEV_WORKSPACE_MODE=local`, `OWNER_ROUTING=1`; проекты на локальных каталогах.

**02.12.2026, 10:00 UTC — swap на node-1 теперь ставит сама выкатка:** пока шаг жил только в
`node2-sync.sh`, первая нода держалась на ручной настройке 17.10.2026, и пересозданная ВМ осталась
бы без swap — молча, потому что health-check при его отсутствии отвечает `ok: true`. Добавлен
`install_swap()` в `vm-deploy.sh` (`SWAP_MB=4096`, 1024..16384; вызов в `MODE=image` и
`MODE=repair` до `up -d`, как и slice; `mkswap`/`swapon`/`fstab`/`/etc/sysctl.d/99-webnestdev.conf`
+ проверка `vm.swappiness=10` и активного файла). `node2-sync.sh` сохраняет свою копию:
node-2 через `vm-deploy.sh` не проходит. Проверено настоящими прогонами на node-1 (образ
`sha-bc62ccb7bf7b`, `MODE=repair`, exit 0, контейнеры пересозданы при живой node-2 за NLB):
на настроенной ноде — `swap уже включён: 4095 МБ`, ничего не меняется; затем swap снят живьём
(`swapoff`, `/swapfile`, строка `fstab`, `sysctl`-файл удалены — `SwapTotal: 0`, `/proc/swaps` пуст)
и тот же скрипт собрал заново: `создаю /swapfile на 4096 МБ` → `swap включён: 4096 МБ` →
`добавляю /swapfile в fstab` → `ставлю /etc/sysctl.d/99-webnestdev.conf`. Итог:
`/swapfile` 4294967296 байт, права 600, mtime 10:00:09 UTC, `SwapTotal 4194300 кБ`,
строка 7 в `/etc/fstab`, `swappiness=10`, `vfs_cache_pressure=50`, диск 38% (30 ГБ свободно),
`/api/ready` → `ok:true`, `build=bc62ccb7bf7b6…`, `pg_is_in_recovery()=f`, с node-1
`pg_stat_replication` → `17/main streaming async`, лаг 0; node-2 не тронута (standby, swap 4095,
slice `MemoryMax=2147483648`, `MemorySwapMax=0`). Файл другого размера шаг не пересоздаёт — это
решение хоста, а не выкатки. Закоммичено `9dfc643` и выкачено пушем `8bea6cd` в `main`: GH Actions
собрал `sha-8bea6cd34379` и раскатал его на обе ноды. **Проверено после выкатки, 10:20 UTC:**
`/api/ready` на обеих нодах и публичный `https://nestdev.ru` отдают `build=8bea6cd34379be09…`
(NLB — 200), на обеих нодах `sha-8bea6cd34379` у сервера, брокера и runner'а; `fstab` — ровно
одна строка `/swapfile` (дубля выкатка не добавила), `/swapfile` на node-1 сохранил mtime
`10:00:09 UTC`, то есть в `MODE=image` шаг прошёл идемпотентно и файл не трогал; `swapon --show` —
`/swapfile 4G` на обеих нодах; node-1 `pswpout 498450 / pswpin 174445` (утром было 490565/155038 —
swap действительно вытесняет и возвращает страницы), node-2 — 0/0 при 0 занято; в `dmesg` node-1
последние `oom-kill` от 01.12.2026 20:26 и 21:17 UTC, за обе выкатки сегодня новых нет; node-1 —
primary, с неё `17/main streaming`, лаг 0, node-2 — standby; slice на обеих нодах
`MemoryMax=2147483648`, `memory.swap.max=0`. Живой запуск в slice после выкатки: контейнер
`--runtime runsc --memory 256m --cgroup-parent=webnestdev-sandbox.slice` работает (`MemTotal:
262144 kB` внутри), его cgroup — `…/webnestdev-sandbox.slice/docker-<id>.scope`; свой предел
`memory.swap.max` у него — дефолт Docker (2 × memory), но счёт swap идёт по иерархии, так что
предел slice (`0`) остаётся действующим; вытеснение именно песочницы в swap живьём не
форсировалось (это уже OOM-тест, а не проверка шага).

**02.12.2026, 09:47 UTC — swap на node-2, которого там не было:** `/proc/swaps` был пуст,
`vm.swappiness=60`, ни файла, ни строки в `fstab` — не по решению, а потому что cloud-образ swap
не создаёт, а `node2-sync.sh` его не ставил (на node-1 файл появился вручную 17.10.2026 16:01
вместе с `/etc/sysctl.d/99-webnestdev.conf`). Сделано на node-2: `/swapfile` 4 ГиБ
(`fallocate` + `mkswap`, права 600), `swapon`, строка `/swapfile none swap sw 0 0` в `/etc/fstab`
(бэкап `/etc/fstab.bak-webnestdev`), `vm.swappiness=10` и `vm.vfs_cache_pressure=50` в
`/etc/sysctl.d/99-webnestdev.conf`. Проверено живьём: `Swap: 4095`, `/proc/swaps` — `/swapfile`
4194300 кБ, `swappiness=10`, диск 52% (14 ГБ свободно), `/api/ready` → `ok:true`, PostgreSQL
standby (`pg_is_in_recovery()=t`, лаг 0). Новый шаг `install_swap_node2` в `node2-sync.sh`
прогнан и на настроенной ноде (ничего не меняет), и на «чистой» (swap, файл, fstab и sysctl
сняты — собрала обратно за 1 м 07 с). Песочницы swap не получают: у `webnestdev-sandbox.slice`
`MemorySwapMax=0`, поэтому OOM 08:26 UTC этим не лечится и потолок slice не меняется.
`systemd-oomd`/`earlyoom` по-прежнему не установлены ни на одной ноде — отдельный шаг.

**02.12.2026, 08:27 UTC — OOM-сценарий проверен на node-2:** пока посетителей на проектах нет,
на node-2 прогнаны три контейнера по 800 МБ под runsc в `webnestdev-sandbox.slice` (образ
`sha-bc62ccb7bf7b`). `memory.peak=2147487744`, `memory.events` — `max 319`, `oom_kill 3`; все три
записи в `kern.log` — `constraint=CONSTRAINT_MEMCG` внутри
`/webnestdev.slice/webnestdev-sandbox.slice`, жертвы — `gvisor_sentry`, контейнеры вышли кодом
137. Хост и API живы: 2829 МБ доступно, `/api/ready` → `ok: true`, публичный `https://nestdev.ru`
— 200, PostgreSQL standby принимает соединения. Тестовые контейнеры удалены. Цифры — раздел 5 в
[`SANDBOX_CAPACITY.md`](SANDBOX_CAPACITY.md).

**02.12.2026, 08:05 UTC — node-2 включена и выкачена `12709c0`; `measured` и slice на обеих нодах:**
все сервисы node-2 на `sha-12709c03d329`, `/api/ready` → `build=12709c03d329…`; шаг
«Deploy to node-2 over SSH» прошёл впервые (до этого падал по таймауту). На node-2 стоит
`webnestdev-sandbox.slice` (`MemoryMax=2048M`, `MemorySwapMax=0`) — его ставит `node2-sync.sh`
(`install_sandbox_slice_node2`) до `up -d` и валит выкатку, если `MemoryMax` не применился; env
сервера — `measured` + `SANDBOX_CGROUP_PARENT`, брокера — `BROKER_SANDBOX_SLICE`, runner —
`SANDBOX_CGROUP_PARENT`. Проверка живьём: контейнер через брокер (с родителем) учитывается в slice
(`memory.current` = 171 МБ), `docker stats` через брокер — `161.7MiB / 1GiB`, то есть списание
256 МБ вместо 1024. В env-файлах node-2 (`runtime.env`, `node2.env`) `SANDBOX_CGROUP_PARENT` не было,
так что риска «команды падают из-за несуществующего slice» нет. HA цела: `node-1` — primary,
`node-2` — standby (`pg_is_in_recovery()=t`, `pg_stat_replication` → `10.0.0.5 streaming`),
оба brick'а Gluster по `data` и `sandboxes` на месте, таймеры storage/ownership `active`,
диск 38%. Источник — `deploy/scripts/node2-sync.sh`, `deploy/node2/docker-compose.override.yml`,
раздел 5 в [`SANDBOX_CAPACITY.md`](SANDBOX_CAPACITY.md).

**01.12.2026, 21:30 UTC — выкатка `50a50b1` и память песочниц по факту:** build и «Deploy over
SSH» (`node-1`) прошли, образ `sha-50a50b1fb881`, `/api/ready` → `build=50a50b1fb881…`; шаг
«Deploy to node-2 over SSH» по-прежнему падает по SSH-таймауту (нода выключена). На node-1:
`SANDBOX_MEMORY_MODE=measured` (стартовая доля 512 МБ, списание по замеренному пику),
`webnestdev-sandbox.slice` с `MemoryMax=2048M` и `MemorySwapMax=0`, контейнеры команд и заданий
в нём (`SANDBOX_CGROUP_PARENT`), `SANDBOX_MAX_JOBS=2`. Живой замер: проба из образа дала
`samples=2 peakMb=171` по контейнеру с 150 МБ; три контейнера по 800 МБ упёрлись в потолок slice
(`memory.peak=2147483648`, `oom_kill 1`, `constraint=CONSTRAINT_MEMCG`, убит `gvisor_sentry`),
PostgreSQL принимает соединения. Брокер после выкатки остался на прежнем образе и не пропускал
`--cgroup-parent`; пересоздан вручную, в `vm-deploy.sh` добавлена проверка
`ensure_services_on_image`. На node-2 — `reserved` до установки slice. Источник —
`deploy/node*/docker-compose.override.yml`, разбор и цифры — [`SANDBOX_CAPACITY.md`](SANDBOX_CAPACITY.md),
раздел 5.

**25.11.2026, 22:02 UTC — лимиты песочниц на обеих нодах:** `SANDBOX_MAX_CONCURRENT=4`
(было 2) и явный `SANDBOX_MEMORY_BUDGET_MB=2048` (без него бюджет считался бы как 4 × 1024 =
4096 МБ, больше всей машины). Потолок контейнера выбирается по классу команды: читающие
команды (`ls`, `git status`, `grep`, `find`) — 256 МБ, сборки, установки, `node` и всё
неизвестное — 1024 МБ (`SANDBOX_MEMORY=1g` остаётся потолком по умолчанию). Следствие для
ёмкости: одновременно четыре лёгкие команды или две тяжёлые (сборка/установка). Фоновые
задания (`terminal.start`) берут по 1024 МБ каждое и делят тот же бюджет, поэтому влезают
только два, хотя `SANDBOX_MAX_JOBS` по умолчанию равен 4. Источник —
`deploy/node*/docker-compose.override.yml`; замер — `TASKS.md`, раздел «Песочница» и
[`SANDBOX_CAPACITY.md`](SANDBOX_CAPACITY.md).

**25.11.2026, 22:20 UTC — выкатка `5fa6e97`:** build и «Deploy over SSH» (`node-1`) прошли,
образ `sha-5fa6e97d8fbe` работает, `/api/health` отдаёт `ok: true` и `build=5fa6e97d8fbe`.
Шаг «Deploy to node-2 over SSH» падает по SSH-таймауту, потому что нода выключена; при её
включении образ и override нужно догнать тем же способом (шаг в workflow пока не сделан
необязательным).

**25.11.2026, 22:25 UTC — замер ёмкости после выкатки** на `node-1` (образ
`sha-5fa6e97d8fbe`, 2 vCPU, 3886 МБ): 1 лёгкая команда — 3.92 с, 4 лёгкие — 4.62 с (пик
4 контейнера), 4 тяжёлые (`node`) — 8.10 с (пик 2), 8 лёгких — 8.31 с (пик 4), 2 тяжёлые +
2 лёгкие — 7.85 с (выполнены все 4), OOM в `dmesg` — 0. Итог на одну ноду: **4 одновременные
команды от 4 разных аккаунтов** (на аккаунт одно место), из них тяжёлых — до двух; 8 человек —
4 работают, 4 в очереди. Целевой режим с двумя нодами даёт примерно вдвое больше. Задания:
не больше двух одновременно, и в этом случае бюджет памяти занят целиком. `SANDBOX_MAX_JOBS`
оставлен 4 — понижение до 2 это отдельное решение, разбор и варианты в
[`SANDBOX_CAPACITY.md`](SANDBOX_CAPACITY.md), раздел 4.
Deploy синхронизирует override обеих нод; токен внутренней двери — общий
`NODE1_RUNNER_TOKEN`. Клиентская база включена на обеих нодах для теста: административная
строка лежит только в `/etc/webnestdev/client-db-admin.conf` (600), клиентский адрес —
PgBouncer `10.0.0.4:6432` / `10.0.0.5:6432`. Подробности — в
[`LOCAL_WORKSPACES.md`](LOCAL_WORKSPACES.md) и [`CLIENT_DATABASE_PLAN.md`](CLIENT_DATABASE_PLAN.md).

**22.11.2026, 15:36 UTC — выкачена сборка `462efa5`.** Workflow `45038383606` завершился
успешно: образ `ghcr.io/misha4323223/webnestdev:sha-462efa5336c0` работает на обеих нодах,
`node-1` — primary (`pg_is_in_recovery()=f`), `node-2` — streaming standby (`t`). Публичный
и оба локальных `/api/ready` отдают `build=462efa5336c075539ab063cc56e4500999435c73`;
Gluster — по два online brick'а на каждом томе, `StopTimeout=135` у API обеих нод, egress
на `node-2` — 33 правила, runner обновлён на новый образ.

**22.11.2026, 14:36 UTC — выкачена сборка `1d177ff`.** Образ
`ghcr.io/misha4323223/webnestdev:sha-1d177ff31967` работает на обеих нодах; `node-1` —
primary, `node-2` — streaming standby. Публичный `/api/ready` и локальный ready обеих
нод отдают `build=1d177ff319670b42b73ecd27c565e1ed11700791`, сайт — 200. Workflow
`45032216377` собрал образ, но deploy job упал на SSH-таймауте с GitHub runner, прод
при этом не изменился; выкатка выполнена вручную штатными `vm-deploy.sh` и
`node2-sync.sh`. Проверено: `StopTimeout=135` на контейнерах обеих нод, `/metrics` 200
изнутри контейнера и 404 для не-loopback, SIGTERM на `node-2` дал дренаж и возврат
`/api/ready=200`, egress-фильтр проверен на обеих нодах (22 правила на `node-1`),
репликация PostgreSQL — `f`/`t`. При ручном `vm-deploy.sh` без `EGRESS_FIREWALL_B64`
юнит egress был снят; восстановлен актуальным скриптом и проверен через `MODE=egress`.

**18.11.2026, 18:08 UTC — подготовлено, но ещё не выкачено:** отдельная роль
`nestdev_client_admin` создана на обеих нодах и проверена через PgBouncer
(`current_user=nestdev_client_admin`, `rolcreaterole=t`); `/etc/webnestdev/client-db-admin.conf`
обновлён на обеих нодах (600), значения не печатались. Новый код провижининга создаёт схему
через временное членство в tenant-роли, снимает членство сразу и больше не трогает
`temp_file_limit`. Работающие контейнеры до выкатки продолжают использовать старый
`postgres`-URL; перезапускать их с новой ролью до выкатки нельзя — старый SQL упадёт на
`ALTER ROLE … SET temp_file_limit`. Для запуска: собрать/выкатить код, затем пересоздать
API и брокер с `--no-deps` и проверить `/api/ready` и реальный провижининг.

**Медиа (18.11.2026):** изображения и видео из `image.generate`, `net.download` и
диагностические снимки browser.* уходят в бакет; ассеты проекта локально не хранятся.
У `net.download` остаётся сетевой предел **50 МБ на файл** — для роликов больше нужна
потоковая загрузка.

**API-хост выкачен и проверен 18.11.2026, 07:20–07:44 UTC.** `api.nestdev.ru` резолвится в
NLB `178.236.27.102`, TLS — Let's Encrypt на `api.nestdev.ru` (до 16.02.2027). Внешние
проверки: `GET /bmg/api/products?limit=1` — 200, preflight `OPTIONS /bmg/api/orders` — 204
с CORS `*`, `POST /bmg/api/orders` — 201. В POST присланная цена `1` проигнорирована:
товар пересчитан в 8900, доставка 390, итого 9290; созданы тестовые заказы `BM-1811-4606`
и `BM-1811-3215`. `bmg` перепубликован (release `670169f8-942e-4c76-9337-8ba31e7a5414`):
HTML содержит `/_webnestdev/api-bridge.js`, мост ведёт на `https://api.nestdev.ru/bmg`,
статика через CDN отдаёт 200.

**Защита API-двери выкачена 18.11.2026, 07:43 UTC.** Per-IP лимит 120 запросов в минуту на
сайт, общий счётчик в PostgreSQL, `429` + `Retry-After`, preflight не считается. Подробности
и замер — в разделе 28.

**Post-deploy 17.11.2026, 21:12–21:44 UTC.** Живые функции: 11 вызовов через временно
опубликованный `bmg`, все 2xx; после opt-in `cache.ttlSeconds=60` — 1 miss, 2 HIT,
`hitRatio=0.667`; сайт возвращён в `draft`, тестовые релизы удалены. Медиа: `HEAD` 200,
`Range: bytes=0-1023` — 206, `Content-Range: bytes 0-1023/438251`. Заказ на origin:
201, присланная цена `1` проигнорирована, пересчитано `3900 × 2 = 7800`, доставка 390,
итого 8190. Полный отказ `node-1`: power OFF 21:32:35, `node-2` primary 21:35:23
(RTO ~75 с), запись в PostgreSQL и Gluster прошла; `node-1` вернулась, rejoin 21:38:27,
switchover primary обратно 21:39, rejoin `node-2` 21:39:52. Итог — исходная топология,
`node-1` primary / `node-2` standby.

**POST без CDN (выкачено и проверено 18.11.2026, 07:20 UTC).** CDN-ресурс `hosting` отдаёт
`405` (Angie) на POST `/api/promo` и `/api/orders`; на origin через NLB те же запросы —
200/201. В API CDN-ресурса нет поля `allowedHttpMethods`; по документации MWS POST/PUT по
умолчанию закрыты и включаются для юрлиц через поддержку. В консоли у ресурса `hosting` на
вкладке «Безопасность» этой опции нет. Поэтому сделан отдельный прямой хост:

- `api.nestdev.ru` — A-запись на NLB `178.236.27.102`, без CDN. Имя вынесено из
  `*.host.nestdev.ru`, потому что reg.ru не сохраняет A-запись под wildcard-CNAME
  (`api.host` периодически возвращался к CNAME на CDN); TLS выпускается on-demand;
- Caddy отправляет этот хост в `webnestdev-server:8792`; путь `/<slug>/api/...` сервер сам
  проверяет и снимает префикс, поэтому подделать slug через Host нельзя;
- ответы API-хоста получают CORS `*` и preflight `OPTIONS`; POST работает;
- при публикации сайта с функциями и заданном `HOSTING_API_HOST` в staging-релиз
  добавляется `/_webnestdev/api-bridge.js`, который переписывает относительные `/api`
  на API-хост. Манифест пересчитывается после вставки; исходники проекта не меняются;
- в production override обеих нод задано `HOSTING_API_HOST=api.nestdev.ru`.

DNS-запись в reg.ru: `A  api  -> 178.236.27.102`, TTL 300. `*.host` CNAME на CDN не
трогать. Важно: в reg.ru поле «Имя» относительное — полное `api.nestdev.ru` создаёт
`api.nestdev.ru.nestdev.ru`. Запись `api.host` под wildcard-CNAME reg.ru не удерживает:
авторитетные NS возвращают CNAME на CDN. Сайты с функциями нужно перепубликовать после
включения `HOSTING_API_HOST`, чтобы в их релизах появился мост. Ограничение: CSP сайта
должен разрешать `connect-src` на `https://api.nestdev.ru`; иначе браузер заблокирует
запрос.

**Ранее отмеченные исправления (вошли в `775d297`):** query передаётся объектом,
manifest функций — `0644`, `--restart` убран из functions-preview, в health добавлен
`previews.functions`, functions-preview разрешён правом `serverlessFunctions`.

**SSH-ключ агента:** `/tmp/nestdev-agent` (права `600`), в git не хранится. `/tmp` в workspace
эфемерный: после перезапуска файл нужно восстановить из защищённого источника
`~/.ssh/nestdev-agent-2026-11-13`, не печатая содержимое.

**17.11.2026, 20:53 UTC, нагрузочная проба:** `npm run load:check -- --url
https://nestdev.ru/api/ready --concurrency 20 --duration 15` — 776 запросов, 50,8 RPS,
p50 337,5 мс, p95 539,7 мс, p99 2481,7 мс, 0 ошибок, все 200. Это внешний путь через CDN/NLB,
а не доказательство ёмкости origin; для вывода о масштабе нужен повтор на `/api/products` и
сравнение до/после. Живого трафика функций после выкатки не было: `activity.functions.requests=0`,
поэтому кеш и инвалидация проверены unit-тестами и health-режимом, но не реальным вызовом.

**13.11.2026, доступ агента:** вход восстановлен без GitHub. Рабочий ключ —
`~/.ssh/nestdev-agent-2026-11-13` (копия `/tmp/nestdev-agent`), публичная часть установлена в
`/home/Misha/.ssh/authorized_keys` на `node-1`. Проверено: `hostname=webnestdev`,
`USER=Misha`, `SUDO=ok`. Старый `~/.ssh/nestdev-agent-new` оставлен как резерв.

## 1. Роли ВМ

| ВМ | Роль | Адрес | Текущее питание |
| --- | --- | --- | --- |
| `node-1` | production primary: API, Caddy, HAProxy, PostgreSQL primary, `node1-runner` | `10.0.0.4`, management `2.59.83.250` | `ON` |
| `node-2` | standby/worker: PostgreSQL streaming standby, API/Caddy/broker/runner, общий storage | `10.0.0.5`; внешний NAT динамический, читать из MWS API | `OFF` на 05.12.2026, 11:35 UTC (MWS); была `ON` как standby |
| `node-3` | capacity/arbiter: API/Caddy/broker/`node3-runner`, Gluster-клиент, арбитр кворума `:8792`; своей базы нет | `10.0.0.6`; внешний NAT `2.59.81.203` | `OFF` — включается под нагрузку, сервисы стартуют сами |

**На 17.11.2026, 15:32 UTC:** primary PostgreSQL — `node-1`; `node-2` включена и работает
streaming standby (`pg_is_in_recovery()=t`, лаг ~1 мс). На обеих нодах доступен `runsc`,
`/api/ready` отвечает сборкой `960b983`, Gluster видит по два brick'а на каждом томе.
Целевой production — включённые ноды постоянно; текущий режим двухнодовый, `node-3`
включается под нагрузку (см. запись от 11.12.2026, 11:36 UTC).

**Не включать и не повышать `node-2`, пока `node-1` не жива и не является primary:** иначе
контроллер `node-2` может повысить её и получится два primary. После включения она должна
стартовать standby, а не primary.

`node-2` — **не тестовая и не одноразовая машина**. Это вторая нода production-контура;
её PostgreSQL, storage, runner и env-файлы — production-конфигурация, а не тестовая
заготовка. На 17.11.2026, 15:32 UTC она включена и работает standby.

Правило работы:

1. На 17.11.2026, 15:32 UTC `node-1` — primary, `node-2` — включённый standby; HA-проверки
   TLS, domain/preview failover и плановый switchover остаются отдельными задачами.
2. Доводить задачу до конца, не выключая работающую ВМ в середине.
3. Перед production-запуском проверить standby `node-2` и выполнить плановый переезд primary
   на неё по [`PRODUCTION_LAUNCH.md`](PRODUCTION_LAUNCH.md).
4. Питание менять только по явной просьбе пользователя; после выключения проверять MWS
   `power=OFF`.
5. После production-HA `node-2` работает постоянно; это фиксируется отдельным решением.

Production не должен зависеть от базы или storage одной ноды как от единственного
экземпляра; после выкатки это проверяется падением `node-1`.

## 2. Текущая production-сборка

- Публичный адрес: `https://nestdev.ru`.
- `GET /api/ready` отвечает `ok:true`.
- Текущая production-сборка на обеих нодах: `462efa5336c075539ab063cc56e4500999435c73` —
  коммит `462efa5` (облачные интеграции: хосты и `projectId` Cloud.ru, актуальный S3-путь
  Timeweb, изоляция IAM-кэшей и таймауты Yandex/MWS, безопасный `allowWrites`).
  Предыдущая — `1d177ff` (P0/P1 hardening). TLS-runtime `db_proxy.py` с ALPN установлен
  на обе ноды вручную 21.11.2026, 22:08 UTC.
- Preview-логи редактируются в `server/src/preview/log-redaction.ts`: перед показом панели,
  агенту и внутренней двери вырезаются точные значения сохранённых секретов. Ошибки запуска
  проходят тот же фильтр. Закодированные/разбитые значения остаются остаточной границей.
- Соль журнала аудита: `/var/lib/webnestdev/data/audit-salt` (600) на общей Gluster-данной;
  `WEBNESTDEV_AUDIT_SALT` остаётся явным override. Не класть её в `runtime-secrets`:
  entrypoint контейнера пересоздаёт этот каталог при каждом старте.
- Образ: `ghcr.io/misha4323223/webnestdev:sha-462efa5336c0`.
- Выкачена 18.11.2026, 17:18 UTC на `node-1` и `node-2`; `GET /api/ready` на обеих нодах
  и на `https://nestdev.ru/api/ready` отдаёт `build=e86fa39586167d4558f6e20817621d2ff19f64c2`,
  deploy run — success.
  Предыдущая сборка `457a1e9` (run `44347132678`) осталась в истории.
- 18.11.2026: импорт репозитория закрепляет проект за нодой, принявшей запрос; это убирает
  `WRONG_WORKSPACE_OWNER` («Проект принадлежит узлу node-1…»), когда NLB отдавал импорт
  `node-2`, а placement выбирал более свободную `node-1`. На обеих нодах проверено
  `chooseProjectNode({requiredNode})` → `node-1`/`node-2`. Добавлен таймаут клонирования
  `GIT_CLONE_TIMEOUT_MS` (по умолчанию 5 минут) и поиск репозиториев в интерфейсе импорта.
- Перед ней в тот же день выкачена AI-сборка `d14676f` (run `43704849397`); все `AGENT_*`
  флаги на обеих нодах выключены, reviewer и остальные экспериментальные ветки не активны.
- Исправление: локальный кэш зависимостей передаётся Docker с флагом `-v`; без него
  установка падала с `invalid reference format`. Флаг проверен на живой установке
  зависимостей проекта `9ad6af70…` на `node-1`. Код также включает hybrid fallback,
  отдельный лимит hybrid/общий бюджет ноды, static-only панель preview и трёхминутный
  idle для контейнерного preview (static и hybrid — пятнадцать минут); подробности —
  в разделе 20 и [`HYBRID_PREVIEW.md`](HYBRID_PREVIEW.md).
- Прод работает на базе `node-1`; `node-2` включена и является streaming standby
  (`pg_is_in_recovery()=t`, лаг ~1 мс), поэтому PostgreSQL failover доступен. Аварийное
  переключение 12.11.2026 описано в разделе 19.
- NLB `webnestdev-nlb-main` — публичный ingress; DNS при переключении не меняется. Локальный
  API `node-1` отвечает `200`; публичный `https://nestdev.ru` и `/api/ready` — `200`.

## 2.1. Custom domains: инфраструктура выкачена, feature flag включён

- 13.11.2026 custom domains этапов 1–3 выкачены на `node-1`; на 18.11.2026, 07:44 UTC текущая
  сборка обеих нод — `db53447` (run `44259985492`, образ `sha-db534474f381`).
- Живой Caddy: `src-caddy-1` на обеих нодах, image `caddy:2.11.8-alpine`, version `v2.11.8`.
- Сертификаты перенесены из `src_caddy-data` в общий
  `/var/lib/webnestdev/data/caddy-data`; старые сертификаты на месте, `https://nestdev.ru` и
  `/api/ready` отвечают `200`. Резервная копия старого тома сделана до выкатки.
- `custom-domains.caddy` лежит в `/var/lib/webnestdev/data/caddy-custom`; Caddy читает его
  read-only. `webnestdev-caddy-reload.timer` active/enabled на обеих нодах; автоматический
  validate/reload после изменения файла проверен вручную на `node-1`, на `node-2` установлен
  выкаткой 14.11.2026.
- В PostgreSQL создана `public.webnestdev_site_domains` (префикс `getTable`); 2 строки —
  `nestdevtest.ru` (apex, canonical) и `www.nestdevtest.ru`, обе `active`,
  `certificate_status=active`.
- `/api/tls-ask` разрешает custom domains в `configuring`/`issuing_certificate`/`active`;
  TLS-активация проверяет сертификат через NLB IP с SNI и переводит домен в `active`.
- `CUSTOM_DOMAINS_ENABLED` включён (`1`) на обеих нодах; карточка «Свой домен» видна в
  панели на вкладке «Хостинг». 14.11.2026 подключён тестовый домен `nestdevtest.ru`
  (apex + `www`); TXT/A/CNAME настроены, проверка ждёт публикации делегирования `.ru`.
- `custom.nestdev.ru` → `178.236.27.102` (A, TTL 3600) — target для CNAME/apex готов.
- `nestdevtest.ru` (reg.ru, NS `ns1/ns2.reg.ru`): `A @` → `178.236.27.102`,
  `CNAME www` → `custom.nestdev.ru`, `TXT _nestdev-verify` и `TXT _nestdev-verify.www` с одним
  токеном. Публичные резолверы и API обеих нод пока получают `NXDOMAIN` на весь домен:
  реестр `.ru` ещё не опубликовал делегирование (serial `4071096` не менялся).
- 14.11.2026 UI custom domains исправлен: имена записей показываются относительно зоны
  (`_nestdev-verify`, `_nestdev-verify.www`, `@`, `www`), полное имя — в подсказке. Причина:
  reg.ru сам дописывает домен, и FQDN в поле «Имя» давал
  `_nestdev-verify.nestdevtest.ru.nestdevtest.ru` (`3bb0714`).
- `host.nestdev.ru` — bare CNAME target; TLS-ошибка на нём ожидаема и не является ошибкой
  custom domains (wildcard `*.host.nestdev.ru` не покрывает bare-имя).
- `node-2` включена 14.11.2026; выкатка `43644567616` доставила ей актуальные compose/Caddy
  и reload-таймер, обе ноды работают на `3bb0714`. Общий Gluster `caddy-data`, блокировки Caddy
  и HA-переключение custom domains ещё не проверены.
- Проверки: CI/deploy `43644567616` — success; сборка `3bb0714` на обеих нодах;
  предыдущая полная проверка — `npm test` сервера 1828 тестов, 0 fail, 10 skip;
  `tsc` server/frontend — 0; `npm run build` — ok; Caddy 2.11.8 `Valid configuration`.
- Первая выкатка `ecbc9d6` упала на `ERR_MODULE_NOT_FOUND: tldts`; deploy откатил API на
  предыдущую сборку, затем Dockerfile был исправлен (`5551969`). Не удалять вложенные
  зависимости `server/node_modules` из production-образа.

## 3. Env-файлы

### `node-1`

- Основной файл: `/home/Misha/webnestdev/src/.env`.
- Права `600`.
- Compose-проект использует его для API, runner и HA-override.
- `NODE2_PG_PASSWORD` уже записан фактическим значением роли `webnestdev` на `node-2`.
- `WEBNESTDEV_RUNNER_TOKEN` и `NODE1_RUNNER_TOKEN` совпадают с токеном `node1-runner`.

### `node-2`

Здесь **нет основного `.env`**, и создавать его пустым нельзя. Compose использует два файла:

- `/home/ubuntu/webnestdev/src/runtime.env`
- `/home/ubuntu/webnestdev/src/node2.env`

Это подтверждается меткой контейнера:

```text
com.docker.compose.project.environment_file=
  /home/ubuntu/webnestdev/src/runtime.env,
  /home/ubuntu/webnestdev/src/node2.env
```

Не копировать `.env.bak` и не создавать новый `.env`: остальные настройки второй ноды
уже лежат в `runtime.env` и `node2.env`, включая `NODE2_PG_PASSWORD`.

Оба файла должны содержать `WEBNESTDEV_RUNNER_TOKEN` и `NODE1_RUNNER_TOKEN` с тем же
значением, что и `node2-runner`. Секреты не печатать и не коммитить.

## 4. Runner-токен

- Контейнеры: `node1-runner` на `node-1`, `node2-runner` на `node-2`.
- API читает `WEBNESTDEV_RUNNER_TOKEN`; HA-override также использует `NODE1_RUNNER_TOKEN`.
- Токены `node1-runner`, `node2-runner`, API на `node-1` и API на `node-2` должны совпадать.
- На момент среза совпадение проверено, длина каждого токена — 64 символа.
- Скрипт синхронизации: `deploy/scripts/vm-deploy.sh`, режим `MODE=token`.
- Режим не перезапускает сервис; после записи API нужно перезапустить штатным compose,
  если он уже работает.

На `node-1`:

```bash
ssh node1 'MODE=token bash -s' < deploy/scripts/vm-deploy.sh
```

На `node-2` нужно явно передать **оба** env-файла:

```bash
ssh node2 'MODE=token APP_DIR="$HOME/webnestdev/src" ENV_FILE="$HOME/webnestdev/src/runtime.env" bash -s' \
  < deploy/scripts/vm-deploy.sh
ssh node2 'MODE=token APP_DIR="$HOME/webnestdev/src" ENV_FILE="$HOME/webnestdev/src/node2.env" bash -s' \
  < deploy/scripts/vm-deploy.sh
```

Если в логе появилось `.../.env нет — RUNNER_TOKEN не синхронизирую`, выбран не тот файл:
на `node-2` это должны быть `runtime.env` и `node2.env`.

## 5. `NODE2_PG_PASSWORD`

- Это фактический пароль роли `webnestdev` на PostgreSQL `node-2`, а не заглушка.
- Значение уже записано в `/home/Misha/webnestdev/src/.env` на `node-1`.
- На `node-2` оно лежит в её compose env-файлах.
- `docker compose -f docker-compose.yml -f docker-compose.override.yml config --quiet`
  на `node-1` проходит без ошибки о missing value.
- Значение не выводится в чат и логи.

Для будущей ротации/переноса используется режим `MODE=pg-password`:

```bash
ssh node1 'MODE=pg-password PG_PASSWORD_FILE=/tmp/node2-pg.secret bash -s' \
  < deploy/scripts/vm-deploy.sh
```

`PG_PASSWORD_FILE` — временный файл с правами `600`; скрипт читает его, обновляет
`NODE2_PG_PASSWORD` в env, удаляет временный файл и не печатает значение. Режим не
перезапускает сервис.

После записи проверять только результат, не значение:

```bash
ssh node1 'cd "$HOME/webnestdev/src" && docker compose \
  -f docker-compose.yml -f docker-compose.override.yml config --quiet && echo compose-ok'
```

## 6. Деплой

- GitHub Actions деплоит `node-1` (`deploy/scripts/vm-deploy.sh`), затем шаг
  `Deploy to node-2 over SSH` запускает на `node-1` `deploy/scripts/node2-sync.sh`: образ
  передаётся на `node-2` по SSH (`docker save | ssh | docker load`, GHCR ей отвечает
  `unauthorized`), обновляются `docker-compose.yml`/`Caddyfile`/`preview-tls.caddy`,
  пересоздаются API и брокер с `--no-deps`, гасится legacy postgres, проверяются `/api/ready`
  и сборка. По умолчанию `SYNC_NODE2=1`: недоступная `node-2` — ошибка выкатки, а не зелёный
  статус; `SYNC_NODE2=0` — только осознанный одиночный режим.
- В той же выкатке HA-код из `deploy/ha/runtime-files.txt` устанавливается в
  `/opt/webnestdev-ha` на **обеих** нодах, SHA-256 сверяется после копирования, а
  failover-контроллеры перезапускаются только при изменении файлов/unit'ов или если сервис
  не active. Ошибка установки или несовпадение SHA — ошибка выкатки.
- Runner обновляется автоматически на обеих нодах (`deploy/scripts/update-runner.sh`): раньше
  он оставался на прежней сборке, пока сервис уже работал на новой. С 13.11.2026 скрипт
  также гарантирует локальный каталог кэша, bind-mount и переменные `WEBNESTDEV_PREVIEW_CACHE_*`
  и пересоздаёт runner, если образ тот же, а конфигурация кэша неполная.
- `MODE=image` больше не поднимает legacy `postgres` из базового compose: с production
  override `up` идёт с `--no-deps`, а запущенный контейнер останавливается после выкатки.
- Полный деплой на `node-2` вручную по-прежнему возможен (`vm-deploy.sh` на ней), но штатный
  путь — шаг workflow выше.
- `MODE=token` и `MODE=pg-password` только пишут env и не перезапускают сервис.
- `MODE=housekeeping` (и тот же шаг в конце image-выкатки на обеих нодах) ротирует логи
  хоста: journald ограничен `SystemMaxUse=200M`, для `/var/log/glusterfs` ставится
  `logrotate` (50 МБ × 2). Данные проектов и бэкапы не трогаются.
- Сервер раз в час убирает каталоги в `SANDBOX_DIR`, для которых нет проекта в базе
  (порог `SANDBOX_GC_HOURS`, по умолчанию 24 ч; `SANDBOX_GC_DRY_RUN=1` — только показать,
  `SANDBOX_GC_ENABLED=0` — выключить). Служебные каталоги и `.project-backup-*`
  (страховочная копия прежней папки при восстановлении) не удаляются никогда.
- `MODE=image` — полная выкатка образа; не использовать его только ради env-синхронизации.
- В image-режиме на `node-1` токен runner синхронизируется автоматически.
- Для `node-2` учитывать её отдельные env-файлы из раздела 3 (`runtime.env` + `node2.env`).
- **Image-deploy не обновляет HA-скрипты.** `/opt/webnestdev-ha` ставится отдельно через
  `deploy/ha/install-node1.sh` и `install-node2.sh`. Если на ВМ остался старый checkout,
  установка из него вернёт контроллер без `switchover.py`/`control.py`. После изменений в
  `deploy/ha` скопировать актуальный каталог на обе ВМ и перезапустить оба failover-юнита;
  проверка — раздел 11.

## 7. Что проверять после работ с `node-2`

1. MWS: фактическое `status.hardware.power`. На 12.11.2026 после обратного прогона — `OFF`.
   Включать только под конкретную работу и по явной просьбе; после выключения проверять
   `power=OFF`.
2. SSH к `10.0.0.5` (через `node-1`) и `node2-runner` отвечают, пока узел в строю.
3. `node-1`: `/api/ready` = `200`.
4. Токены `node-1` и `node-2` совпадают, если обе ВМ использовались.
5. `docker compose config --quiet` на `node-1` проходит.
6. Прод не смотрит на базу/storage только на `node-2`.

## 8. Чего не делать

- Не называть `node-2` тестовой машиной и не откладывать её production-настройку как
  «тестовую заготовку».
- Не выключать `node-2` в середине работы: сначала завершить задачу, потом выключить.
- Не создавать пустой `.env` на `node-2` и не копировать `.env.bak`.
- Не ставить заглушку в `NODE2_PG_PASSWORD`.
- Не читать и не печатать `.env`, пароли и токены.
- Не переводить прод на базу/storage, которые живут только на выключенной `node-2`.
- Не оставлять `node-2` включённой без production-решения, но и не выключать её до
  завершения текущей задачи.

## 9. Двухнодовый тест 10.11.2026

Проверено на реальных ВМ при включённой `node-2`, без выключения прод-базы:

- `node-2` обновлена до production-образа `ghcr.io/misha4323223/webnestdev:sha-af837ac1659f`
  (build `af837ac1659f32154c7936646dacc23ab7a6b4af`); API и `node2-runner` отвечают,
  PostgreSQL — streaming standby от `10.0.0.4`. Синхронизация `node-2` из workflow появилась
  после этого прогона, поэтому здесь она ещё выкатывалась вручную.
- NLB `webnestdev-nlb-main` видит оба бэкенда (`tcp:80`, `tcp:443`) в состоянии `OK`.
- При нагрузке на `node-2` новый проект A размещён на `node-1`; terminal на `node-1`
  выполнился (`node v26.13.0`).
- При нагрузке на `node-1` новый проект B размещён на `node-2`; terminal через runner
  `node-2` выполнился, preview-контейнер на `node-2` открывался через Caddy **обеих** ВМ.
- После снятия нагрузки с `node-1` (и при нагрузке на `node-2`) новый проект C снова
  размещён на `node-1`; terminal и preview на `node-1` работают. То есть освободившаяся ВМ
  снова принимает проекты, а не остаётся «выключенной из размещения».
- В `docker-compose.override.yml` на `node-1` добавлен
  `WEBNESTDEV_NODE_ADDRESS: 10.0.0.4:8790` (бэкап `.bak-20261110b`), чтобы API на `node-2`
  мог исполнять проекты, привязанные к `node-1`. Compose config проходит, API пересоздан,
  `/api/ready` = `200`, публичный `https://nestdev.ru/api/ready` = `200`.
- `deploy/ha/failover.py` исправлен: после перезагрузки поднимаются не только API, но и
  broker/Caddy с `restart=no` (`all_services_running`). 6 unit-тестов проходят; файл
  установлен на обе ВМ, сервисы active.
- 10.11.2026 на обе ВМ установлен полный актуальный `deploy/ha`, включая `switchover.py` и
  `control.py`; подробности, live switchover и холодный старт — в разделе 11.

Историческое ограничение preview при двух репликах (исправлено 10.11.2026, см. §10):
контейнерный preview, запущенный **локальным** API
на `node-1`, хранит прямой адрес Docker-моста (например, `172.21.0.4:3000`) и не открывает
relay runner'а. Через Caddy `node-1` он работает, через Caddy `node-2` — нет. Preview,
запущенный на `node-2` через runner, открывает relay и доступен с обеих ВМ. Static-preview
по-прежнему живёт в процессе API (слушатель на `127.0.0.1`) и намеренно не пишется в общий
реестр, поэтому вторая реплика о нём даже не знает. Это ограничение только preview; API,
PostgreSQL, terminal и размещение проектов работают на обеих ВМ.

Как это выглядит в жизни (10.11.2026, 09:34 UTC): пользователь запустил preview проекта
«Крот» (`3a6cb9b5-…`, pinned `node-1`) через API на `node-1`; terminal работал, а публичный
адрес то открывался, то отдавал «Предпросмотр недоступен» — NLB направлял iframe то на
дверь `node-1` (она видит контейнер), то на дверь `node-2` (до `172.21.0.4` из другой
Docker-сети не доходит). После выключения `node-2` в 09:36 весь трафик пошёл на `node-1`,
и preview сразу начал отображаться. Это не сбой приложения и не потеря данных: агент видел
приложение, потому что его проверки шли через узел-владелец/runner.

Реализованное 10.11.2026 направление: дверь-не-владелец проксирует запрос на приватную
дверь владельца, а owner-адрес хранится в общем реестре и для container, и для static.
Локальный runner-relay для этого не понадобился; подробности и проверка — в §10.

После теста временный пользователь, проекты A/B/C, preview-контейнеры, ballast и
`/var/lib/webnestdev/data/ha-test` удалены; в базе снова 18 проектов (`node-1` — 3,
`node-2` — 15). `node-2` выключена, MWS `power=OFF`.

## 10. Cross-replica preview: исправление 10.11.2026

Причина: публичная дверь (порт `8788`) каждой реплики получает запросы от NLB, но запись
preview хранила только адрес контейнера в Docker-сети (`172.21.0.4:3000`). Дверь `node-2`
не могла дойти до Docker-моста `node-1`, поэтому один и тот же публичный адрес то работал,
то отдавал «Предпросмотр недоступен». Static-preview вообще не сохранялся в общий реестр:
его слушатель живёт на `127.0.0.1` внутри конкретного процесса API.

Что изменено в коде (рабочее дерево, без коммита):

- `PreviewState`/`PreviewStatus` и общая таблица preview получили `owner_address`.
  Миграция `ensure_preview_table` добавляет колонку и разрешает `mode IN ('container','static')`.
- Для контейнера owner — приватная дверь узла контейнера (`10.0.0.4:8788` или
  `10.0.0.5:8788`); для static — дверь процесса, который держит слушатель.
- Дверь, не являющаяся владельцем, проксирует HTTP и WebSocket (включая HMR) на дверь
  владельца по приватной сети, сохраняя публичный `Host`, cookie и тело запроса
  (`server/src/preview/peer-door.ts`). Ticket/cookie проверяются на обеих дверях.
- Static теперь пишется в общий реестр с owner-адресом, поэтому вторая реплика о нём знает.
- `deploy/node1` и `deploy/node2` публикуют `8788` только на приватный IP ВМ:
  `10.0.0.4:8788:8788` и `10.0.0.5:8788:8788`.
- Обе ВМ получили `WEBNESTDEV_NODE_ADDRESS` (`10.0.0.4:8790` / `10.0.0.5:8790`), чтобы
  owner-адрес определялся и при локальном запуске.

Проверено в production 10.11.2026 (временный пользователь и проект удалены после теста):

- Контейнерный preview проекта на `node-1`: `host=172.21.0.4`, `ownerAddress=10.0.0.4:8788`;
  запрос через дверь `node-2` с публичным Host и ticket вернул HTML приложения и вставил
  pick-bridge. Это исходный сценарий бага — теперь он работает.
- Контейнерный preview проекта на `node-2`: `ownerAddress=10.0.0.5:8788`; запрос через
  дверь `node-1` вернул приложение.
- Static-preview на `node-2`: `host=127.0.0.1`, `ownerAddress=10.0.0.5:8788`; запрос через
  дверь `node-1` вернул статическую страницу. Static-строка при этом видна в общем реестре.
- Обе приватные двери доступны в обе стороны (`10.0.0.4:8788` ↔ `10.0.0.5:8788`).
- `/api/ready` на обеих ВМ и `https://nestdev.ru/api/ready` отвечают `200`.
- Реальные preview-строки, появившиеся во время выкатки, уже содержат `owner_address`
  (`node-1`, container и static); их не удаляли.

Известное ограничение, не относящееся к preview: при ручном переносе проекта между узлами
каталог общего sandbox может оказаться созданным от `root`, и API на другой ВМ не сможет
сделать `chmod` (`EPERM`). Это вопрос общего storage/владельца каталога, а не cross-replica
двери; для production-HA его нужно закрыть отдельно.

После проверки `node-2` выключена, MWS `power=OFF`; публичный прод продолжает работать
через `node-1`.

Важно до штатной пересборки: hotfix-образ существует только локально на обеих ВМ и не
запушен в GHCR. Перезагрузка ВМ безопасна — Docker поднимет уже созданный контейнер с этим
образом. Но `docker compose up` без `WEBNESTDEV_IMAGE=webnestdev:preview-owner-20261110`
вернёт старый `sha-30b7bf876c1e`, а на `node-2` compose нужно запускать с её env-файлами
`runtime.env` и `node2.env` (см. §3). После коммита и сборки в CI заменить образ штатным.

## 11. HA-код и live-проверка 10.11.2026

Проверено на рабочей паре; прод в это время обслуживался через NLB.

- На `node-1` и `node-2` установлен актуальный `deploy/ha` из рабочего дерева. Резервные
  копии прежних каталогов: `/opt/webnestdev-ha.bak-20261110112118` на `node-1` и
  `/opt/webnestdev-ha.bak-20261110112139` на `node-2`.
- На обеих ВМ есть `/opt/webnestdev-ha/switchover.py` и `control.py`, на каждой ВМ свой
  failover-юнит active, `HA_CONTROL_PATH=/var/lib/webnestdev/data/ha-switchover.json`,
  `HA_SWITCHOVER_TIMEOUT_SECONDS=180`.
- Плановый switchover `node-1 → node-2` 10.11.2026: `target_ready` в 11:24:12 UTC,
  `source_stopped` в 11:24:28, `promoted` в 11:24:32. `node-2` стала primary, API и Caddy
  ответили `200`, запись в PostgreSQL проверена временной таблицей; `node-1` продолжила
  отдавать API через primary `node-2`.
- Rejoin `node-1` выполнен в 11:26:25 UTC: `pg_is_in_recovery()=t`,
  `pg_stat_wal_receiver.status=streaming`, отставание `replay_lsn` нулевое.
- Обратный плановый switchover `node-2 → node-1` в 11:27:09–11:27:24 UTC вернул primary на
  `node-1`; `node-2` продолжила API через `node-1`.
- Rejoin `node-2` выполнен в 11:28:00 UTC: standby `t`, `streaming` от `10.0.0.4`;
  `pg_stat_replication` на `node-1` показывает `17/main|streaming|async`.
- Холодный старт `node-2` после rejoin проверен: MWS `power=ON` в 11:31 UTC, автоматически
  поднялись `postgresql@17-main` (standby), `webnestdev-failover-node2`, broker/API/Caddy и
  `node2-runner`; `/api/ready` и Caddy — `200`, `SANDBOX_RUNTIME=runsc`,
  `BROKER_RUNTIME=runsc`, Docker видит `runsc`.
- Публичный `https://nestdev.ru/api/ready` и `/` — `200`; `node-1` primary, `node-2`
  standby.
- После проверки `node-2` выключена; MWS подтвердил `power=OFF`.

**Повторный destructive-прогон 10.11.2026.** Выполнен на текущем `deploy/ha` с реальным
`power=OFF` в обе стороны, но с временным `cluster.quorum-type=none`: текущий код не
размораживает Gluster после потери peer. Это тестовый обход, а не штатное поведение.

- `node-1` → `node-2`: power-off начат 13:32:29 UTC, подтверждён 13:33:43; `suspect`
  13:34:07, fencing/promotion 13:35:06–07; API `200` 13:35:16, публичный сайт `200`
  13:35:21. RTO 1 мин 38 с от подтверждённого отказа.
- `node-2` → `node-1`: power-off начат 13:53:06, подтверждён 13:54:34; `suspect`
  13:54:53, fencing/promotion 13:55:39–40; API `200` 13:55:54 (один краткий `502`
  в 13:55:48). RTO 1 мин 20 с.
- После promotion: 18 проектов, 5 сайтов, запись временной таблицей проходит; сайты
  `my-furniture.host.nestdev.ru` и `my-sayt.host.nestdev.ru` — `200`. Rejoin обоих узлов
  дал streaming standby с нулевым лагом.
- Финальное состояние: `node-1` primary, `node-2` standby; при обоих включённых узлах
  `quorum-type=auto`, после выключения `node-2` — `none` (единственный узел), публичный
  `ready=200`; MWS `power=OFF`.

**Эти блокеры закрыты 10.11.2026 (см. §12).** Внешний management-IP `node-2` остаётся
динамическим — это свойство NAT MWS, а не дефект: адрес нужно читать из API
(`status.network.networkInterfaces[].addresses[].oneToOneNat.external.ipAddress`), в одном
прогоне он менялся `111.88.128.219` → `111.88.131.185`. Штатный путь остаётся прежним:
`10.0.0.5` через ProxyCommand на `node-1`; прямой SSH по текущему NAT — только для
диагностики, пока `node-1` жив.

Порядок production-запуска — в [`PRODUCTION_LAUNCH.md`](PRODUCTION_LAUNCH.md),
разделы 4.5–6 и 12.

## 12. Полный production-like прогон 10.11.2026

Что исправлено в коде (`deploy/ha`, рабочее дерево):

1. **Storage-quorum на переходе standby → primary.** `storage_quorum.desired()` больше не
   возвращает `None` для standby: если peer недоступен и MWS подтвердил `power=OFF`, quorum
   переводится в `none` до promotion. Если peer включён или MWS недоступен — остаётся `auto`
   (защита от split-brain при сетевой изоляции).
2. **Мёртвый FUSE-моунт.** `control.read()` превращает `Transport endpoint is not connected`
   в `RuntimeError`, поэтому failover приостанавливается, а не идёт в fencing вслепую.
   `failover.storage_ready()` проверяет не только `ismount`, но и тип `fuse.glusterfs` и
   реальное чтение каталога. `ensure_local_services()` не поднимает API на непроверенном
   storage.
3. **Automount/самовосстановление Gluster.** `deploy/ha/storage-ensure.sh` +
   `webnestdev-storage.service`/`.timer` (каждые 30 с): монтирует через systemd-юниты
   (а не `mount(8)`, иначе systemd снимает чужой FUSE-процесс), проверяет чтение, а при
   мёртвом моунте останавливает держащие его контейнеры, перемонтирует и поднимает их
   обратно. При загрузке юнит идёт `Before=docker.service`; в fstab добавлен `nofail`.
4. **Rejoin и replication slot.** `standby.sh` проверяет слот, создаёт его и падает с
   понятной ошибкой, если создать не удалось. Попутно исправлен `.pgpass`: база `*` вместо
   `replication` — иначе проверка слота в базе `postgres` шла без пароля
   (`no password supplied`).
5. **Права каталогов проектов.** runner создаёт workspace от uid 1000, API повторяет
   `chmod` при `EPERM`; до выхода образа владельца нормализует
   `webnestdev-sandbox-ownership.timer` (новый проект на «чужой» ВМ иначе оставался
   `root:root`, и терминал падал с `Permission denied`). С 10.11.2026 таймер чинит дерево
   **рекурсивно**, включая `node_modules`: в проекте «3D-игра» остались root-owned каталоги
   от старых запусков, и `npm install` падал с `EACCES: permission denied, unlink
   '.../node_modules/@types/.three-QehKYDIT/...'`. Исправлено на живой базе (58 вложенных
   элементов), unlink от uid 1000 проверен. Кроме таймера есть ручная ручка
   `POST /api/admin/projects/:id/permissions` (код готов, в проде — со следующей сборкой образа);
   на ВМ без нового образа ремонт запускается как `sudo systemctl start
   webnestdev-sandbox-ownership.service`.
   **17.11.2026, 17:19 UTC:** таймер обходил только `SANDBOX_DIR`
   (`/var/lib/webnestdev/sandboxes`), а проекты в `local`-режиме лежат в
   `/var/lib/webnestdev/workspaces`. Поэтому `root:root` в `node_modules` там не исправлялся,
   и API писал `[sandbox] ... EPERM chmod .../node_modules`. Скрипт теперь обходит оба корня с
   дедупликацией; затронутые деревья нормализованы на `node-1` и `node-2`.

Результаты прогона (реальные `power=OFF`, без ручного обхода quorum):

- **node-1 → node-2.** После `power=OFF` `node-1` (14:54:52) выжившая `node-2` сама
  перевела quorum в `none`, дождалась storage и повысилась: PG primary 15:00:43, API `200`
  15:00:53. Публичный `ready=200` восстановился в 15:01:3x. Это первый прогон, где
  понадобилось ручное вмешательство только из-за мёртвых моунтов — после установки
  storage-guard они восстанавливаются автоматически (проверено в обратном прогоне).
- **RPO.** Непрерывная запись `ha_rpo_probe` с fsync ~3.5 строк/с. Последняя подтверждённая
  запись перед падением — `seq 289` в `14:55:10.185Z`; на новом primary максимум `289`.
  Потерь нет (RPO = 0 строк).
- **node-2 → node-1 (реверс).** `power=OFF` `node-2` в 15:06:33; публичный `502` с 15:06:49,
  `200` с 15:08:08 — **RTO 79 с** (было ~6 мин из-за мёртвого моунта). Последняя
  подтверждённая запись `seq 358` в 15:06:33, на новом primary `392` — все подтверждённые
  записи выжили (RPO = 0).
- **Rejoin.** Оба узла вернулись как streaming standby с нулевым лагом; слоты `node1` и
  `node2` созданы `standby.sh` автоматически, вручную ничего не создавалось.
- **NLB.** Оба бэкенда принимают публичный трафик одновременно (в одном окне 5 мин:
  `node-1` — 286 запросов, `node-2` — 5). Публичный адрес не меняется.
- **Приложение на каждом узле.** Проект, созданный на `node-2`, прошёл терминал
  (`node v26.13.0`, запись файла), preview поднялся в container-режиме
  (`ownerAddress=10.0.0.5:8788`), билет обменивался на cookie (`204`) и страница приложения
  отдавалась (`200`, HTML приложения + pick-bridge). После падения `node-1` проект,
  привязанный к мёртвой `node-2`, автоматически переехал, и терминал выполнился на `node-1`.
- **Backup/restore drill.** Свежий `pg_dump -Fc` восстановлен в отдельную БД: счётчики
  совпали с живой базой (18 проектов, 18 пользователей, 7692 сообщения); дампы и
  `SHA256SUMS` лежат в `/var/backups/webnestdev-merge/`.
- **Данные не разъезжаются.** Причина расхождения 10.11.2026 — API на `node-1` был
  подключён к старому Docker-Postgres `src-postgres-1`, а `node-2` — к system PostgreSQL.
  Базы слиты по `message_id` (348 сообщений из старой базы, конфликтов ID нет), API
  переведён на system PG через `docker-compose.override.yml`, legacy-контейнер остановлен
  (`restart=no`), дампы обеих баз сохранены. Сейчас оба узла читают одну базу.

Остаточные риски (не блокируют текущий запуск):

- Replica 2 без witness: при сетевой изоляции (MWS говорит `power=ON`) запись замораживается
  через `auto`, но автоматического арбитража нет. Нужна третья witness-ВМ.
- `node-2` 2 vCPU / 4 ГБ хватает текущей нагрузке; preview/sandbox-ёмкость и диск под
  storage — отдельная задача перед production-масштабом.

## 13. Проверки 10.11.2026: общие лимиты, egress, отказ провайдера

### Общие лимиты входа (4.1) — закрыто

Проверено на живой паре, а не на локальном стенде:

- каждая нода — своя реплика API (`127.0.0.1:8787`), база одна (`node-1:5433`);
- 5 попыток `POST /api/admin/login` с одним адресом на `node-1` + 5 на `node-2` — все 10 прошли
  проверку лимита (лимит по аккаунту `adminLogin` = 10); 11-я с `node-1` — `429` и
  `Retry-After: 898`, 12-я с `node-2` — тоже `429`;
- после `docker restart src-webnestdev-server-1` на `node-2` счётчик остался `13`, ответ — `429`:
  рестарт окна не обнуляет;
- тестовые ключи `subject:adminLogin:accept41*` удалены из `webnestdev_rate_limits`; чужие окна
  не тронуты; `/api/ready` 200 локально и на `https://nestdev.ru`.

### Egress-фильтр (5.1) — включён в проде 10.11.2026

- В `deploy/node1/docker-compose.override.yml` и `deploy/node2/docker-compose.override.yml`:
  `EGRESS_MODE: allowlist`, `EGRESS_ENFORCE: "1"`.
- На обеих нодах `webnestdev-egress.service` `active` и `enabled` (на `node-2` установлен
  впервые), в `DOCKER-USER` — 6 правил с комментарием `webnestdev-egress`.
- Проверка `MODE=egress` на каждой ноде: прокси жив (`mode=allowlist`, 33 домена), сервер ходит
  наружу сам (200), через прокси npm registry 200, `example.com` → 403, контейнер проекта
  ставит пакеты через прокси 200, прямой сокет из контейнера не открывается. Вручную:
  `github.com` через прокси 200, `example.com` 403.
- API на обеих нодах 200, публичный `https://nestdev.ru/api/ready` 200.
- Аварийный выключатель: `EGRESS_MODE: private-only` (публичное разрешено, обход закрыт),
  затем `EGRESS_ENFORCE: "0"` (полный откат). После изменения — пересоздать контейнер сервера.
- **Ловушка на `node-2`:** там нет `.env`, compose читает `runtime.env` и `node2.env`; ручной
  `MODE=egress` без `COMPOSE_ENV_FILES=runtime.env,node2.env` даёт ложное «прокси не отвечает»
  и снимает правила.

### Отказ провайдера модели (7.3)

- Сетевой трафик контейнера API (`172.30.0.4`) на `:443` отклонялся правилом в `DOCKER-USER`
  примерно 45 секунд; правило снято в `trap`, остатков нет.
- Вызов `https://polza.ai/api/v1/models` из контейнера: `200` → `000` (обрыв) → `200` после
  снятия правила; `/api/ready` и `https://nestdev.ru/` всё время отвечали `200`; контейнер не
  перезапускался (`StartedAt` тот же, `RestartCount=0`).
- Ограничение: полноценный запуск агента в окне отказа не выполнялся — проверены изоляция и
  живучесть API, а не текст ошибки в чате. Обработка кодов провайдера покрыта
  `provider-errors`/`provider-retry` тестами.
- Отдельная находка: у запроса к модели (OpenAI-совместимый провайдер) нет собственного
  таймаута — он полагается на `AbortSignal` запуска. При «чёрной дыре» (соединение без ответа)
  шаг может ждать, пока запуск не прервёт пользователь. Это кандидат на отдельную правку с
  тестом, не входившую в сегодняшний блок.

### Переполнение диска (7.3) — не имитировалось

Том реплицируется на `node-2` (19 ГБ), заполнение до 75 % задело бы и прод, и кворум Gluster.
Логика давления (пороги 75/68, остановка на цели, защита активных проектов) покрыта
`server/src/storage/archive-scheduler.test.ts`, archive/wake принят в проде в 1.3. Для честного
учения нужен отдельный том (loop-устройство) или тестовая нода.

## 14. PITR: WAL-архив и восстановление на момент времени (10.11.2026)

Пункт 4.4 в части PITR. Скрипт `deploy/scripts/pg-pitr.sh`, установлен как
`/usr/local/sbin/webnestdev-pg-pitr`; эксплуатация и drill — `POSTGRES_BACKUP.md` §5.

Что сделано на проде:

- `archive_mode=on`, `archive_command` кладёт WAL в `/var/lib/postgresql/wal-archive`
  (локальный диск: каталог под `/var/lib/webnestdev` каждую минуту переводит на uid 1000
  `webnestdev-sandbox-ownership.timer`, WAL там жить не может);
- таймеры `webnestdev-pg-basebackup.timer` (вс 04:30 UTC, хранится 2 копии) и
  `webnestdev-pg-wal-prune.timer` (05:00 UTC, WAL старше 21 суток);
- base backup 88 МБ снимается за ~4 с; WAL-сегмент 16 МБ.

Учение (10.11.2026):

- две метки в рабочей базе с разницей 3 с; restore через `pg-pitr.sh restore` на момент между
  ними — в восстановленной базе `rows=1:before`, второй метки нет, `webnestdev_projects=18`;
- восстановление заняло 1–3 с, остановка ровно перед коммитом следующей транзакции
  (`recovery stopping before commit of transaction ...`) — это и есть PITR, а не «последний дамп»;
- учебный кластер поднимается на порту 5544 и удаляется `pg-pitr.sh stop`; тестовые таблицы
  `webnestdev_pitr_probe*` удалены из рабочих баз.

Три ловушки, найденные по ходу (все исправлены в скрипте):

1. `archive_command` с `test ! -f` не идемпотентен: если файл уже в архиве, PostgreSQL считает
   сегмент неархивированным и повторяет вечно (наблюдали `failed_count=24` и стоящую
   архивацию). Теперь `cp` во временный файл + `mv`.
2. Без `recovery.signal` PostgreSQL завершает recovery на конце base backup и игнорирует
   `recovery_target_time` — выглядит как «восстановление прошло, а метки нет».
3. Учебный кластер при `promote` с включённым `archive_mode` писал свои timeline-файлы в общий
   архив, и следующий restore падал на «requested timeline N is not a child of this server's
   history». Теперь у drill `archive_mode=off`.

**Вывоз в S3 (10.11.2026).** Написан `deploy/scripts/pg-pitr-s3.sh` и таймер
`webnestdev-pg-pitr-s3.timer` (каждые 5 минут, установлены через `pg-pitr.sh setup`):

- каждый новый сегмент — `<prefix>/pitr/wal/<сегмент>`, рядом `index.txt` (вместо ListObjects);
- base backup упаковывается в `<ts>.tar.gz` и уходит в `<prefix>/pitr/basebackup/`, рядом
  `latest.txt` с номером последней копии;
- в образ добавлены CLI-команды `put-object`, `get-object`, `head-object` с проверкой, что ключ
  лежит под `<prefix>/pitr/` и без `..`; хост стримит файл в контейнер, своих ключей у него нет;
- восстановление из бакета — `sudo env RESTORE_TIME='…' /usr/local/sbin/webnestdev-pg-pitr
  restore-s3` (или `S3_TS=<ts>` для конкретной копии).

**Включено 11.11.2026.** Образ `sha-343ee73fc0c4` содержит CLI `put-object`/`get-object`/
`head-object`; таймер `webnestdev-pg-pitr-s3.timer` выгрузил 18 WAL-сегментов, `index.txt`, base
backup `20261110T223005Z.tar.gz` (17 МБ) и `latest.txt`, оба объекта подтверждены
`head-object`. При первом запуске найден и исправлен баг `local dir="$1" tar="$dir.tar.gz"`
(`dir: unbound variable` под `set -u`) — из-за него после WAL не выгружался base backup;
исправленный `pg-pitr-s3.sh` стоит на обеих нодах. Вывоз и `restore-s3` работают.

**Стабильная копия (19.11.2026, 20:23 UTC).** В S3 добавлен отдельный указатель
`<prefix>/pitr/basebackup/stable.txt`; `latest.txt` теперь означает только самую новую
загруженную копию, а `restore-s3` по умолчанию берёт `stable.txt`. Новая base backup
загружается сразу и не переключает stable; после выдержки `STABLE_PROMOTE_DAYS` (7 дней) и
учебного `restore-s3` оператор выполняет `webnestdev-pg-pitr-s3 promote`. Старые объекты
base backup в S3 сохраняются, поэтому при плохой новой копии остаётся предыдущая рабочая.
На момент включения `latest` и `stable` указывают на `20261117T213209Z` (17.11.2026);
восстановление из S3 не запускалось, только проверены указатели.

**02.12.2026, 19:20–19:35 UTC — RPO ограничен часом, `stable` продвинут.**
`archive_timeout` был `0`: последний сегмент ушёл в архив в 06:11, и RPO равнялся времени
заполнения 16 МБ (13+ часов). Теперь `archive_timeout=1h` на обеих нодах, `WAL_KEEP_DAYS`
снижен с 21 до 8 (при ~380 МБ/сутки это ~3 ГБ вместо ~8 ГБ), `STABLE_PROMOTE_DAYS` — с 7 до 3:
недельный base backup делал семидневный карантин недостижимым, `stable` отставал на 1–2 недели.
Drill из S3 на копии `20261129T043903Z` с пустым локальным архивом (`ARCHIVE_DIR=/tmp/empty-archive`)
восстановил базу на `2026-12-01 12:00:00+00` за 2 с (10 сегментов, `recovery stopping before
commit of transaction 260189`), после чего `stable` переключён на 29.11 в 19:25 UTC. В скрипты
добавлены: догон локальных копий, которых нет в бакете; фильтр `index.txt` по timeline из
`backup_label` (раньше drill падал на удалённых сегментах) и `</dev/null` у `docker exec` в цикле
скачивания (без него скачивался один сегмент, а WAL брался из локального архива). Скрипты
установлены через `pg-pitr.sh setup` на `node-1` и `node-2`.

Осталось по 4.4: вынос primary на отдельный от API инстанс. TLS на участке
HAProxy ↔ PostgreSQL **включён 21.11.2026, 22:08 UTC** на обеих нодах; **22.11.2026, 07:33 UTC**
он переведён с общего self-signed сертификата на отдельный CA и уникальные сертификаты нод
(`pg_pki.sh`): `ssl=on`, HBA только `hostssl`, HAProxy — `ssl verify required ca-file
/etc/haproxy/pg-ca.crt` с обязательным `alpn postgresql`, standby — `sslmode=verify-full`.
Проверено: API обеих нод — `200`, все соединения приложения — TLS 1.3, plaintext к `5433`
отклоняется, fingerprint нод разные, старый CA не проходит проверку, ручная ротация и
`auto-rotate` работают. Подробности и остаточные риски — в
[`PG_PKI_2026-11-22.md`](PG_PKI_2026-11-22.md) и
[`HA_TWO_NODE_REMAINING.md`](HA_TWO_NODE_REMAINING.md).
Выкатка пока не ставит `pg-pitr.sh` автоматически — установка выполнена через `MODE=setup`;
перенос установки в `vm-deploy.sh` — следующий шаг.

## 15. Primary PostgreSQL перенесён на node-2 (10.11.2026)

> Историческая запись. После обратного прогона 12.11.2026 primary снова на `node-1`;
> актуальное состояние — раздел 19, а не откат, описанный ниже.

Пункт 4.4 в части «Postgres отдельно от API». `node-2` остаётся включённой постоянно
(решение пользователя: production-контур на двух узлах), поэтому отдельная ВМ под базу не
покупалась.

Как выполнено:

- planned switchover через штатный mailbox `data/ha-switchover.json`: `requested → target_ready
  → source_stopped → promoted` за ~12 с; `node-2` стал primary, `node-1` остановил локальную
  базу и продолжил отдавать API через HAProxy на peer;
- `node-1` возвращён standby'ом (`standby.sh 10.0.0.5 5432 node1`), слот `node1` создан
  автоматически, лаг 0;
- приложение не меняло `DATABASE_URL`: оба API ходят в локальный HAProxy `:5432`, цель которого
  переключает `db_proxy.py`;
- PITR перенесён на новую primary: `pg-pitr.sh setup` на `node-2`, `archive_mode=on`,
  `pg_switch_wal` → сегмент в архиве, base backup 88 МБ, drill на момент времени — только
  `before`-метка, 18 проектов;
- в `pg-pitr.sh`/`pg-pitr-s3.sh` добавлена защита: таймеры basebackup/prune/выгрузки
  отрабатывают только на primary (`pg_is_in_recovery() = f`), иначе после switchover обе ноды
  писали бы в один бакет.

Проверка после переезда: `node-2` — `pg_is_in_recovery()=f`, 18 проектов, API 200;
`node-1` — `in_recovery=t`, лаг 0, API 200; публичный `https://nestdev.ru/api/ready` — 200.

### Откат 10.11.2026 и простой (важно)

Пользователь решил выключить `node-2` примерно на две недели, поэтому в тот же день primary
возвращён на `node-1` (плановый switchover `node-2 → node-1`, rejoin `node-2`, слот `node2`,
лаг 0, оба API 200). Перед production-запуском базу нужно снова перенести на `node-2` —
порядок в [`PRODUCTION_LAUNCH.md`](PRODUCTION_LAUNCH.md).

Во время обратного переезда прод кратковременно лёг (несколько минут). Причины, чтобы не
повторить:

1. **Битый TLS-конфиг на `node-2`.** В `postgresql.auto.conf` были прописаны
   `ssl_cert_file`/`ssl_key_file`/`ssl_ca_file` на `/var/lib/postgresql/tls/*.crt`, а сами
   файлы — 0 байт. После рестарта PostgreSQL не стартовал (`could not load server certificate
   file ... no start line`), API остались без базы. Лечение: `ssl = off` (TLS ещё не включён),
   пустые файлы остались как напоминание — не включать TLS без валидного сертификата.
2. **Старый worker HAProxy на `node-1`.** После рестарта базы peer'а он держал мёртвые
   соединения, `/api/ready` висел; `sudo systemctl reload haproxy` вернул 200. Это теперь
   штатный шаг после рестарта PostgreSQL на соседней ноде.
3. **`archive_mode` слетает при rejoin.** `standby.sh` перезаписывает `postgresql.auto.conf`
   (новая `primary_conninfo`/слот), и `archive_mode`/`archive_command` исчезают. После
   каждого rejoin новой primary: `webnestdev-pg-pitr setup` + `show archive_mode` = `on`.
   Также исправлен `pg-pitr.sh`: `setup` больше не падает на `install` в самого себя
   («are the same file»), из-за чего `ALTER SYSTEM archive_mode` раньше не выполнялся.

### Выключение `node-2` 10.11.2026

- Перед выключением: `node-1` — primary, `node-2` — standby, лаг 0, публичный `/api/ready` 200.
- **`sudo systemctl poweroff` на `node-2` не сработал** (завис на `cloud-init-hotplugd` и закончился
  перезагрузкой в 22:43). Поэтому: остановлены `postgresql@17-main` и `glusterd`, затем питание
  снято через MWS (`POST` с `metadata.etag` и `spec.hardware.power=OFF`, `gracefulShutdownTimeout
  90s`). MWS: `power=OFF`, `ready.state=OK`.
- После выключения: `ping 10.0.0.5` не проходит, `node-1` — primary, 18 проектов, API 200,
  `https://nestdev.ru/api/ready` 200; `sandboxes` и `data` читаются, в `gluster volume status`
  остались только brick'и `10.0.0.4`; контейнеры на `node-1` живы.
- Ограничения режима: нет failover (потеря `node-1` — ручное восстановление), Gluster — одна
  реплика, риск split-brain при неаккуратном включении. Включать `node-2` только когда `node-1`
  жив и является primary.

## 16. NLB и CDN для хостинга (11.11.2026)

### `node-2` включена для проверки (на момент проверки)

- MWS: `power=ON`, `ready.state=OK`; SSH через `node-1` работает. После тестов 4 preview
  машина снова выключена: `power=OFF`.
- `postgresql@17-main` — standby (`pg_is_in_recovery()=t`), API 200, `glusterd` и Docker активны.
- `node-1` — primary, `pg_stat_replication`: 1 реплика, лаг 0; публичный `/api/ready` 200.
- `gluster volume status`: по 2 brick'а на каждый из трёх томов (`data`, `sandboxes`, `sites`).

### NLB действительно балансирует

Проверка на живом сайте `https://my-furniture.host.nestdev.ru/` (страница ~24 КБ), 40 запросов
через NLB, счётчики сети контейнера `src-caddy-1` на каждой ноде:

| Нода | Принято (rx) | Отдано (tx) | Доля tx |
| --- | --- | --- | --- |
| `node-1` | +57 750 Б | +600 892 Б | 49,7% |
| `node-2` | +62 738 Б | +607 615 Б | 50,3% |

Вывод: NLB распределяет TCP-соединения между обеими нодами практически поровну; обе отдают
сайт из общего Gluster. Счётчики хоста для такой проверки не годятся — в них попадает
репликация Gluster.

### CDN-пилот (удалён 11.11.2026)

- Ресурс: `hosting-pilot` в `project-pimashin2015`, API `cdn.mwsapis.ru`
  (`POST /cdn/v1/projects/{project}/cdnResources/{name}`).
- Origin: `https://my-furniture.host.nestdev.ru`, Host header — тот же домен, HTTPS-редирект,
  кеширование «как у origin» с TTL 1 ч.
- Сгенерированный адрес: `https://top873590456.mwscdn.ru`, статус `Active` (раскатка по edge
  заняла ~10 минут, до этого часть edge отвечала 502/SSL-ошибкой — это нормально для
  `PROCESSING`).
- Проверки: HTML совпадает с origin побайтно (sha256), отдаётся с `x-edge-cache-status: MISS`
  всегда, потому что Caddy ставит `Cache-Control: no-cache`; CSS первый раз `MISS`, дальше `HIT`.
- Purge: `POST /cdn/v1/projects/{project}/cacheTasks/{name}` с
  `spec.action.purge.paths=["/styles.css"]`; задача дошла до `OK`, после неё CSS снова `MISS`,
  затем `HIT`.
- Цена: 0,8418 ₽/ГБ с НДС, без платы за запросы; квота 25 CDN-ресурсов по умолчанию.
- После проверки общей схемы пилот удалён (`DELETE .../cdnResources/hosting-pilot?ifExist=true`, 204).
  Превью не подключались.

### Общий wildcard-CDN для всех сайтов (включён 11.11.2026)

Цель — один CDN-ресурс на `*.host.nestdev.ru`, чтобы новые и существующие сайты попадали в
CDN без отдельных ресурсов.

| Объект | Значение |
| --- | --- |
| Сертификат Certificate Manager | `host-wildcard`, домены `*.host.nestdev.ru`, DNS-01, **`valid=true`** |
| CNAME для делегирования | `_acme-challenge.host.nestdev.ru` → `402a2f9f91e84d2eabe877c343f4c978.certmanager.mwsusercontent.ru.` |
| CDN-ресурс | `hosting`, FQDN `top3561259317.mwscdn.ru`, **включён**, статус `OK` |
| CNAME всех сайтов (после сертификата) | `*.host.nestdev.ru` → `top3561259317.mwscdn.ru.` |
| Origin | `https://178.236.27.102` (NLB), Host и SNI — по имени сайта |
| Origin TLS | wildcard `*.host.nestdev.ru` из Certificate Manager на обеих нодах (до 09.02.2027) |

Порядок:

1. ✅ CNAME `_acme-challenge.host.nestdev.ru` добавлен, сертификат стал `valid=true`.
2. ✅ CDN-ресурс `hosting` включён; проверен через `--resolve` на IP edge без изменения DNS:
   `my-furniture` — 200, содержимое совпадает с origin; `my-sayt` — 200; кеш по Host
   раздельный (`my-furniture/styles.css` и `my-sayt/styles.css` не смешиваются); после первого
   промаха CSS отдаётся `HIT`. Несуществующий и неопубликованный сайты дают 502 — это ожидаемо.
3. ✅ В REG.RU удалена A `*.host` → `178.236.27.102` и добавлена CNAME-запись
   `*.host` → `top3561259317.mwscdn.ru.`; авторитетный `ns1.reg.ru` отдаёт CNAME, локальные
   кеши могут держать старый A до истечения TTL (до ~48 мин, без простоя — NLB ещё работает).
4. ✅ Проверены `my-furniture` и `my-sayt` уже через CNAME/CDN: 200, содержимое совпадает с
   origin побайтно, кеш ассетов `HIT`, панель и `api/ready` — 200. Сайт в статусе draft и
   несуществующий slug дают 502 от origin — ожидаемо.
5. ✅ **11.11.2026 — TLS на origin для новых сайтов.** До этого новый slug получал 504: CDN
   ходит на origin по HTTPS, а Caddy пытался выпустить сертификат на каждое имя через ACME,
   который после переключения DNS приходит на CDN. Исправление: забрали уже выпущенный
   managed-сертификат `host-wildcard` через
   `GET /certmanager/v1/projects/project-pimashin2015/certificates/host-wildcard:download`,
   положили `fullchain.pem`/`key.pem` в `certs/host` на **обеих** нодах и переключили
   `host-tls.caddy` с `on_demand` на статический сертификат. Проверка: новый slug через CDN —
   `200` с содержимым, NLB 10/10 — `200`, `my-furniture` — `200`, сертификат `*.host` действует
   до 09.02.2027.

**Важно при обновлении:** поля ответа `certificate`/`chainedCert` приходят без завершающего
перевода строки; склеивать их `cat` подряд нельзя — получится
`-----END CERTIFICATE----------BEGIN CERTIFICATE-----`, и Caddy отвергнет ключ. Между PEM-блоками
нужен `\n`.

**Продление.** Workflow `deploy` перед выкаткой запускает
`deploy/scripts/host-cert.mjs`: он забирает текущий сертификат из Certificate Manager и
`deploy/scripts/install-host-cert.sh` раскладывает его в `certs/host` на node-1 и node-2,
перечитывая Caddy. Шаг выполняется и в ежедневном режиме `cert`, поэтому после продления MWS
копии на origin обновляются без ручных действий; ошибка обновления не блокирует выкатку кода.
Сертификат Let's Encrypt действует 90 дней, MWS продлевает его 09.01.2027.

**Полный тест автоматизации 11.11.2026.** На обе ноды положили заведомо чужой self-signed
сертификат (только файлы, без reload Caddy), затем запустили `host-cert.mjs` и
`install-host-cert.sh` так же, как workflow. Скрипт скачал managed-сертификат, заменил файлы на
обеих нодах и перечитал Caddy: на дисках и в TLS обеих нод снова serial
`0624FC8D1A56A367ACB2FBA401271ABC1B8D`, fingerprint `69:FC:…:B6:5A`, тестовый сайт — `200`.
Само продление MWS (`renewalAt` 09.01.2027) не форсировалось, чтобы не расходовать лимит
Let's Encrypt; проверен полный путь «скачать → установить → reload» после порчи локальной копии.

Purge при публикации автоматизирован (см. ниже); HTML не кешируется (`no-cache`), ассеты
живут до TTL 1 ч. Черновики и удалённые сайты отдают 404/502 по состоянию сайта, а не из-за
отсутствия сертификата.

**Авто-purge (выкачен 11.11.2026, build `2a9a58986ced`):**

- `server/src/hosting/cdn-purge.ts` — best-effort вызов `POST /cdn/v1/projects/{project}/cacheTasks/{name}`
  с `paths: ["/*"]` после успешной публикации; ошибка только логируется и не переводит сайт в failed.
- Включается переменными `HOSTING_CDN_PURGE=1`, `HOSTING_CDN_RESOURCE=hosting`,
  `HOSTING_CDN_PROJECT=project-pimashin2015` (добавлены в `deploy/node{1,2}/docker-compose.override.yml`).
- Workflow `deploy` собрал образ `ghcr.io/misha4323223/webnestdev:sha-2a9a58986ced` и выкатил его
  на обе ноды; `/api/health` на node-1 и node-2 отдаёт `2a9a58986ced1c89deba952ad14f09e58155514c`,
  все три `HOSTING_CDN_*` видны в контейнерах. `my-furniture` через CDN — 200. **End-to-end
  11.11.2026:** CSS v1 после прогрева отдавался с `x-edge-cache-status: HIT`; после публикации v2
  задача `purge-fulltest-172315-mwce9iw6` создалась автоматически и дошла до `OK`; CDN отдал
  `fulltest-css-v2` через ~6 с (`MISS`), HTML v2 — сразу (`no-cache`). Тестовый сайт и аккаунт
  удалены.
- Ресурс общий, поэтому purge чистит кеш **всех** сайтов. Это принятый компромисс: отдельный
  ресурс на сайт не нужен, а лишний промах кеша дешевле залипшего старого ассета.
- Проверено: тест `cdn-purge.test.ts` (7/7), `tsc -p server/tsconfig.json --noEmit`; реальная
  задача `purge-my-furniture-mwbwhmxc` дошла до `OK`.

Все сайты, старые и новые, уже попадают в CDN автоматически за счёт wildcard-CNAME и одного
ресурса `hosting`; отдельный ресурс на сайт не создаётся.

TLS на участке HAProxy ↔ PostgreSQL **включён 21.11.2026, 22:08 UTC** на обеих нодах:
`deploy/ha/pg_tls.sh` создал общий сертификат и CA, `db_proxy.py` ходит в peer напрямую на
`5433` с `ssl verify required` и `alpn postgresql`, `standby.sh` — с `sslmode=verify-full`.
На обеих нодах HBA только `hostssl`, API обеих нод — `200`, репликация — `streaming` по TLS.
Подробности и остаточные риски — в [`HA_TWO_NODE_REMAINING.md`](HA_TWO_NODE_REMAINING.md).

**15.11.2026, 17:15 UTC проверены конкурентный DDL и `restore-s3`:** два процесса одновременно
вызвали `initializeStorage()` на живой primary, один ждал advisory-lock, оба завершились
успешно; `restore-s3` из base backup `20261115T043406Z` на `2026-11-15 12:00:00+00`
поднял drill на `5544`, 18 проектов, последнее обновление `2026-11-15T11:08:55.318Z`.
Перед drill штатно вызван `pg_switch_wal`, чтобы открытый сегмент попал в S3; drill
остановлен и удалён. Осталось включить TLS.

## 17. 12.11.2026: hybrid preview pilot и синхронизация node-2

- `node-2` включена, MWS: `power=ON`, `ready.state=OK`; API на обеих нодах отдаёт
  `cf0a57accbdf…`.
- Выкатка `43264347020` синхронизировала образ, `docker-compose.yml`, Caddy, сертификаты,
  runner и egress-правила на `node-2`; `node2-sync.sh` завершился с `node-2 готова`.
- PostgreSQL до аварийного прогона: `node-1` — primary (`pg_is_in_recovery=f`, read-only off),
  `node-2` — streaming standby (`pg_is_in_recovery=t`, лаг 0); после прогона роли обратные;
  после обратного прогона primary снова `node-1`, см. раздел 19. Gluster: по два brick'а на
  `data`, `sandboxes`, `sites`; storage/ownership timers активны.
- Hybrid-пилот: временный проект на `node-2`, listener в API на `node-1`; статика, `/api`,
  POST с телом, WebSocket и ошибка backend проверены через публичный preview. Подробности и
  замеры — в [`HYBRID_PREVIEW.md`](HYBRID_PREVIEW.md), раздел «Реальный пилот 12.11.2026».
- Временный проект, preview-контейнер, sandbox и тестовый аккаунт удалены; `previews.runtime=0`.
- Реальный failover с остановкой `node-1` **выполнен** 12.11.2026 после hybrid-пилота:
  `node-2` стала primary, `node-1` возвращена standby; затем обратный прогон вернул primary
  на `node-1`; сценарии и ограничения — в разделах 18–19.

## 18. 12.11.2026: аварийный failover node-1 → node-2

Проведён контролируемый отказ primary по runbook [`PRODUCTION_LAUNCH.md`](PRODUCTION_LAUNCH.md),
этапы A–C. Использовался временный аккаунт и три временных проекта; после проверки они,
их файлы, сессии и preview удалены.

### Подготовка

- Прямой SSH на `node-2` через её текущий внешний NAT (`171.22.73.93`) проверен до отказа:
  управление не зависело от `node-1`.
- Backup перед прогоном: `webnestdev/backups/postgres/webnestdev/2026/11/12/webnestdev-20261112T172954Z.dump`,
  4 738 867 байт; `MODE=check` — успешно.
- Preflight: оба контроллера active, `node-1` primary, `node-2` standby, оба API 200,
  `ALLOW_PRIMARY` нет, слот `node2` активен, лаг 0, Gluster — по два brick'а.
- Тестовый маркер `HA-E2E-A 20261112T173053Z` создан до отказа; проект `HA-E2E-A`
  (id `171202ea…`, `node-2`) и его preview были доступны через `node-1` до выключения.

### Отказ и takeover

| Событие | UTC |
| --- | --- |
| MWS power-off `node-1` | 17:31:28 |
| `node-2`: `pg_is_in_recovery()=f` | 17:32:56 |
| `node-2`: `/api/ready` = 200 | 17:33:06 |
| публичный `https://nestdev.ru/api/ready` = 200 | 17:33:27 |

RTO от команды power-off до публичного API — **119 с** (до локального API `node-2` — 98 с,
до PostgreSQL primary — 88 с). Контроллер `webnestdev-failover-node2.service` активен,
Caddy/API/runner/broker на `node-2` поднялись; MWS `node-1 power=OFF`.

RPO: маркер и проект, созданные за 35 с до отказа, сохранились; расхождений нет. NLB после
отказа продолжал отдавать публичный API через `node-2`; прямые target-статусы MWS — оба `OK`.

### Пользовательский путь

- `HA-E2E-A`: файл `.ha-e2e-marker` прочитан после takeover; старый preview был привязан к
  выключенному API `node-1` и завис, после `preview/start` на `node-2` открылся с маркером
  (`page 200`). Это ожидаемое восстановление после смены owner, а не потеря данных.
- `HA-E2E-B` создан уже на `node-2` (id `8088e1c8…`); проект, файл, терминал и preview
  работают; preview стартовал за 63 мс.
- `HA-E2E-C` создан на вернувшейся `node-1` (id `36c27e58…`), пока её локальный PostgreSQL
  был остановлен guard'ом; API `node-1` работал через HAProxy на `node-2`, preview стартовал
  за 43 мс. После рестарта API preview пришлось запустить заново — это штатное следствие
  рестарта процесса API, файлы и данные сохранились.
- Терминал проекта выполнен на обоих узлах: `pwd` = `/workspace`, код 0, файл
  `.ha-e2e-terminal*` записан и прочитан через API.

### Возврат node-1 и rejoin

- `node-1` включена в 17:35:57. Start-guard не пустил старый primary:
  `СТАРТ ЗАПРЕЩЁН: peer уже primary; локальный primary создал бы split-brain`.
- Контроллер `node-1` поднял API через HAProxy на `10.0.0.5:5432`; API `200` с 17:37:34.
- Rejoin выполнен в 17:38:16–17:38:24 (`standby.sh 10.0.0.5 5432 node1`), слот `node1`
  создан; `pg_is_in_recovery()=t`, `pg_stat_wal_receiver.status=streaming`, лаг 0 байт.
- После rejoin `archive_mode` снова оказался `off` (известное следствие `standby.sh`).
  Выполнен `webnestdev-pg-pitr setup` и рестарт PostgreSQL на `node-2`; `archive_mode=on`,
  WAL успешно заархивирован (`archived=1`, `failed=0`, `last=0000000D0000000000000047`).

### NLB и сеть

- MWS NLB `webnestdev-nlb-main`: оба target `OK` для TCP 80 и TCP 443; публичные
  `https://nestdev.ru` и `/api/ready` — 200.
- Прямая проверка Caddy с соседней ВМ (`node-2 → 10.0.0.4:443`) не работает: облачная
  защита разрешает 443 только от NLB, но не peer-to-peer. Это не признак unhealthy target;
  для приёмки использовались статусы target'ов MWS, а не прямой peer-запрос.

### Исправленные дефекты

1. `pg-pitr.sh`: установленная копия `setup` падала на `install` в саму себя; после
   обновления скрипта добавлен fallback на соседний `webnestdev-pg-pitr-s3`, чтобы S3-таймер
   включался и при запуске из `/usr/local/sbin`.
2. `pg-backup.sh`: на `node-2` не было `.env`, поэтому `docker compose` не подставлял
   обязательные переменные и backup/check падали. Добавлены `COMPOSE_ENV_FILES` и
   автоопределение `runtime.env` + `node2.env`; финальный backup и `check` прошли.
3. После rejoin потребовался PITR setup (см. выше); без него primary работал бы без
   WAL-архива.

### Финальное состояние этапов A–C (историческое)

- После прямого отказа `node-2` была primary (`pg_is_in_recovery()=f`, HAProxy →
  `127.0.0.1:5433`), `node-1` — standby (`t`, HAProxy → `10.0.0.5:5432`), оба API 200,
  оба `power=ON`. Это состояние относилось только к этапам A–C.
- Backup после очистки тестовых данных того прогона:
  `webnestdev/backups/postgres/webnestdev/2026/11/12/webnestdev-20261112T174719Z.dump`,
  4 738 836 байт; `MODE=check` — успешно, в том числе с `node-1` (проверка переносимости
  скрипта). Restore drill на `node-2` восстановил **58 таблиц**, после проверки учебная база
  удалена. PITR-таймеры active, `archive_mode=on`.
- Пользовательские данные вне временных проектов не затрагивались; тестовый аккаунт,
  проекты, sandbox-каталоги, сессии и preview удалены.

## 19. 12.11.2026: обратный отказ node-2 → node-1, storage split и выключение node-2

После этапов A–C выполнен полный обратный прогон по этапам D/E и отдельная проверка
storage-quorum. Тестовый аккаунт, проекты `REV-E2E-BASE`, `REV-E2E-D`, `REV-E2E-E`, их
sandbox-каталоги, сессии и preview после фиксации evidence удалены.

### Этап D: отказ node-2 и takeover node-1

| Событие | UTC |
| --- | --- |
| команда MWS power-off `node-2` | 17:58:33 |
| MWS подтвердил `node-2 power=OFF` | 17:59:28 |
| `node-1`: `pg_is_in_recovery()=f` | 17:59:42 |
| `node-1`: локальный API `200` | 17:59:51 |
| публичный `https://nestdev.ru/api/ready` = 200 | 17:59:51 |

RTO от начала команды power-off — **78 с**; от подтверждения `power=OFF` — **23 с**. RPO 0:
маркер `REV-E2E-BASE` и проект, созданные до отказа, сохранились; в `node-1` осталась одна
Gluster-реплика, `quorum-type` автоматически стал `none`, запись в `data`/`sandboxes`
прошла. NLB: `node-2 FAILED`, `node-1 OK`; второй primary не появился.

- `REV-E2E-BASE` (id `04774d11…`) после рестарта API открылся, preview отдал маркер.
- `REV-E2E-D` создан на `node-1`, терминал выполнился, preview открылся; проект привязан
  к `node-1`, а не только публичный health-check.
- `node-1` оставался primary и при одном brick'е; storage-guard выставил `none` без ручного
  вмешательства.

### Этап E: возврат node-2, работа через node-1 и rejoin

- MWS power-on `node-2` — 18:00:42, `power=ON` — 18:01:39. Start-guard не пустил её старый
  primary: PostgreSQL не стартовал как второй primary.
- API `node-2` поднялся через HAProxy на primary `node-1` — 200 в 18:02:22.
- `REV-E2E-E` создан на `node-2`, терминал и preview прошли; публичный трафик в это время
  шёл через NLB.
- Rejoin `node-2` выполнен 18:02:58–18:03:05: `pg_is_in_recovery()=t`,
  `pg_stat_wal_receiver.status=streaming`, лаг 0; NLB снова показывал оба target `OK`.
  После rejoin на `node-1` включён `archive_mode=on` через `webnestdev-pg-pitr setup`
  (известное следствие `standby.sh`).
- Отдельно проверен ingress через единственную `node-2`: Caddy на `node-1` кратковременно
  остановлен, публичный `/api/ready` остался `200`; затем Caddy возвращён. MWS target
  `node-2` в этом коротком окне ещё показывал `OK` из-за задержки health-статуса, поэтому
  вывод об ingress сделан по публичному ответу, а не только по статусу target'а.

### Storage-quorum при сетевом разделении

Проверена изоляция Gluster-портов между нодами (TCP 24007 и 49152–65535) в обе стороны;
SSH и PostgreSQL 5432 не блокировались. Это storage-network split, а не полная изоляция ВМ.

| Момент | Результат |
| --- | --- |
| обе стороны заблокированы, 18:17:51 | Gluster CLI: `Connection failed`; `quorum-type` остался `auto` |
| запись probe на primary | `probe_exit=124` — запись заморожена, split-brain нет |
| PostgreSQL | `node-1` — `f`, `node-2` — `t`; promotion не произошёл |
| публичный API | `200` через `node-1`; API `node-2` во время split был недоступен |
| обе стороны разблокированы, 18:18:44 | запись probe `exit=0`; оба API `200` |
| после восстановления | `quorum-type=auto` на всех трёх томах, данные читаются, split-правил нет |

Это ожидаемое поведение replica 2 без witness: при потере кворума запись блокируется, а не
уходит в split-brain. Полная сетевая изоляция всех портов не имитировалась; ограничение
«нет автоматического promotion без подтверждённого fencing» остаётся в силе.

### Peer-to-peer 443

Прямой `node-1 → 10.0.0.5:443` и `node-2 → 10.0.0.4:443` не проходят; порт 5432 при этом
открыт, а оба NLB target имеют `OK`. Это ограничение облачной защиты/NLB, а не признак
unhealthy target. Для проверки было создано явное private-правило `webnestdev-allow-peer-web`
(TCP 80/443, `10.0.0.0/24` → `10.0.0.0/24`, priority 1000): MWS показал `ready=OK`, но прямой
peer-запрос всё равно не открылся. Правило удалено (`204`), в финале остались только шесть
исходных firewall-правил. Код и NLB из-за этого не менялись.

### Финальное состояние

- `node-1` — primary: `pg_is_in_recovery()=f`, `archive_mode=on`, API `200`.
- `node-2` — перед выключением standby (`t`, `streaming`, лаг 0), затем MWS `power=OFF`;
  сейчас недоступна. NLB: `node-2 FAILED`, `node-1 OK` для TCP 80/443.
- Gluster на `node-1`: `data`/`sandboxes`/`sites` — `quorum-type=none` (единственный brick),
  все три mount'а читаются, probe-запись прошла. Это принятое ограничение режима одной ВМ.
- Публичный `https://nestdev.ru` и `/api/ready` — `200`; split-правил iptables нет.
- Тестовые данные удалены. Финальный backup:
  `webnestdev/backups/postgres/webnestdev/2026/11/12/webnestdev-20261112T182338Z.dump`,
  4 738 838 байт; `MODE=check` — успешно, возраст 0 ч.
- **Не включено в текущий режим:** failover при падении `node-1`, вторая Gluster-реплика,
  второй API-target. Для production-запуска сначала включить `node-2`, проверить standby и
  перевести primary на неё по runbook; только после этого выключать её нельзя.

## 20. 13.11.2026: локальный кэш зависимостей preview на обеих нодах

Состояние на 13.11.2026 после выкатки `c1d2d1a`: `node-1` — primary PostgreSQL, `node-2` —
streaming standby; обе ВМ включены, API/runner/брокер работают на одной сборке.
`node-2` остаётся включённой до отдельной команды пользователя.

### Где лежит кэш

- Путь на каждой ноде: `/var/lib/webnestdev/preview-cache`.
- Каталог локальный, не на Gluster; исходники проекта и `dist` по-прежнему лежат в общем
  storage. `node_modules` монтируется в контейнер как `/workspace/node_modules`.
- Владелец — uid/gid `1000:1000`, права `0775`, чтобы установка внутри контейнера не
  получала `EACCES` и Docker не создавал root-owned источник mount'а.
- Очистка: кэши без обращений дольше `WEBNESTDEV_PREVIEW_CACHE_TTL_DAYS` (по умолчанию 30
  дней) удаляются при старте и каждые 6 часов. Выключатель — `WEBNESTDEV_PREVIEW_CACHE=0`.

### Что должно быть у API, брокера и runner

| Компонент | Переменные | Mount |
| --- | --- | --- |
| API (`src-webnestdev-server-1`) | `WEBNESTDEV_PREVIEW_CACHE_DIR`, `WEBNESTDEV_PREVIEW_CACHE_HOST_DIR`, `WEBNESTDEV_PREVIEW_CACHE_TTL_DAYS` | `/var/lib/webnestdev/preview-cache` → тот же путь |
| Docker-брокер | `BROKER_PREVIEW_CACHE_ROOT` | `/var/lib/webnestdev/preview-cache` → тот же путь, read-only |
| `node1-runner` / `node2-runner` | те же три `WEBNESTDEV_PREVIEW_CACHE_*` | `/var/lib/webnestdev/preview-cache` → тот же путь, read-write |

Runner — контейнер вне compose, поэтому одного обновления образа недостаточно.
`deploy/scripts/update-runner.sh` с 13.11.2026 сам создаёт каталог (при необходимости через
`sudo -n`), добавляет bind-mount и недостающие переменные и пересоздаёт runner, даже если образ
уже совпадает. Это закрывает случай, когда API уже видел кэш, а runner создавал его внутри
своего контейнера.

### Порядок применения

1. Убедиться, что `node-1` жив и является primary PostgreSQL.
2. Включить `node-2`, дождаться SSH, standby и `node2-runner`.
3. Обновить runner сначала на `node-1`, затем на `node-2`:

```bash
# node-1
ssh node1 "IMAGE_REF='ghcr.io/misha4323223/webnestdev:sha-c1d2d1a19ccc' bash -s" \
  < deploy/scripts/update-runner.sh

# node-2 (через ProxyCommand на node-1)
ssh node2 "IMAGE_REF='ghcr.io/misha4323223/webnestdev:sha-c1d2d1a19ccc' bash -s" \
  < deploy/scripts/update-runner.sh
```

4. После runner обновить API и брокер штатным compose (на `node-2` — с её двумя env-файлами):

```bash
# node-1
cd ~/webnestdev/src && docker compose \
  -f docker-compose.yml -f docker-compose.override.yml \
  up -d --no-build --no-deps webnestdev-server docker-broker

# node-2
cd /home/ubuntu/webnestdev/src && docker compose \
  --env-file runtime.env --env-file node2.env \
  -f docker-compose.yml -f docker-compose.override.yml \
  up -d --no-build --no-deps webnestdev-server docker-broker
```

5. Проверить на каждой ноде `/api/ready` и что сборка совпадает с выкаченной.

### Проверка без вывода секретов

```bash
# bind-mount есть и указывает на локальный каталог
docker inspect node1-runner \
  --format '{{range .HostConfig.Binds}}{{println .}}{{end}}' | grep preview-cache

# имена переменных (значения не печатаем)
docker inspect node1-runner \
  --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -o '^[A-Z_]*' | grep PREVIEW_CACHE

# каталог доступен на запись внутри runner
docker exec node1-runner sh -lc 'test -w "$WEBNESTDEV_PREVIEW_CACHE_DIR" && echo cache-writable'
```

Те же команды выполнить с `node2-runner` на `node-2`. Для API и брокера проверяются их
mount'ы `preview-cache` и ключи `WEBNESTDEV_PREVIEW_CACHE_*` / `BROKER_PREVIEW_CACHE_ROOT`.

Фактическая проверка 13.11.2026: на обеих нодах runner пересоздан с bind-mount, все три
переменные присутствуют, `cache-writable` подтверждён; API и брокер имеют mount, `/api/ready`
на обеих нодах — `200`, build `c1d2d1a19cccafac3ed4d6c710a580a75f77fa67`.

## 21. 14.11.2026: DNS target custom domains и включение node-2

Пользователь исправил DNS и попросил обновить документацию, включить вторую ноду и выкатить
обновление через GitHub Actions. Состояние после выкатки `43638367364`:

- `custom.nestdev.ru` → `178.236.27.102` (A, TTL 3600), DNS-only; проверено через reg.ru и
  публичные резолверы. Это target для пользовательских доменов, отдельного сайта на нём нет.
- `node-2` включена через MWS (`power=ON`), SSH и Docker доступны. Start-guard не допустил
  второй primary: `node-1` — primary (`pg_is_in_recovery()=f`), `node-2` — standby (`t`).
- `/api/ready` на обеих нодах — `200`; Gluster `data`, `sandboxes`, `sites` — по два online-brick'а.
- Выкатка `43638367364` — success; обе ноды работают на `1bb7e8b`, `/api/ready` — `200`.
  `node2-sync.sh` доставил актуальные compose/Caddy, пересоздал Caddy и runner, установил
  `webnestdev-caddy-reload.timer` (active); хэши compose/Caddyfile на нодах совпадают.
- `CUSTOM_DOMAINS_ENABLED` включён (`1`) на обеих нодах выкаткой `43637265749`; карточка
  «Свой домен» видна. На момент этой выкатки тестовый домен ещё не был подключён; он добавлен
  позже в тот же день — см. раздел 22.
- HA-переключение (падение `node-1` и возврат её standby) ещё не выполнялось; это следующий
  отдельный шаг после тестового домена.
- 14.11.2026 исправлена ошибка терминала `Некорректное описание монтирования`: runner policy
  теперь разбирает `extraMounts` как пары `-v <mount>`; build `1bb7e8b`, run `43638367364`.

## 22. 14.11.2026: тестовый custom domain `nestdevtest.ru`

- Домен зарегистрирован 14.11.2026 в 21:21 UTC в reg.ru, NS `ns1/ns2.reg.ru`; whois —
  `REGISTERED, DELEGATED, UNVERIFIED`. `UNVERIFIED` — нормальный статус нового домена и
  делегирование не блокирует.
- В панели проекта добавлена пара `nestdevtest.ru` + `www`; в БД две строки `pending_dns`
  с `last_error = TXT-запись не найдена`.
- На NS reg.ru: `A @` → `178.236.27.102`, `CNAME www` → `custom.nestdev.ru`,
  `TXT _nestdev-verify` и `TXT _nestdev-verify.www` с одним токеном.
- Первая попытка настройки: TXT добавлены полным именем, reg.ru дописал зону и получились
  `_nestdev-verify.nestdevtest.ru.nestdevtest.ru` и `...www...nestdevtest.ru.nestdevtest.ru`.
  Записи исправлены на относительные имена. В UI имена теперь тоже показываются без зоны,
  полное имя — в подсказке (коммит `3bb0714`, deploy run `43644567616`, обе ноды на
  `sha-3bb071483fad`).
- Публичные резолверы (`1.1.1.1`, `8.8.8.8`, `dns.google`) и контейнер API на обеих нодах
  получают `NXDOMAIN` на весь домен: зона `.ru` ещё не опубликовала делегирование, serial
  `4071096` не менялся. Проверять TXT до появления NS в публичном DNS бессмысленно.
- Когда зона обновится: «Проверить DNS» в карточке. Если домен уже делегирован, а API всё ещё
  пишет «TXT-запись не найдена», сбросить отрицательный кэш `systemd-resolved`:
  `sudo resolvectl flush-caches` на обеих нодах, затем повторить.
- Дальше: 404/SPA, `caddy-data` на обеих нодах и HA-тест падением `node-1`; HTTPS и 301
  для apex/`www` проверены 15.11.2026 (раздел 23).

## 23. 15.11.2026: холодный старт проекта и HTTPS `nestdevtest.ru`

Разбор утреннего инцидента по логам API/Caddy и БД. Время ниже — UTC; в Москве +3 часа.

### 23.1. Проект из S3: что произошло на самом деле

- В **06:01:06** API начал восстановление проекта `3a6cb9b5-c178-4927-9c72-8d93573aa91f`
  из S3: `2 336 377` байт. Восстановление завершилось за **1 секунду**, задание — `done`
  в `06:01:07.620`. Ошибок restore в логах и в `webnestdev_jobs` нет.
- В очереди была строка `project.restore` с `run_after = 06:16:06` (через 15 минут после
  старта), но она завершилась в **06:01:07.620** — restore не ждал эти 15 минут. Это не
  «отложенный на 15 минут импорт».
- В **06:01:06** параллельный запрос `GET /api/projects/<id>/changes` получил **409**
  `PROJECT_RESTORING`, потому что попал в окно распаковки. Это ожидаемый ответ
  «проект просыпается», а не удаление архива.
- В просмотренных логах нет ни `Архив проекта удалён — восстанавливать нечего`, ни
  `восстановление не удалось`; по проекту есть только «восстановление начато»,
  «восстановлен из архива (2336377 байт, 1 с)», «задание восстановления завершено».
- Панель могла запомнить 409 от `/changes` как ошибку панели, а `useProjectWake` к моменту
  своего первого опроса уже видел проект восстановленным и не показывал карточку
  «Подготовка рабочего пространства». Поэтому до перезагрузки страницы оставался текст
  ошибки, хотя файлы уже были на диске. «15 минут» — это время до следующего открытия/
  перезагрузки, а не время скачивания из S3.

**Вывод:** S3 и распаковка не были медленными и ничего не удаляли. Проблема в гонке
параллельных запросов рабочей области: один запрос запускает restore и получает 409,
другой кэширует 409 как ошибку, а общего retry после готовности архива нет.

### 23.2. HTTPS после проверки DNS

- В **06:29:28** проверка DNS прошла: TXT, трафик и CAA подтверждены, домен перешёл в
  `configuring`. Caddy перезагрузил конфигурацию и выполнял HTTP-01 challenge: apex —
  **06:29:36–06:29:37**, `www` — **06:29:44**.
- Сертификаты при этом уже существовали: оба выпущены в **05:31 UTC** (Let's Encrypt,
  `CN=nestdevtest.ru` и `CN=www.nestdevtest.ru`). Значит, проблема была не в отсутствии
  сертификата, а в окне активации/перезагрузки Caddy после проверки DNS.
- HTTPS-активация — отдельный асинхронный процесс: `activateCustomDomains` раз в 60 секунд
  делает TLS-пробу на NLB с SNI домена. Пока после reload маршрут/сертификат не подхвачен
  на всех нодах, проба может вернуть ошибку (например, несовпадение имени); она
  записывается в `certificate_error`, и панель показывает её как ошибку HTTPS.
- В **06:31:09** обе строки (`nestdevtest.ru` и `www.nestdevtest.ru`) стали `active`,
  `certificate_status = active`, `certificate_error` очищен. Точная строка промежуточной
  ошибки не сохранилась: успешная активация её перезаписывает.
- После перезагрузки страница прочитала уже `active` — поэтому «всё заработало само».

**Вывод:** это не сломанный HTTPS и не ошибка DNS. Панель показывала промежуточный отказ
TLS-пробы как окончательную ошибку, хотя сертификат уже существовал, а Caddy завершал
активацию маршрута после reload. Нужно отделять `issuing_certificate` («активируем, до
2 минут») от реальной ошибки и не сбрасывать этот статус обратно в `configuring` при каждой
8-секундной проверке DNS.

### 23.3. Проверено сейчас

- `https://nestdevtest.ru` — **200**, сертификат Let's Encrypt `CN=nestdevtest.ru`,
  `notBefore=15.11.2026 05:31 UTC`, `notAfter=13.02.2027`.
- `https://www.nestdevtest.ru` — **301** на `https://nestdevtest.ru/`.
- `http://nestdevtest.ru` — **308** на HTTPS.
- DNS: `nestdevtest.ru` и `www.nestdevtest.ru` → `178.236.27.102`.
- `https://nestdevtest.ru/no-such-page` — **200**: это штатный SPA-fallback Caddy для путей
  без расширения. Отсутствующие файлы с расширением дают **404** (`/no-such-page.js`,
  `/assets/missing.js`, `/missing.png`). Для SPA это правильно; для статического сайта с
  отдельными страницами нужен другой режим.

### 23.4. Что исправлено 15.11.2026 (выкачено 43731449753)

1. **Холодный старт:** `apiJson` централизованно ловит `409 PROJECT_RESTORING`, ждёт
   `Retry-After` (или exponential backoff) и повторяет запрос; окно ожидания — 2 минуты.
   Общий ответ вынесен в `sendProjectRestoreError`: сервер отдаёт `Retry-After: 2` и
   `retryAfter` в теле. `WorkspaceShell` по-прежнему не монтирует панели, пока идёт wake.
2. **HTTPS:** `verifyDomainGroup` больше не сбрасывает `issuing_certificate` в `configuring`
   на каждом 8-секундном опросе и очищает старую `certificateError` после успешной DNS-проверки.
   Активация запускается сразу после проверки, а не ждёт минутного тика. Добавлено поле
   `certificate_started_at`: панель показывает промежуточную ошибку не раньше чем через
   120 секунд, до этого — «сертификат выпускается». Ошибка TLS-пробы сохраняется, но не
   переводит домен в окончательный `error` и не ломает `/api/tls-ask`.
3. **Тесты:** добавлены гонка «restore + два параллельных `/changes`» с проверкой `409` и
   `Retry-After`, сохранение `issuing_certificate` при повторной DNS-проверке и переход
   `configuring → issuing_certificate → active`; web-тест проверяет retry API-клиента.
4. **Наблюдаемость:** каждый отказ TLS-пробы пишется в лог с `hostname` и номером попытки;
   после 120 секунд в строке появляется длительность серии.

Проверки рабочего дерева: сервер 1909 тестов (1899 passed, 10 skipped, 0 failed), web 8/8,
broker 30/30, оба `tsc` — 0. Для выкатки нужна миграция
`site_domains.certificate_started_at`; DDL добавляет колонку через
`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`.

### 23.5. Что осталось

- e2e с повторной загрузкой страницы во время restore/выпуска (локально нет Docker/Postgres).
- Проверка custom domains при падении `node-1` и переходе на `node-2` — нужен двухнодовый
  прогон после выкатки.
- SEO-этапы из [`SEO_PLATFORM_PLAN.md`](SEO_PLATFORM_PLAN.md) (этап 5) не начаты.

## 24. 15.11.2026: выкатка AI-стека и UI custom domains

- `d14676f` (run `43704849397`) — AI-стек: карта репозитория, тесты, память, milestone-план
  и reviewer. Deploy успешен на обеих нодах; `[agent] экспериментальные возможности
  выключены (все AGENT_* флаги = 0)`.
- `1886858` (run `43706263691`) — UI/диагностика custom domains и preview: DNS-имена
  относительно зоны, подсказка о задержке DNS, `publicUrl` в ответе `preview/start`,
  `settled` для static, клиентские тексты без имён env-переменных. Deploy успешен на обеих
  нодах; `node-1` и `node-2` отдают `build=18868585d5da...` на `/api/health` и `/api/ready`.
- Публичный `https://nestdev.ru/api/health` и `/api/ready` — `200`; таймеры хранения и
  владельцев песочниц active на обеих нодах; в логах контейнеров нет error/fatal.
- `AGENT_*` флаги после выкатки остаются выключены. Пункты 23.4 (холодный старт, промежуточный
  HTTPS-статус) реализованы в рабочем дереве и входят в раздел 25; на момент run `43706263691`
  они ещё не были выкачены. SEO-этапы из [`SEO_PLATFORM_PLAN.md`](SEO_PLATFORM_PLAN.md) не
  начаты.

## 25. 15.11.2026: HA deploy invariants, owner-aware preview и последние исправления

Эта секция фиксирует изменения, которые были в рабочем дереве до выкатки. Выкатка
[`43731449753`](https://github.com/misha4323223/WebNestdev/actions/runs/43731449753)
завершилась успешно на обеих нодах.

### 25.1. HA: PITR, общий storage и выкатка

- **PITR.** `deploy/ha/pitr.py` перед promotion готовит WAL-архив на standby через уже
  установленный `webnestdev-pg-pitr setup` и при необходимости один раз перезапускает
  `postgresql@17-main` через systemd. На primary архив только проверяется: автоматического
  рестарта работающей primary нет. Если `archive_mode` всё ещё `off`, в журнал пишется явная
  ошибка, а состояние `archive_ready` сохраняется в HA-state.
- **Storage.** `storage_ready()` проверяет все тома `HA_STORAGE_PATHS` — `data`, `sandboxes`,
  `sites`, а не один `/var/lib/webnestdev/sandboxes`. `storage_quorum.ensure()` возвращает
  результат, проверяет `cluster.quorum-type` после `set` и кеширует неудачную попытку;
  promotion повторно проверяет storage уже после fencing peer'а. `standby.sh` запускает
  PostgreSQL через `systemctl`, чтобы сработал start-guard, а не обходил его.
- **Выкатка.** `deploy/ha/runtime-files.txt` — единый список runtime-файлов для
  `install-node1.sh`, `install-node2.sh` и `deploy/scripts/node2-sync.sh`. Синхронизация
  копирует файлы и unit'ы на обе ноды, сверяет SHA-256 и перезапускает контроллер при
  изменении. `SYNC_NODE2` по умолчанию равен `1`; ошибки обновления runner'а и HA-кода теперь
  завершают выкатку ошибкой. В CI добавлены `bash -n` для HA-скриптов и тест манифеста.
- **Фактическое состояние на 15.11.2026, 20:45 UTC после выкатки:** `node-1` — primary, `node-2` —
  streaming standby, обе включены (`node-2 power=ON`), все три Gluster-тома смонтированы на
  обеих нодах, `cluster.quorum-type=auto`. На обеих нодах `archive_mode=on`; на `node-2`
  контроллер сам выполнил `pg-pitr setup` и один перезапуск standby, на `node-1` архив уже
  работал. Таймеры basebackup, WAL-prune и PITR-S3 active на обеих нодах.

### 25.2. Hosting и custom domains

- Холодный старт проекта: `apiJson` повторяет запрос при `409 PROJECT_RESTORING`, учитывает
  `Retry-After`/`retryAfter` и ограничивает ожидание двумя минутами. Серверный ответ вынесен
  в `sendProjectRestoreError`: `Retry-After: 2` и прогресс возвращаются одинаково из общего
  error handler и из тестового приложения.
- HTTPS: `issuing_certificate` больше не сбрасывается в `configuring` при каждой 8-секундной
  DNS-проверке; успешная проверка очищает старую `certificateError` и сразу запускает
  активацию. Добавлено `certificate_started_at`; первые 120 секунд панель показывает
  «сертификат выпускается», а не окончательную ошибку.
- Миграция `site_domains.certificate_started_at` выполняется автоматически через
  `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`; старые JSON-файлы dev-режима получают `null`.

### 25.3. Preview на двух нодах

- `previewAccessFor()` выбирает локальный адрес, если preview принадлежит этой реплике, и
  публичный owner-aware адрес с билетом, если владелец — другая нода. Это убирает ложные
  проверки `127.0.0.1:<port>` на чужой реплике; абсолютные URL в путь проверки не
  пропускаются.
- `previewOwnerReachable()` делает короткую TCP-проверку двери владельца с TTL и объединением
  одновременных запросов. Если владелец недоступен, статус получает `ownerUnavailable`, а
  панель не показывает живой preview и не пытается запускать его на чужой ноде.
- Логи static/hybrid на другой реплике читаются через внутренний маршрут двери
  (`/__internal/preview/logs` → `/api/internal/preview/logs`) с Bearer-токеном двери;
  `touch:false` не продлевает жизнь контейнеру. Для отката остаётся
  `PREVIEW_OWNER_AWARE=0`.
- `browser.*`, `browser.runtime`, `browser.perf`, screenshot и verification используют тот же
  owner-aware доступ и ставят билет до первой навигации; проверка через прокси панели больше
  не превращает успешный owner-aware результат в ложный провал.

### 25.4. Инструменты агента

- `npm.install` выбирает `npm`/`pnpm`/`yarn`/`bun` по `packageManager` и lock-файлу;
  для npm с lock используется `npm ci`, для остальных — frozen-режим. В ответ добавлены
  `packageManager` и `installCommand`.
- `project.test` в режиме `sandbox:true` берёт изменённые файлы из `git status`, запускает
  только affected-тесты с `--maxWorkers=1`/`--test-concurrency=1` и честно возвращает
  `not_run`, если безопасно сузить запуск нельзя. Полный suite вслепую не запускается.
- `terminal.exec` при таймауте возвращает готовый `terminal.start` с тем же command/cwd, а не
  голую ошибку; команда не повторяется автоматически, потому что могла уже изменить проект.
  С 05.12.2026 на «Старте»/«Плюсе» (где `terminal.start` недоступен) вместо этого приходит совет
  поднять `timeoutMs` до 30 минут или раздробить работу на короткие шаги.

### 25.5. Проверки

- server: **1939** тестов, 1929 passed, 10 skipped, 0 failed;
- web: 8/8; broker: 30/30; HA: 58/58;
- `tsc -b --noEmit` и `tsc -p server/tsconfig.json --noEmit` — 0 ошибок;
- `bash -n` для HA-скриптов, dry-run `node2-sync` и `git diff --check` — успешно.

**Выкатка 43731449753:** обе ноды отдают `build=faf5e2b40f5de58a9d431da77a68facce9babc45`
на `/api/ready`; HA-код установлен на обе ноды с подтверждённым SHA; `node-2` переведена на
тот же образ; egress-проверки прошли; публичный `https://nestdev.ru/api/ready` — 200.

Остаётся проверить реальный failover и owner-aware preview с другой реплики; Caddy/egress-политика
в этот этап не входила.

## 26. 17.11.2026: локальный кэш релизов и выкатка

Проверено **17.11.2026, 16:52 UTC** после первой выкатки `6e3cffc` (workflow
`44128872359`), затем после docs-выкатки `5caacee` (workflow `44130766967`):

- `node-1` и `node-2` отдают `build=5caacee1e00b769a2e5edb9652efce246f4009d1`;
- на обеих нодах `HOSTING_LOCAL_RELEASES=1`, `HOSTING_KEEP_RELEASES=3`,
  `HOSTING_S3_ENABLED=auto`, `HOSTING_SHARED_STORAGE=1`;
- локальных каталогов релизов на общем `sites` — **4** (по одному активному на сайт),
  `du` — **17 МиБ**, свободно **7,0 ГиБ**;
- `reconcile` на обеих нодах: `sites=3`, `orphans=4/5`, `errors=0`; старые версии остаются
  в бакете, с диска вытеснены;
- публичный API `https://nestdev.ru/api/ready` — 200, `my-furniture.host.nestdev.ru` — 200.

Ограничение: `HOSTING_MIN_FREE_BYTES=5G` пока не менялся. При активном кэше 50 сайтов
займут ~3,5 ГиБ raw, после чего свободного места останется меньше резерва. Для 50 активных
сайтов нужно отдельное решение: добавить диск или снизить резерв; история сайтов теперь
диск не занимает.

Профильные тесты хостинга — 80/80, `cache.test.ts` — 3/3, сборка сервера и оба typecheck —
0 ошибок. Полный серверный suite в этой сессии не завершился из-за 180-секундного лимита
терминала (более 2000 тестов без падений до остановки).

## 27. 18.11.2026: API-хост `api.nestdev.ru` выкачен и проверен

Проверено **18.11.2026, 07:20–07:25 UTC** после того, как reg.ru опубликовал относительную
запись `A api -> 178.236.27.102` (SOA сменился на `1794957778`).

- DNS: публичный резолвер отдаёт `api.nestdev.ru -> 178.236.27.102`; TLS — Let's Encrypt,
  `subject=CN api.nestdev.ru`, срок до 16.02.2027, `ssl_verify_result=0`.
- Внешний `GET https://api.nestdev.ru/bmg/api/products?limit=1` — 200, JSON каталога.
- Внешний preflight `OPTIONS /bmg/api/orders` — 204, `access-control-allow-origin: *`,
  разрешены `POST` и `content-type`.
- Внешний `POST /bmg/api/orders` — 201. Присланная цена `1` проигнорирована: сервер
  пересчитал `8900 + 390 = 9290`, создан тестовый заказ `BM-1811-4606`.
- `bmg` перепубликован на `node-2` (release `670169f8-942e-4c76-9337-8ba31e7a5414`,
  `static-functions`, 4 функции, 4333044 байта архива). Сайт `live`, active release
  переключён; HTML через CDN — 200 и содержит `/_webnestdev/api-bridge.js`; мост ведёт на
  `https://api.nestdev.ru/bmg`; CSS через CDN — 200.
- Обе ноды на `775d2979d656`; локальный `/api/ready` на `node-1` и `node-2` и публичный
  `https://nestdev.ru/api/ready` — 200.

Тестовые заказы, созданные при проверке: `BM-1711-9017` (внутренняя проверка 17.11.2026),
`BM-1811-4606` (внешняя проверка 18.11.2026) и `BM-1811-3215` (проверка после включения
лимита). Их нужно удалить или оставить осознанно; автоматической очистки нет.

## 28. 18.11.2026: per-IP лимит на API-двери функций

Причина: `api.nestdev.ru` идёт напрямую в NLB, мимо CDN, поэтому WAF, bot protection и edge
rate limit на POST не действуют. Конкурентный `functionLimiter` ограничивал только
одновременные контейнеры, но не частоту запросов с одного источника.

Что сделано:

- `server/src/functions/api-rate-limit.ts` — отдельный модуль; ключ
  `functions:api:<siteId>:<ip>`, окно 60 секунд, по умолчанию 120 запросов;
- счётчик использует существующий `storage/rate-limit-store.ts` (PostgreSQL в production,
  файл локально), поэтому окно общее для обеих нод и не обнуляется рестартом;
- лимит применяется только к API-хосту, после проверки сайта и до чтения манифеста/запуска
  контейнера; `OPTIONS` обслуживается раньше и окно не расходует;
- при превышении — `429`, `Retry-After` и JSON `{code:"RATE_LIMITED"}`; CORS-заголовки
  остаются, чтобы браузер мог прочитать ошибку;
- префикс доверенного прокси уже настроен (`WEBNESTDEV_TRUSTED_PROXIES`), в двери функций
  включён `trustProxy`, поэтому считается реальный IP, а не адрес Caddy;
- настройка `FUNCTIONS_API_RATE_LIMIT_PER_MINUTE` (по умолчанию 120) добавлена в
  `docker-compose.yml`;
- ошибка хранилища трактуется как fail-open: недоступная база не блокирует заказы, причина
  пишется в лог.

Проверки:

- профильные тесты — 18/18, `tsc -p server/tsconfig.json --noEmit` — 0 ошибок;
- выкатка `db534474f381` (run `44259985492`) на обе ноды, обе отдают этот build;
- `GET https://api.nestdev.ru/bmg/api/products?limit=1` — 200;
- `OPTIONS /bmg/api/orders` — 204, CORS `*`, `content-type` разрешён;
- `POST /bmg/api/orders` — 201, цена `1` пересчитана в 8900, доставка 390, итого 9290,
  заказ `BM-1811-3215`;
- серия 125 быстрых запросов на несуществующий путь того же сайта: 120 ответов 404,
  затем 5 ответов 429; первый `429` — на 121-м запросе, `Retry-After: 38`;
- у `429` есть `access-control-allow-origin: *` и `retry-after`;
- после окна `GET` снова 200.

Ограничение: лимит считается по IP, поэтому распределённый поток с многих адресов он не
остановит; для этого нужен WAF/anti-DDoS на NLB или включение POST в CDN. Лимит также не
заменяет антиспам на форме заказа.

## 29. 18.11.2026, 15:25 UTC: клиентская база платформы на двух нодах

Отдельный кластер для баз клиентов поднят на обеих нодах и проверен живым failover.
Платформенный `17/main` на `:5433` не тронут.

- `17/client` на порту **5434**, данные на локальном диске ноды (не Gluster),
  `/var/lib/postgresql/17/client`; потоковая репликация, слот `client_standby`.
- `node-1` — **primary**, `node-2` — **standby**, `streaming`, лаг в норме. Обе машины
  включены.
- PgBouncer 1.26.1 на приватных адресах: `10.0.0.4:6432` и `10.0.0.5:6432`,
  transaction pooling, `auth_query` + `auth_file=/etc/pgbouncer/userlist.txt`.
- Пароли (репликация и `pgbouncer_auth`) — только в `/etc/webnestdev/client-db.env`
  (root:root, 600) на каждой ноде; в репозитории и документации их нет.
- Юниты: `webnestdev-client-db.service`, `webnestdev-client-db-failover.timer` (каждые 20 с,
  promote после 2 подтверждений), `...-quota.timer` (03:15 UTC), `...-backup.timer`
  (02:30 UTC). Скрипты: `/usr/local/sbin/webnestdev-client-db-{failover,backup}`,
  установка — `deploy/ha/client-db/install.sh primary|standby|pgbouncer`.
- Учения 18.11.2026: остановка кластера `node-1` → `node-2` стала primary за ~30 с,
  запись через её PgBouncer прошла; rejoin `node-1` — standby, данные на месте (2 строки).
  Обратно: остановка `node-2` → `node-1` primary за ~50 с; rejoin `node-2` — standby.
  Итог — исходная топология, `node-1` primary / `node-2` standby.
- Бэкап проверен: дамп схемы `pg_dump -Fc` создаётся, `backup.sh list` его видит.
  Тестовая схема, роль и дамп после проверки удалены.
- Найдено и исправлено по ходу: `pg_hba` без адреса соседа; PgBouncer без `auth_file`;
  отсутствие слота на новом primary после promotion; ошибка кавычек в `ALTER ROLE`.
  Главное: старая логика считала ошибку авторизации за «соседа нет» и поднимала второй
  primary — теперь `unknown` не даёт promotion, только сетевая недоступность.
- 18.11.2026, 18:00–18:08 UTC: создана отдельная административная роль
  `nestdev_client_admin`; новый SQL проверен на временной роли с теми же правами — схема,
  tenant-вход через PgBouncer, запись и уборка прошли. Роль-суперпользователь `postgres` в
  клиентской строке больше не нужна, но код с новой ролью ещё не выкачен.

Ограничения на эту дату: серверный код с `database.client` и `CLIENT_DB_*` **не выкачен**
(на работающих контейнерах старый SQL и старый `postgres`-URL); таймер квот
`webnestdev-client-db-quota.timer` **выключен** на обеих нодах до выкатки (в текущем образе
нет `dist/scripts/client-db-quota.js` и `CLIENT_DB_ADMIN_URL`), включать вместе с выкаткой;
TLS PgBouncer включён 03.12.2026, 06:06 UTC (`allow`, `CLIENT_DB_SSL=1`); `CREATEROLE` у
`nestdev_client_admin` всё ещё позволяет менять пароли tenant-ролей — абсолютный least
privilege потребует `SECURITY DEFINER`; PITR для клиентских схем не включён;
автоматического rejoin нет — вернувшуюся ноду готовят `install.sh standby`; загрузка дампов
в S3 — только через хук `CLIENT_DB_BACKUP_UPLOAD`. Диск `node-2` — 19 ГБ (свободно ~6,3 ГБ),
под реальных клиентов его нужно увеличивать по плану.

Связанные документы:

- [`CLIENT_DATABASE_PLAN.md`](CLIENT_DATABASE_PLAN.md) — план и реализация клиентской базы;
- [`HOSTING_CACHE_PLAN.md`](HOSTING_CACHE_PLAN.md) — план разделения S3-истории и локального кэша;
- [`HA_TWO_NODE_REMAINING.md`](HA_TWO_NODE_REMAINING.md) — незакрытые шаги двухнодового HA;
- [`PRODUCTION_LAUNCH.md`](PRODUCTION_LAUNCH.md) — порядок production-запуска и проверки;
- [`CLUSTER_HA_PLAN.md`](CLUSTER_HA_PLAN.md) — целевая HA-схема;
- [`HA_BIDIRECTIONAL_PLAN.md`](HA_BIDIRECTIONAL_PLAN.md) — результаты failover;
- [`PRODUCTION_DEPLOYMENT.md`](PRODUCTION_DEPLOYMENT.md) — выкатка и Docker.

**29.11.2026, 10:31 UTC — карта репозитория включена в production (`AGENT_REPO_MAP=1`).**
`docker-compose.yml` пробрасывает переменную в контейнер API (`AGENT_REPO_MAP: ${AGENT_REPO_MAP:-}`),
значение `1` задано в `.env` на `node-1`. У `node-2` своего `.env` нет: compose читает
`runtime.env` и `node2.env`, поэтому флаг нужно задать в них отдельно при включении ноды — сам он
туда не приезжает. Проверка после выкатки:
`docker compose exec webnestdev-server printenv AGENT_REPO_MAP` = `1` и строка
`[agent] экспериментальные возможности включены: AGENT_REPO_MAP` в логе старта.
Откат — `AGENT_REPO_MAP=0` и пересоздание контейнера (`docs/AI_REPO_MAP.md`, §8).
Цена включения измерена локально на этом репозитории (1 409 файлов): скан 110 мс, холодный
разбор ~0,9 с, индекс ~730 КБ, карта в промте ~1,3 КБ.

**29.11.2026, 10:45 UTC — выкатка `da73587` и живые проверки.** CI и production-ci прошли,
`node-1` пересоздан на образе `sha-da73587972d3`, `/api/ready` отдаёт `build=da73587…`,
`docker exec … printenv AGENT_REPO_MAP` = `1`, в логе старта
`[agent] экспериментальные возможности включены: AGENT_REPO_MAP`, каталог запуска содержит
`repo.map` и `repo.find`. Шаг «Deploy to node-2 over SSH» падает, потому что нода выключена —
как и на выкатках `b1e7942`, `3373dd0` и `4eed177`. Живые маршруты админки: `GET /api/admin/ai/chain`
— 200 с `no-store`, `POST` с пустым массивом пишет `[]`, неизвестная модель — 400 с причиной;
каталог Polza отдаёт 283 модели с `currency: RUB`; без входа — 401, несуществующий путь — 404.
Реальный проект на 1 425 файлов: холодный старт контекста 3,4 с, тёплый 1,4–1,5 с, подбор
файлов 0,17 с, кэш `.webnestdev/repo-index.json` 783 КБ, сообщений о фолбэке в логе нет.
Проект лежит в `/var/lib/webnestdev/workspaces`, то есть скан идёт по Gluster — это и объясняет
разницу с локальными 0,9 с.

**29.11.2026, 11:24 UTC — выкатка `ac5444b`: запуск завершается при отказе тарифа в проверке.**
CI и production-ci прошли, `node-1` пересоздан на образе `ac5444b5f54a`, `/api/ready` отдаёт
`build=ac5444b5f54a439c15c6166a84fbf6512aec25b2`, `AGENT_REPO_MAP` = `1`. Шаг «Deploy to node-2
over SSH» снова упал: нода выключена.
Причина правки — реальный прогон 29.11.2026 10:56–10:58 UTC (разговор
`f208b13a-e40c-4dcb-8d12-2d97cb2269c8`): проверка вызывала сборку серверного проекта, тариф
«Плюс» её запрещает, и этот отказ считался обычной неудачной проверкой. Модель дала финальный
ответ в 10:58:05, после чего получила ещё один шаг («финальный ответ уже дан»), вызвала
`expo.build_status` и запуск закончился только отменой пользователя.
Теперь отказ тарифа имеет код `PLAN_FEATURE_REQUIRED`, проверка помечается «недоступна», а работа
завершается первым же финальным ответом с названной причиной. Проверено в контейнере на образе
`ac5444b`: `checkPlanCanBuildProject` для серверного проекта отдаёт `allowed=false` и
`code=PLAN_FEATURE_REQUIRED`, оба пути распознавания дают тот же код, пометка добавляется,
`npm test` по-прежнему разрешён.
**Карта репозитория моделью не вызывалась.** В истории сообщений за 10:30–10:58 UTC: 251
сообщение, `fs.read` упоминается в 19, `repo.map`/`repo.find` — ни в одном. Инструменты в
каталоге были, но модель их не выбрала; с `ac5444b` каждый вызов пишется в лог строкой
`[repo] repo.map …`. Это открытый вопрос качества, а не выключенный флаг.
Baseline/canary выбора файлов снят (1 412 файлов, top-8): лексика recall 1.00 / MRR 0.50, карта
recall 1.00 / MRR 0.95 (`docs/AI_REPO_MAP.md`, §10). Описательный русский запрос без
идентификатора не находит английский путь ни там, ни там — ограничение записано в §9.

**29.11.2026, 11:47 UTC — `node-2` включена и получила `AGENT_REPO_MAP=1`.**
Пользователь включил вторую ноду 29.11.2026 около 11:45 UTC: контейнеры `node2-runner`,
`src-webnestdev-server-1`, `src-docker-broker-1` и `src-caddy-1` поднялись, `/api/ready` отвечал
`build=5fa6e97d8fbe…` (старый образ), Gluster смонтирован, таймеры `webnestdev-storage.timer` и
`webnestdev-sandbox-ownership.timer` — active. Роли PostgreSQL прежние: `node-1` — primary
(`pg_is_in_recovery()=f`), `node-2` — streaming standby (`async`), поэтому включение безопасно.
У `node-2` нет `.env`, поэтому флаг добавлен в `/home/ubuntu/webnestdev/src/runtime.env`
(резервная копия `runtime.env.bak-20261129-1147`): `deploy/scripts/node2-sync.sh` env-файлы не
перезаписывает, он закрепляет только `WEBNESTDEV_IMAGE` и `CUSTOM_DOMAINS_ENABLED`.
Выкатка на обе ноды запущена пушем этого коммита; результат проверки — в следующей записи.

**29.11.2026, 12:00 UTC — выкатка `e3e93d7` на обе ноды: `AGENT_REPO_MAP=1` на `node-2` подтверждён.**
CI (`46259055918`) и production-ci (`46259055903`) — success, workflow `deploy` (`46259056012`) —
success. Впервые прошёл и шаг «Deploy to node-2 over SSH»: нода включена, ssh через `node-1` работает.
`node-1` пересоздан в 11:56:17 UTC, `node-2` — около 11:59 UTC; обе на образе
`ghcr.io/misha4323223/webnestdev:sha-e3e93d7c89ae`, `/api/ready` на обеих отдаёт
`build=e3e93d7c89ae0db3bbe1b663735657a542ab4729`. На `node-2` в контейнере
`AGENT_REPO_MAP=1` и в логе старта строка
`[agent] экспериментальные возможности включены: AGENT_REPO_MAP`; `WEBNESTDEV_IMAGE` закреплён в
`runtime.env` и `node2.env`, Gluster — 3 монтирования, репликация `10.0.0.5|streaming|async`.
Флаг переживает выкатки: `node2-sync.sh` env-файлы не перезаписывает.

**29.11.2026, 12:05 UTC — отказ тарифа в ручной `project.verify` больше не держит запуск.**
Продолжение того же класса ошибки, что и `ac5444b`: отказ по тарифу, пришедший **результатом**
`project.verify`/`browser.runtime`, а не исключением из авто-проверки, ставил
`verificationPending=true`. После финального ответа модель снова получала «проверка не пройдена» и
могла дойти до «предела попыток проверки». Теперь такой результат распознаётся
`verificationBlockerFromOutput`: проверка помечается «недоступна», `verificationPending` сбрасывается,
модели уходит `blockedVerificationNotice`, к финальному ответу добавляется причина. Успешная ручная
проверка, наоборот, снимает пометку (`verificationBlocked=null`).
Проверки: 23 точечных теста (`verification-blocker`, `plan-work-guard`, `tool-catalog`, `repo-tools`) —
pass, `tsc -p server/tsconfig.json --noEmit` — exit 0. Выкатка на обе ноды — этим коммитом.

**29.11.2026, 12:15 UTC — `42f6a87` выкачен на обе ноды.**
`deploy` (`46260375897`), CI (`46260376061`) и production-ci (`46260375919`) — success. `node-1`
в 12:11 UTC и `node-2` в 12:14 UTC пересозданы на образе `sha-42f6a87bb99a`, `/api/ready` на обеих
отдаёт `build=42f6a87bb99a2a4eee56ba4d6eadc5016f5e96d9`. На обеих нодах `AGENT_REPO_MAP=1` и строка
`[agent] экспериментальные возможности включены: AGENT_REPO_MAP`; на `node-2` `WEBNESTDEV_IMAGE`
закреплён на новом образе, то есть флаг и версия переживают пересоздание контейнера.

**02.12.2026, 11:05–11:45 UTC — уборка по read-only аудиту: logrotate, старые каталоги PostgreSQL, retention бакета.**
Аудит 08:54–09:10 UTC не менял ничего; по его итогам убрано только то, что не является данными.

*logrotate.* Причина падения `logrotate.service` с 01.12 — не пакет, а наш собственный файл:
`housekeeping()` в `vm-deploy.sh` писал `/etc/logrotate.d/glusterfs` на тот же glob
`/var/log/glusterfs/*.log`, что и пакетный `glusterfs-common`, и logrotate отказывался целиком
(«duplicate log entry for /var/log/glusterfs/cli.log»). Файл ставился и на `node-2` — `node2-sync.sh`
запускает тот же `housekeeping` в `MODE=housekeeping`. Логи gluster на обеих нодах — 9.6 и 1.6 МБ,
пакетной ротации (daily, rotate 7, copytruncate + HUP) хватает, поэтому свой файл убран из скрипта, а
на нодах удалён; `logrotate -f /etc/logrotate.conf` — exit 0 на обеих, служба больше не в failed.
`/var/log`: `node-1` 574 → 402 МБ, `node-2` 312 → 252 МБ. `auth.log` (62 МБ) ротирован штатно.

*Каталоги `pre-*` после миграций HA.* Оставлено по одной копии на ноду — самая свежая `main` и самая
свежая `client`: `node-1` — `main.pre-ha-20261117T213827Z` и `client.pre-client-db-20261118T152243Z`;
`node-2` — `main.pre-ha-20261117T213944Z` и `client.pre-client-db-20261118T152424Z`. Остальные десять
на каждой ноде удалены. `/var/lib/postgresql`: `node-1` 2.3 → 1.5 ГБ, `node-2` 1.9 → 0.89 ГБ.
Кластеры не перезапускались: `pg_lsclusters` — `main`/`client` online на `node-1` и `online,recovery`
на `node-2`, репликация не прерывалась.

*Прочее.* `docker image prune -f` — 0 Б: два тега `sha-` на каждой ноде это осознанное «текущая +
предыдущая» версия, а `<none>` на `node-2` держится контейнером. База `webnestdev_legacy_staging`
(24 МБ) удалена: подключений не было, таблицы `webnestdev_*` с нулевыми счётчиками активности.

*Retention бакета — единственный неограниченный рост (1008 МБ `pitr/wal` за 10 дней при базе 40 МБ,
~100 МБ/день).* S3-клиент умел только `put/get/head`, поэтому добавлены `list-objects` (ключ, размер,
дата хранилища) и `delete-object` (корни `<prefix>/pitr/` и `<prefix>/backups/`), а в `pg-pitr-s3.sh` —
`MODE=prune`: `PITR_WAL_DAYS=8`, `PITR_BASEBACKUP_DAYS=7`, по умолчанию `PRUNE_APPLY=0` (только
показать). Объект, на который смотрит `latest.txt` или `stable.txt`, не удаляется никогда; окно WAL
обязано быть длиннее окна копий, иначе у самой старой оставленной копии обрежется цепочка; после
удаления переписывается `index.txt` (восстановление ходит по нему); объект без даты в листинге
остаётся. Проверки: `bash -n`, `tsc -p server/tsconfig.json --noEmit` — 0, 9 точечных тестов
(`object-store`, `postgres-backup`) — pass. Выкатка на обе ноды запущена пушем этого коммита;
результат и первая уборка — в следующей записи.

**02.12.2026, 11:20–11:40 UTC — retention проверен на реальном бакете, уборка выполнена.**
`node-1` на `sha-2729b8e8bad9` в 11:25:40, `node-2` на той же сборке в 11:29:10; `/api/ready` на обеих
отдаёт `build=2729b8e8bad915d3df14984c1582a9c421d669c1`. CLI в контейнере знает `list-objects` и
`delete-object`, установленная копия `/usr/local/sbin/webnestdev-pg-pitr-s3` обновлена (ставится разово
через `pg-pitr.sh setup`, выкатка её не перезаписывает).

*Первое удаление.* Dry-run показал 60 объектов/821 МБ, но при проверке выяснилось, что `stable.txt`
смотрит на копию `20261117T213209Z` (15 дней), и окно WAL 8 дней обрезало бы её цепочку — restore из
stable стал бы невозможен. Добавлено правило: окно WAL не может быть короче самой старой оставленной
копии (минус сутки запаса на время бэкапа), в лог выводится, какая копия его держит. После правила:
WAL 1008 → 528 МБ (74 → 39 объектов), base backup 110 → 40 МБ (остались `20261117T213209Z` = stable,
`20261129T043903Z` = latest, оба `exists:true`), `index.txt` сокращён на 35 сегментов и теперь содержит
38 строк = числу оставленных сегментов, повторный проход находит 0.

*Дампы.* Добавлен `MODE=prune-dumps` (`DUMP_KEEP_DAYS=14`, удаляются только `*.dump`, `latest.json` не
трогается): 33 → 12 объектов, 155 → 68 МБ. Проверка `postgres-backup check --max-age-hours 36` —
`ok:true`, `ageHours:15.9`, ключ `…/2026/12/01/webnestdev-20261201T194053Z.dump` существует.

*Регулярность.* Ручная уборка не останавливает рост, поэтому добавлен таймер
`webnestdev-pg-pitr-s3-prune.timer` (вс 06:00, после воскресного base backup, `PRUNE_APPLY=1`,
`PITR_WAL_DAYS=8`, `PITR_BASEBACKUP_DAYS=7`, `DUMP_KEEP_DAYS=14`) — объявлен в `pg-pitr.sh setup` и
включён на `node-1` (следующий запуск 06.12.2026 06:07 UTC). Итог по бакету: ~1656 → ~1021 МБ
(арифметика по трём префиксам), рост WAL теперь ограничен окном, а не календарём.

*Что осталось человеку.* `stable` не продвигали с 17.11 — пока он там, окно WAL фактически 15 дней и
retention режет меньше, чем мог бы. По `POSTGRES_BACKUP.md` порядок такой: учебный `restore-s3` на
копии `20261129T043903Z`, затем `webnestdev-pg-pitr-s3 promote PROMOTE_TS=20261129T043903Z` (копии
больше 7 дней, карантин выдержан; `FORCE` не нужен). Пока promote не сделан, `20261122T071235Z`
удалена как вышедшая из окна — восстановление по умолчанию идёт с `stable` 17.11.

**03.12.2026, 04:52 UTC — клиентский TLS PgBouncer: код готов (включено позже, 06:06 UTC).**
`deploy/ha/client-db/install.sh` настраивает `client_tls_sslmode` (`allow` по умолчанию,
`require` после перевода проектов) листом ноды из `17/main/tls`: проверяются SAN `PRIVATE_IP`,
цепочка по `/etc/haproxy/pg-ca.crt` и соответствие ключа, после рестарта TLS проверяется
`openssl s_client -starttls postgres`, при ошибке возвращается прежний `pgbouncer.ini`. Копия CA
кладётся в `/var/lib/webnestdev/secrets/pg-ca.crt`; API (`CLIENT_DB_CA_FILE`) монтирует её в
контейнеры проектов как `/workspace/.webnestdev-db-ca.crt`, а строка получает
`sslmode=verify-full&sslrootcert=…`. `CLIENT_DB_SSL` включается только значением `1` и по
умолчанию выключен. Проверено в рабочем дереве: точечные тесты 23/23, `tsc` сервера и фронта —
0 ошибок. Порядок включения — [`deploy/ha/client-db/README.md`](../deploy/ha/client-db/README.md),
раздел «Клиентский TLS»; подробности — [`WORKLOG_2026-12-03.md`](WORKLOG_2026-12-03.md).

**03.12.2026, 06:14 UTC — клиентский TLS включён на обеих нодах и проверен вживую.**
Выкатка `d7c40e9` (сборка `d7c40e9825b5`) на `node-1` и `node-2`; `install.sh pgbouncer` в
06:06:57/06:07:12 UTC поставил `client_tls_sslmode = allow` и скопировал CA в
`/var/lib/webnestdev/secrets/pg-ca.crt`; `openssl s_client -starttls postgres` на
`10.0.0.4:6432` и `10.0.0.5:6432` — `Verify return code: 0 (ok)`. `CLIENT_DB_SSL=1` у API на
обеих нодах (на `node-2` — в `runtime.env`: у неё нет `.env`), контейнеры пересозданы,
`/api/ready` — 200. Проверка из контейнера `pg` 8.23.1 с CA по
`/workspace/.webnestdev-db-ca.crt`: временная tenant-роль и схема, строка
`?sslmode=verify-full&sslrootcert=…` → `tls=true` через PgBouncer `node-1` и `node-2`; строка
без параметров тоже подключилась. Временные роль и схема удалены (`left_roles=0`,
`left_schemas=0`). Состояние пережило повторную выкатку `3a96aa922de7` (06:28 UTC):
`CLIENT_DB_SSL=1`, PgBouncer `active`, TLS `Verify return code: 0` на обеих нодах,
`/api/ready` 200, tenant-строка с `verify-full` — `tls=true`. **06:44 UTC — включён
`CLIENT_DB_TLS_MODE=require`** на обеих нодах: строка без TLS отвергается (`ERROR SSL
required`), `verify-full` проходит через `10.0.0.4:6432` и `10.0.0.5:6432`. Выданная строка
одного проекта (`c55be25b-…`, 25 проектов, строка одна) переведена без смены пароля — к ней
дописаны `sslmode=verify-full&sslrootcert=…`; у второго tenant сохранённой строки нет. Копия
старой строки вне платформы (ноутбук, чужой сервис) без `sslmode` теперь не подключится.
`psql`/`pg_dump` с ноутбука — свой `sslrootcert` и скачанный `pg-ca.crt`.

**04.12.2026, 08:57 UTC — этап 4: canary прошёл, router/multi-writer включены на `node-1`.**
`AGENT_MODEL_ROUTER=1`, `AGENT_MULTI_WRITER=1` в `/home/Misha/webnestdev/src/.env`;
`src-webnestdev-server-1` пересоздан, `/api/ready` 200, build `044a2ff`. Live-eval: mechanical →
mini, architecture → max-fallback; `agent.delegate` с двумя исполнителями записал
`index.html`/`styles.css`, сборка прошла. `AGENT_RUN_TOKEN_BUDGET` пуст. У `node-2` нет `.env`:
при включении добавить те же строки в `runtime.env`/`node2.env`. Подробности —
[`WORKLOG_2026-12-04.md`](WORKLOG_2026-12-04.md).

**04.12.2026, 11:40 UTC — canary COW/merge на `node-1`, замеры и free-модель.** Выкатка
`e615456` обновила `node-1` до `sha-e6154564cccd` (`/api/ready` →
`build=e6154564cccd…`, контейнер up, флаги `AGENT_MODEL_ROUTER=1`, `AGENT_MULTI_WRITER=1`);
`deploy` снова failure только на `node-2 over SSH`. Детерминированный canary
`landing-two-pages-delegate` на основной модели прошёл: лог
`about.html:ok/cow/1f/7s, contact.html:ok/cow/1f/7s merged=2 conflicts=0 failed=0`, `mustCall`
выполнен, скрытая проверка пройдена. Замеры того же задания: с делегированием 123 833 мс /
373 427 токенов, без (`-e AGENT_MULTI_WRITER=0`) 48 715 мс / 297 182 токена — на двух
маленьких страницах координация дороже, throughput ≥2× и −20% стоимости не подтверждены.
Free-модель (`--plan free`) вызвала `agent.delegate`, получила `ok/cow/merged=2`, но первый
прогон упал: чекер отвергал корректный `href="/"`. Чекер исправлен (`index.html`, `/`, `./`,
`../`), проверен на 5 синтетических вариантах. Выкатка `753207f` обновила `node-1`
(`build=753207fb82bd…`); повторный free-прогон прошёл: `[ok]`, 75 211 мс, 11 шагов, 460 617
токенов, `merged=2 conflicts=0`. Подробности — [`WORKLOG_2026-12-04.md`](WORKLOG_2026-12-04.md).

**04.12.2026, 16:45 UTC — админский TLS клиентской базы и пиннинг флагов этапа 4.** На обеих
нодах `webnestdev-client-db-quota.service` падал с `[client-db-quota] ошибка: SSL required`
(таймер при этом `active`): с 03.12.2026, 06:44 UTC PgBouncer требует TLS, а пул администратора
шёл без него. Следствие: ночная проверка квот и выдача базы новому проекту не работали, ошибка
была видна только в `journalctl`. Исправлено в коде: `adminConnectionString()` дописывает
`sslmode=verify-full&sslrootcert=$CLIENT_DB_CA_FILE` (CA — `/var/lib/webnestdev/secrets/pg-ca.crt`,
смонтирован в API), внутренний `/api/health` отдаёт `clientDatabase: {enabled, ok, tls, error}`.
Флаги `AGENT_MODEL_ROUTER=1`/`AGENT_MULTI_WRITER=1` теперь ставит выкатка (`add_platform_env` в
`deploy.yml`, `pin_platform_flag` в `node2-sync.sh`), а не ручная правка `.env`/`runtime.env`.
Тенанты клиентской базы на этот момент: `7ea09899-…` (`tenant_99c61efa1a0574d4`) и
`7fbd0efe-…` (`tenant_0ac47403c227a588`), оба на free с квотой 0 и read-only — база в free не
входит, это ожидаемое состояние. `node-2` на 16:15 UTC ещё на `build=f28606edfb0e`, `node-1` —
`build=129e09db531b`; причина — прошлые выкатки падали на шаге `node-2 over SSH`, пока машина была
выключена. Подробности — [`WORKLOG_2026-12-04.md`](WORKLOG_2026-12-04.md).

**05.12.2026, 11:50 UTC — третья нода: арбитр кворума, выкатка из CI и мониторинг.** `node-3`
получила роль арбитра: `deploy/ha/witness_server.py` на `10.0.0.6:8792`
(`webnestdev-witness.service`, установка `install-witness.sh`). Арбитр только **запрещает**
promotion, пока видит PostgreSQL peer'а, и не заменяет fencing: выключенная `node-3` не
блокирует запись ни primary, ни контроллеру. Клиент `witness_client.py` установлен на `node-1`
и подключён в `failover.py` одной проверкой перед `promote`; `webnestdev-failover.service`
перезапущен (`HA_WITNESS_URL=http://10.0.0.6:8792`, `HA_WITNESS_REQUIRED=0`). Проверено с
`node-1`: `/health` → `ok`; `/observe?peer=node-1` → `reachable=true`;
`/observe?peer=node-2` (выключена) → `false`; клиент вернул `(True, «тоже не видит node-2»)` и
`(False, «продолжает видеть node-1»)`. Выкатка: в `deploy.yml` добавлен шаг
`Deploy to node-3 (capacity + witness)` (недоступная нода — пропуск с предупреждением,
`SYNC_NODE3=0` — осознанный пропуск); `node3-sync.sh` ставит арбитра тем же installer'ом и
принимает `*_SRC` из чекаута сборки. Мониторинг: Prometheus на `node-1` скрейпит арбитр (job
`webnestdev-witness`) и `node_exporter` на `node-3` (job `webnestdev-node3`), оба `up`; в
`alerts.yml` — `WitnessUnreachable` (warning, час) и `Node3DiskAlmostFull` (85%, 10 минут).
Учения не проводились; третий brick Gluster не добавлялся — storage остаётся replica 2.
`node-3` возвращена в состояние до работ: `power=OFF` по MWS (включается под нагрузку, все
сервисы `enabled`). `node-2` получит клиент арбитра при следующей выкатке через `node2-sync.sh`.

**05.12.2026, 13:04 UTC — выкатка с третьей нодой дошла до всех трёх машин.** Коммиты
`f2ec171` (арбитр кворума, ёмкость `node-3`, пререндер публичных страниц) и `78d9ca6` (образ
сборки). Первый прогон workflow `deploy` упал на шаге «Build and push the image»:
`Error: Cannot find module '/app/scripts/prerender.mjs'` — `server/Dockerfile` копирует файлы
по списку, и новый скрипт пререндера в него не попал; добавлен
`COPY scripts/prerender.mjs ./scripts/prerender.mjs`. Повторный прогон — success: `node-1`,
`node-2`, `node-3` на образе `sha-78d9ca6c78e5`, у каждой `127.0.0.1:8787/api/health` отдаёт
`build=78d9ca6c78e5` и `ok=true`. Публично на `nestdev.ru`: `/` 200, `/blog` 200, `/blog/` 301,
`/legal` 200, `/nonexistent-xyz-123` 404, `/sitemap.xml` 200 — страницы отдаются готовым HTML.
После работы `node-2` и `node-3` выключены, MWS подтвердил `power=OFF`; прод отвечает с `node-1`.

Открытые пункты после этой выкатки:

- клиент арбитра `witness_client.py` и `webnestdev-witness.service` на `node-2` приехали шагом
  «Deploy to node-2 over SSH», но в работе не проверены — проверить при следующем включении;
- метрики API `node-3` (`127.0.0.1:8787`) не собираются;
- swap на `node-3` не проверен: скрипт swap есть только для `node-2`;
- при апгрейде RAM/CPU `node-3` поднять `SANDBOX_SLICE_MEMORY_MB` (≈ RAM − 1.5 ГБ) и
  пересчитать `SANDBOX_MAX_CONCURRENT`/`SANDBOX_MAX_JOBS` (правило `MAX_JOBS ≤ бюджет/1024`);
- обратного «переезда домой» после возвращения ноды в коде нет — только ручная миграция;
- учения на тройке (потеря каждой ноды, разделение сети) не проводились.

**05.12.2026, 21:08 UTC — фоновые команды только на «Премиуме», метрики установок на хосте.**
В рабочем дереве, не выкачено (образа с этими правками на нодах нет):

- `backgroundTerminal` в `account/entitlements.ts`: `terminal.start` создаёт контейнер до 30 минут
  и держит память хоста, поэтому на «Старте» и «Плюсе» инструмент отказывает. Отказ видит агент
  (результат инструмента), текст называет замену — `terminal.exec` с большим `timeoutMs`. Памятка
  тарифа для агента перечисляет это в «Not available on this plan», так что модель знает заранее.
  На «Премиуме» поведение прежнее (`SANDBOX_MAX_JOBS`, одно задание на аккаунт).
- `WEBNESTDEV_INSTALL_METRICS_DIR`: `installs.jsonl` больше не остаётся внутри контейнера.
  Каталог монтируют `docker-compose.yml` и `update-runner.sh`, создают его
  `deploy/scripts/make-env-vm.sh` и `server/entrypoint.sh` (владелец 1000) — иначе Docker создал бы
  источник монтирования от root и запись молча не удалась бы. Читать: `cd server &&
  npm run cache:stats -- /var/lib/webnestdev/webnestdev-metrics/installs.jsonl`.
- Замер зеркала реестра на `node-1` (реальный lock, флаги песочницы): публичный реестр 33–36 с,
  холодное зеркало 38–41 с, тёплое 27–30 с, `cp -al` готового дерева <1 с. Вывод: выигрыш 5–6 с
  из 33 с, сеть — только ~6 с, остальное распаковка 470 МБ на 1 CPU. Зеркало не внедряем (см.
  `TASKS.md`, T2); всё временное на ноде удалено, диск вернулся к 17 ГБ / 36 %.
- Документация про холодный ярус исправлена: на проде `PROJECT_ARCHIVE_ENABLED=1` и он работает
  (`activity.archive` 05.12.2026: `archivedSinceStart: 1`, `bytesFreedSinceStart: 32 164 693`,
  `errorsLastHour: 0`); дефект «обход не достигает порога простоя» был закрыт ещё выкаткой
  `29d619c` 02.12.2026, 19:45 UTC.
