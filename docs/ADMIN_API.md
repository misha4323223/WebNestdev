# API администратора платформы

Текущее состояние работ, доступы и следующая задача: [ADMIN_HANDOFF.md](ADMIN_HANDOFF.md).

Вход в админку — отдельная дверь, не связанная ни с пользователями панели, ни с их сессиями.
Админ-приложение обращается к API с `Authorization: Bearer <токен>`; cookie не используются вообще,
поэтому браузер не может приложить вход к чужому запросу, а CORS открывается только для адресов из
`WEBNESTDEV_ADMIN_ORIGINS`.

Отдельной веб-админки в этом репозитории нет и она не разрабатывается: документ описывает API
для внешнего приложения. Новые административные возможности добавляются сюда, а не в веб-интерфейс.

Код: `server/src/routes/admin.ts`, `server/src/admin/*`. Тесты: `server/src/admin/totp.test.ts`,
`server/src/routes/admin.test.ts`.

## 1. Создание администратора

Самостоятельной регистрации нет: аккаунт создаётся на сервере, то есть с теми же правами, что нужно
для развёртывания.

```bash
# разработка
cd server
npm run admin:create -- --email admin@example.com

# production (в образе только собранный dist)
docker compose exec --user 1000:1000 webnestdev-server node server/dist/scripts/admin-cli.js create --email admin@example.com
```

Команда печатает пароль **один раз** — его надо сохранить в менеджере паролей. Дальше:

| Команда | Что делает |
|---|---|
| `create --email <адрес>` | создаёт администратора, печатает пароль |
| `password --email <адрес>` | новый пароль, TOTP сохраняется, все входы отзываются |
| `reset-2fa --email <адрес>` | сбрасывает TOTP и recovery-коды, отзывает все входы |
| `list` | список администраторов и состояние второго фактора |

`reset-2fa` — единственный способ вернуть доступ при потерянном телефоне и кодах. Через API сброс
недоступен: иначе украденный пароль сам снимал бы с себя второй фактор.

### 1.1. Если терминала на ВМ нет

Пароль нельзя придумать в панели: аккаунта ещё нет. Поэтому первого администратора можно объявить
в окружении развёртывания — выкатка доставляет переменные в `.env` на ВМ, а сервер создаёт запись
при старте.

1. В GitHub: **Settings → Secrets and variables → Actions → Secrets** добавьте два секрета:
   `ADMIN_BOOTSTRAP_EMAIL` (ваш адрес) и `ADMIN_BOOTSTRAP_PASSWORD` (не короче 12 символов;
   лучше 16+ букв и цифр без кавычек, `#` и `$` — значение идёт через `.env` и docker compose,
   где такие символы могут сломать разбор строки).
2. Запустите выкатку: **Actions → deploy → Run workflow**.
3. В логе старта появится `admin account created from environment`; сам пароль в лог не пишется.
4. Войдите в админ-приложении этими адресом и паролем: первый вход попросит подключить TOTP и
   выдаст коды восстановления.
5. После успешного подключения или подтверждения TOTP сервер сам гасит bootstrap-пароль: в записи
   остаётся хеш случайной неизвестной строки, поэтому прежнее значение из окружения больше не
   подходит. Пароль меняется только CLI `admin:password`; TOTP и сессии это не затрагивает.
   Заменить `ADMIN_BOOTSTRAP_PASSWORD` в секретах всё равно стоит, чтобы старое значение не
   оставалось в истории выкаток.

Пароль короче 12 символов отклоняется — в логе будет `admin bootstrap skipped` с причиной, а
существующая запись не меняется ни при какой повторной выкатке: ни пароль, ни TOTP не сбрасываются.

Этим же способом можно завести ещё одного администратора: поменяйте `ADMIN_BOOTSTRAP_EMAIL` на
другой адрес — сервер создаст новую запись, прежние останутся. Сброс пароля и фактора по-прежнему
делается CLI (`password`, `reset-2fa`). Если у ВМ есть веб-консоль (VNC) в карточке инстанса в MTS
Cloud Platform, оттуда доступен обычный терминал и те же команды.

## 2. Вход

Пароль сам по себе сессию не выдаёт. Он возвращает короткий пропуск (`challenge`) и стадию:

- `enroll` — второй фактор ещё не подключён, его нужно настроить;
- `verify` — нужен код из аутентификатора или код восстановления.

### 2.1. Пароль

```bash
curl -s https://panel.example.com/api/admin/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@example.com","password":"…"}'
```

```json
{ "stage": "enroll", "challenge": "…", "email": "admin@example.com", "totpEnabled": false }
```

Неверный пароль и неизвестный адрес отвечают одинаково: `401 {"error":"Неверный email или пароль"}`.
Пропуск живёт 10 минут (`ADMIN_CHALLENGE_TTL_MS`), ошибок в коде — не больше пяти.

### 2.2. Первое подключение фактора

```bash
curl -s https://panel.example.com/api/admin/2fa/setup \
  -H 'content-type: application/json' \
  -d '{"challenge":"…"}'
```

```json
{
  "challenge": "…",
  "secret": "JBSWY3DPEHPK3PXP…",
  "otpauth": "otpauth://totp/NestDev:admin%40example.com?secret=…&issuer=NestDev&algorithm=SHA1&digits=6&period=30",
  "issuer": "NestDev",
  "account": "admin@example.com",
  "digits": 6,
  "period": 30
}
```

Секрет показывается один раз. В аутентификатор его вводят вручную (группами по четыре символа) или
открывают ссылку `otpauth`/рисуют из неё QR-код — API QR не отдаёт, чтобы не тянуть зависимость.

Подтверждение кодом завершает и подключение, и вход:

```bash
curl -s https://panel.example.com/api/admin/2fa/enable \
  -H 'content-type: application/json' \
  -d '{"challenge":"…","code":"123456"}'
```

```json
{
  "token": "…",
  "expiresAt": "2026-10-25T23:00:00.000Z",
  "admin": { "id": "…", "email": "admin@example.com", "totpEnabled": true, "createdAt": "…" },
  "recoveryCodes": ["ABCDE-23456", "…"],
  "recoveryCodesLeft": 10
}
```

`recoveryCodes` — единственный раз, когда коды видны в открытом виде. В базе лежат только их
sha256-хеши.

### 2.3. Обычный вход

```bash
# 1) пароль
curl -s https://panel.example.com/api/admin/login -H 'content-type: application/json' \
  -d '{"email":"admin@example.com","password":"…"}'
# → {"stage":"verify","challenge":"…"}

# 2) код из аутентификатора (или один из recovery-кодов)
curl -s https://panel.example.com/api/admin/2fa/verify -H 'content-type: application/json' \
  -d '{"challenge":"…","code":"123456"}'
# → {"token":"…","expiresAt":"…","admin":{…},"usedRecoveryCode":false}
```

Каждый принятый код TOTP запоминается по номеру шага (`lastTotpStep`): повторно предъявить его в
том же окне нельзя. Код восстановления удаляется после первого использования; `recoveryCodesLeft`
в ответе говорит, сколько осталось.

## 3. Маршруты

| Метод и путь | Авторизация | Назначение |
|---|---|---|
| `POST /api/admin/login` | — | пароль → `challenge` + стадия |
| `POST /api/admin/2fa/setup` | `challenge` | новый TOTP-секрет и `otpauth`-ссылка |
| `POST /api/admin/2fa/enable` | `challenge` | подтвердить фактор, получить токен и recovery-коды |
| `POST /api/admin/2fa/verify` | `challenge` | код TOTP или recovery → токен |
| `POST /api/admin/2fa/recovery` | `Bearer` | перевыпустить набор recovery-кодов (нужен действующий код) |
| `GET /api/admin/me` | `Bearer` | кто вошёл и до какого времени |
| `POST /api/admin/logout` | `Bearer` | закрыть текущий вход |
| `POST /api/admin/logout-all` | `Bearer` | закрыть все входы администратора |
| `GET /api/admin/stats/overview` | `Bearer` | обзор: люди, проекты, токены, запуски, модели |
| `GET /api/admin/stats/series` | `Bearer` | ряд по дням (пустые дни — нулями) |
| `GET /api/admin/stats/models` | `Bearer` | расход по моделям и доля каждой |
| `GET /api/admin/stats/costs` | `Bearer` | деньги: модели, дни, пользователи, проекты, тарифы |
| `GET /api/admin/stats/economics` | `Bearer` | выручка против расхода, маржа, цена подписки |
| `GET /api/admin/users` | `Bearer` | пользователи: поиск, сортировка, страница |
| `GET /api/admin/users/:id` | `Bearer` | карточка: проекты, модели, ряд за 30 дней |
| `GET /api/admin/projects` | `Bearer` | проекты: поиск, владелец, расход |
| `GET /api/admin/onboarding` | `Bearer` | ответы знакомства: роль, опыт, задача, цель, источник и идея, с распределением по вопросам (раздел 11) |
| `GET /api/admin/audit` | `Bearer` | журнал безопасности: входы, второй фактор, ключи, удаление проектов (раздел 9) |
| `GET /api/admin/infra` | `Bearer` | снимок инфраструктуры: хост, диск, Docker, узлы, песочницы, бакеты, база (раздел 7.5) |
| `GET /api/admin/sandboxes` | `Bearer` | песочницы списком: `state` = `cold` / `running` / `never` / `all`, `limit` 1…200 (раздел 7.5) |
| `GET /api/admin/cloud/overview` | `Bearer` | облако МТС: машины, диски, внешние адреса и бакеты (раздел 7.16) |
| `GET /api/admin/nodes` | `Bearer` | реестр узлов, их свободная память, загрузка CPU и число закреплённых проектов (раздел 7.11) |
| `POST /api/admin/nodes/:id/status` | `Bearer` | `online` / `draining` / `offline`; тело `{status, confirm: true}` (раздел 7.11) |
| `GET /api/admin/nodes/:id/power` | `Bearer` | текущее питание ВМ по MWS (раздел 7.11.1) |
| `POST /api/admin/nodes/:id/power` | `Bearer` | только включить ВМ: `{action:"on", confirm:true}` (раздел 7.11.1) |
| `GET /api/admin/nodes/switchover` | `Bearer` | состояние планового переключения primary (раздел 7.11.1) |
| `POST /api/admin/nodes/:id/switchover` | `Bearer` | запрос планового switchover на узел `:id`; `{confirm:true}` (раздел 7.11.1) |
| `GET /api/admin/infra/prune` | `Bearer` | что освободит безопасная очистка Docker и что останется (раздел 7.6) |
| `POST /api/admin/infra/prune` | `Bearer` | безопасная очистка Docker: тело `{confirm: true}`, не чаще раза в 30 секунд (раздел 7.6) |
| `GET /api/admin/releases` | `Bearer` | версии выкатки на диске: активная, окно откката, зависшая, старая (раздел 7.6.1) |
| `DELETE /api/admin/releases/:id?confirm=1` | `Bearer` | удалить одну версию; `containers=remove` снимает держащие её контейнеры (раздел 7.6.1) |
| `GET /api/admin/users/:id/restriction` | `Bearer` | заблокирован ли аккаунт и кем (раздел 7.7) |
| `POST /api/admin/users/:id/sessions/revoke` | `Bearer` | завершить все сеансы аккаунта (раздел 7.7) |
| `POST /api/admin/users/:id/block` | `Bearer` | заблокировать вход и отозвать сеансы (раздел 7.7) |
| `POST /api/admin/users/:id/unblock` | `Bearer` | снять блокировку (раздел 7.7) |
| `POST /api/admin/users/:id/plan` | `Bearer` | выдать тариф без оплаты или снять его (раздел 7.7) |
| `POST /api/admin/users/:id/tokens` | `Bearer` | надбавка к месячному пулу токенов; 1 000 токенов = 1 кредит (раздел 7.7) |
| `POST /api/admin/users/:id/message` | `Bearer` | сообщение администратора на аккаунт в колокольчик (раздел 7.7) |
| `POST /api/admin/users/:id/projects/transfer` | `Bearer` | перенести все или выбранные проекты аккаунта другому пользователю (раздел 7.14) |
| `GET /api/admin/billing?days=&limit=` | `Bearer` | платежи, подписки, истекающие и калибровка пула (раздел 7.8) |
| `GET /api/admin/billing/credits` | `Bearer` | цена за 1 000 кредитов, минимум, максимум и примеры сумм (раздел 7.8.1) |
| `POST /api/admin/billing/credits` | `Bearer` | изменить ставку и границы докупки; тело частичное (раздел 7.8.1) |
| `GET /api/admin/billing/referrals` | `Bearer` | награда за приглашение: кредиты пригласившему и приглашённому (раздел 7.8.2) |
| `POST /api/admin/billing/referrals` | `Bearer` | изменить награду за приглашение; тело частичное (раздел 7.8.2) |
| `GET /api/admin/quotas` | `Bearer` | квоты по аккаунтам: лимит и остаток токенов, проекты, функции, место (раздел 7.8.3) |
| `POST /api/admin/push/subscribe` | `Bearer` | подписка устройства удалённой админки на Expo Push и темы (раздел 12) |
| `POST /api/admin/push/unsubscribe` | `Bearer` | удалить push-подписку по Expo-токену (раздел 12) |
| `GET /api/admin/landing-visits?days=&limit=` | `Bearer` | посетители главной: всего, сегодня, по дням и последние заходы (раздел 19) |
| `GET /api/admin/company-billing` | `Bearer` | компании, их оплата, счета и тарифы компаний (раздел 16) |
| `PUT /api/admin/company-billing/settings` | `Bearer` | реквизиты продавца, тарифы компаний и льготные дни (раздел 16) |
| `POST /api/admin/company-billing/organizations/:orgId/invoices/:invoiceId/confirm` | `Bearer` | подтвердить оплату счёта, создать акт и продлить доступ (раздел 16) |
| `POST /api/admin/company-billing/organizations/:orgId/invoices/:invoiceId/receipt` | `Bearer` | внести номер чека в оплаченный счёт (раздел 16) |
| `POST /api/admin/company-billing/organizations/:orgId/extend` | `Bearer` | продлить доступ компании вручную (раздел 16) |
| `POST /api/admin/company-billing/organizations/:orgId/credits` | `Bearer` | начислить компании дополнительные кредиты (раздел 16) |
| `GET /api/admin/plans` | `Bearer` | тарифы: название, описание, базовая цена и скидка (раздел 7.10) |
| `POST /api/admin/plans` | `Bearer` | изменить витрину и скидку; ответ уже содержит итоговую цену (раздел 7.10) |
| `GET /api/admin/ai` | `Bearer` | главный AI-провайдер: название, Base URL, модель, источник ключа, ставки кредитов и routing (раздел 7.12) |
| `POST /api/admin/ai` | `Bearer` | переключить провайдера, модель, ключ, ставки кредитов и routing (раздел 7.12) |
| `POST /api/admin/ai/test` | `Bearer` | проверить черновик провайдера настоящим вызовом с инструментом и выбранной цепочкой (раздел 7.12) |
| `GET /api/admin/ai/vision` | `Bearer` | модель зрения: режим, модель, адрес и есть ли ключ (раздел 7.12.1) |
| `POST /api/admin/ai/vision` | `Bearer` | задать модель зрения, адрес, провайдера, ключ или режим `auto\|off` (раздел 7.12.1) |
| `POST /api/admin/ai/vision/test` | `Bearer` | проверить модель зрения настоящей картинкой (раздел 7.12.1) |
| `GET /api/admin/ai/image` | `Bearer` | генерация изображений: Base URL, модель, провайдер, наличие ключа (раздел 7.12.2) |
| `POST /api/admin/ai/image` | `Bearer` | задать Base URL, модель, провайдера и токен генерации изображений; `fallback` — резервная модель (раздел 7.12.2) |
| `GET /api/admin/ai/video` | `Bearer` | генерация видео: Base URL, модель, провайдер, наличие ключа (раздел 7.12.3) |
| `POST /api/admin/ai/video` | `Bearer` | задать Base URL, модель, провайдера и токен генерации видео (раздел 7.12.3) |
| `POST /api/admin/ai/video/models` | `Bearer` | список видео-моделей сервиса с ценой за секунду и рекомендованной ставкой в кредитах — для выпадающего списка (раздел 7.12.3) |
| `GET /api/admin/search` | `Bearer` | интернет-поиск: провайдер, готовность Yandex/Tavily и цепочки тарифов (раздел 7.15) |
| `POST /api/admin/search` | `Bearer` | задать провайдера и ключи Yandex Search API / Tavily (раздел 7.15) |
| `GET /api/admin/ai/providers` | `Bearer` | каталог upstream-провайдеров модели: цены, tools, рекомендация (раздел 7.12) |
| `GET /api/admin/ai/models` | `Bearer` | дополнительные модели платформы: Max, Mini и другие (раздел 7.13) |
| `POST /api/admin/ai/models` | `Bearer` | добавить модель; `id` в теле (раздел 7.13) |
| `PUT /api/admin/ai/models/:id` | `Bearer` | создать или полностью обновить модель (раздел 7.13) |
| `PATCH /api/admin/ai/models/:id` | `Bearer` | изменить поля модели, не трогая ключ (раздел 7.13) |
| `DELETE /api/admin/ai/models/:id` | `Bearer` | удалить модель (раздел 7.13) |
| `POST /api/admin/ai/models/test` | `Bearer` | проверить модель настоящим вызовом с инструментом (раздел 7.13) |
| `GET /api/admin/projects/:id` | `Bearer` | карточка проекта: репозиторий, превью, переменные, выкатка (раздел 7.9) |
| `POST /api/admin/projects/:id/archive` | `Bearer` | поставить архивацию в очередь, `202` и `jobId` (раздел 7.9.1) |
| `GET /api/admin/jobs` | `Bearer` | очередь заданий: состояния, попытки, ошибки (раздел 7.9.1) |
| `POST /api/admin/projects/:id/restore` | `Bearer` | вернуть проект из бакета на диск, `202` и `jobId` (раздел 7.9.1) |
| `POST /api/admin/projects/:id/preview/reset` | `Bearer` | сбросить зависший предпросмотр: контейнеры, состояние и бронь (раздел 7.9.2) |
| `POST /api/admin/projects/:id/permissions` | `Bearer` | вернуть файлам проекта владельца uid 1000, включая `node_modules` (раздел 7.9.3) |
| `GET /api/admin/support/stats` | `Bearer` | где болит: очередь, важность, давность (раздел 8.5) |
| `GET /api/admin/showcase?status=&q=&limit=&offset=` | `Bearer` | карточки витрины: фильтр по статусу, поиск, счётчики (раздел 13) |
| `GET /api/admin/showcase/settings` | `Bearer` | режим модерации витрины: `post` или `pre` (раздел 13) |
| `POST /api/admin/showcase/settings` | `Bearer` | переключить режим: `{mode:"post"\|"pre"}` (раздел 13) |
| `GET /api/admin/showcase/:siteId` | `Bearer` | одна карточка: текст, сайт, проект, владелец (раздел 13) |
| `POST /api/admin/showcase/:siteId/status` | `Bearer` | `{status:"approved"\|"pending"\|"hidden", reason?}` (раздел 13) |

Ответы не кэшируются (`cache-control: no-store`). Ошибки: `401` — нет или истёк вход / не подошёл
код, `403` — источник не разрешён, `429` — лимит попыток (заголовок `Retry-After`), `400` —
некорректное тело.

## 4. Настройки

| Переменная | По умолчанию | Смысл |
|---|---|---|
| `WEBNESTDEV_ADMIN_ORIGINS` | пусто | источники админ-приложения через запятую — они попадают в CORS |
| `ADMIN_TOTP_ISSUER` | `NestDev` | имя платформы в аутентификаторе |
| `ADMIN_SESSION_TTL_MS` | 8 часов | абсолютный срок админ-сессии |
| `ADMIN_SESSION_IDLE_TTL_MS` | 30 минут | бездействие, после которого вход закрывается |
| `ADMIN_CHALLENGE_TTL_MS` | 10 минут | сколько живёт пропуск между паролем и кодом |
| `ADMIN_INFRA_CACHE_MS` | 20 000 | кэш снимка инфраструктуры; зажимается в 15–30 секунд |
| `ADMIN_INFRA_BUCKET_MAX_PAGES` | 10 | сколько страниц ListObjectsV2 считать до `truncated: true` |

Сессия админ-приложения короче пользовательской намеренно: админка даёт доступ ко всей платформе,
и брошенная вкладка не должна оставаться входом на весь день. Токен хранится только как sha256 —
копия хранилища не даёт войти.

## 5. Границы

- Админ-аккаунт не является пользователем панели: у него нет проектов, песочниц и подписок.
- Веб-панели «Тарифы и скидки» и «Ключи сервера» удалены из пользовательского приложения.
  Администрирование идёт только через `/api/admin/*` из внешнего приложения; тарифы — через
  `/api/admin/plans`. Платформенные ключи задаются окружением и развёртыванием; старый
  `/api/platform/keys` оставлен только как совместимый API и не имеет веб-интерфейса.
- `WEBNESTDEV_ADMIN_EMAILS` из `server/src/platform/admin.ts` остаётся для совместимого чтения
  обращений поддержки через пользовательскую сессию. Это не веб-админка и не заменяет
  админ-сессию.
- Cookie в админ-API не принимаются: браузерное приложение не может «случайно» отправить туда
  пользовательскую сессию и не может получить CSRF-запрос от чужой страницы.

## 6. Клиенты: Expo (Android) и Electron

API рассчитан именно на нативные клиенты: вход даёт токен в теле ответа, cookie нет вообще, а
`Authorization: Bearer` одинаково работает и в React Native, и в Electron. CORS для этого не нужен —
он применяется браузером к `fetch` со страницы, а не к нативному HTTP-клиенту.

### 6.1. Expo / Android

- `fetch` из React Native не отправляет `Origin`, поэтому ни CORS, ни Origin-guard не мешают. Нужен
  только HTTPS: Android по умолчанию запрещает cleartext-трафик, а `Expo Go` с `http://` на телефоне
  упрётся в сетевую политику.
- Токен храните в `expo-secure-store` (входит в Expo Go), а не в `AsyncStorage`: он даёт доступ ко
  всей платформе, и это единственное место, где его не прочитают другие приложения.
- `otpauth` из `2fa/setup` покажите QR-кодом — набирать 32 символа вручную на телефоне неудобно:
  `react-native-qrcode-svg` рисует его из готовой ссылки и работает в Expo Go. Рядом оставьте
  «ввести вручную» — на случай, если камера занята или приложение уже открыто на этом же телефоне.
- Десять `recoveryCodes` из `2fa/enable` покажите один раз списком с копированием и предупредите,
  что второй раз их не покажут. Отправлять их в заметки по умолчанию — плохая идея: обычно это и
  есть место, где их ищет злоумышленник.
- Перед запросом на экране восстановления после сворачивания проверяйте `GET /api/admin/me`: сессия
  закрывается после 30 минут бездействия, и лучше показать вход, чем ловить 401 посреди действия.
- Клавиатуру на коде TOTP ставьте цифровую (`keyboardType="number-pad"`), а автозаполнение
  выключайте (`autoComplete="off"`, `textContentType="oneTimeCode"` — для кода из SMS/аутентификатора).

### 6.2. Electron

- HTTP-запросы делайте **в main-процессе** (`net.fetch` или обычный `fetch` Node 20+), а рендерер
  общайтесь с ним через `contextBridge`/IPC. Тогда CORS не участвует вовсе, и токен не попадает в
  память страницы — а значит, не достаётся ни XSS, ни расширениям Chromium, ни devtools.
- Токен храните через `safeStorage.encryptString` (Keychain/DPAPI/libsecret) на диске и держите
  расшифрованную копию только в main-процессе; `localStorage` для него не годится.
- Если рендерер всё же ходит в API сам (браузерная `fetch`), его источник обязан быть в
  `WEBNESTDEV_ADMIN_ORIGINS`: например `app://admin` для страницы, отданной по зарегистрированной
  `standard`-схеме. Страница `file://` даёт `Origin: null` — он намеренно не разрешён, поэтому такой
  вариант работать не будет; это же правило закрывает путь «страница на чужом сайте дернула API».
- При блокировке экрана и при выходе из приложения вызывайте `POST /api/admin/logout`, чистите
  `safeStorage` и экран входа; не оставляйте токен жить в фоне.
- Автообновление подписи не нужно: сервер проверяет только `Authorization`. Сертификат должен быть
  публичным (Caddy/Let's Encrypt) — самоподписанный не пройдёт ни на Android, ни в Electron без
  отключения проверки TLS, что для админки недопустимо.

### 6.3. Общее для обоих клиентов

| Ситуация | Что делать |
|---|---|
| `401` на `2fa/verify` с `attemptsLeft` | показать остаток попыток; при `0` — вернуться к паролю |
| `401` на запросе с токеном | сессия истекла или отозвана: очистить токен и показать вход |
| `429` | показать `Retry-After` в секундах, не повторять запрос в цикле |
| `500` при live-настройке | скорее всего `WEBNESTDEV_ENCRYPTION_KEY` не тот: TOTP-секрет не расшифровывается, нужен `admin:reset-2fa` |
| телефон потерян | `reset-2fa` на сервере, затем вход с новым подключением фактора |

Значения по умолчанию (8 часов всего, 30 минут бездействия) выбраны для админки на общем
компьютере. Для личного телефона их разумно увеличить через `ADMIN_SESSION_TTL_MS` и
`ADMIN_SESSION_IDLE_TTL_MS`, но не до бесконечности: токен живёт столько же, сколько доступ к
платформе.

## 7. Статистика

Код: `server/src/routes/admin-analytics.ts` (нагрузка и пользователи) и
`server/src/routes/admin-economics.ts` (деньги). Тесты: `server/src/routes/admin-analytics.test.ts`,
`server/src/routes/admin-economics.test.ts`, `server/src/account/model-pricing.test.ts`.

Все восемь маршрутов — только чтение, с тем же `Authorization: Bearer`, что и остальная админка, и
с `cache-control: no-store`. Данные берутся из существующих таблиц; источник расхода —
`model_usage`: в ней лежат модель, токены, проект и пользователь, поэтому «сколько потратил клиент»
и «какая модель» не расходятся между собой. Новых таблиц нет, добавлены только индексы
`model_usage (usage_date)`, `model_usage (project_id, usage_date)` и `billing_payments (paid_at)` —
иначе обзор, список проектов и денежная статистика перебирали бы таблицу целиком.

### 7.1. Нагрузка

| Маршрут | Параметры | Что отдаёт |
|---|---|---|
| `GET /api/admin/stats/overview` | `days` = 1…90 (7) | всего/новые пользователи и проекты, активные за период, токены (`prompt`, `completion`, `previousTotal`), запуски, среднее на запуск, число моделей |
| `GET /api/admin/stats/series` | `days` = 1…90 (7) | ровно `days` точек, последняя — сегодня; пустые дни с нулями |
| `GET /api/admin/stats/models` | `days` = 1…90 (7) | `runs`, `promptTokens`, `completionTokens`, `totalTokens`, `users`, `share` (0…1), по убыванию расхода |
| `GET /api/admin/users` | `query`, `sort` (tokens/projects/created), `limit` 1…200, `offset`, `days` 0…365 (0 = всё время) | `total` — сколько подходит под фильтр, и страница пользователей с расходом, проектами, диалогами, `lastActiveAt` |
| `GET /api/admin/users/:id` | — | карточка: проекты (до 100), `topModels` (share внутри расхода человека), ряд за 30 дней, `profile` с именем, почтой, согласиями и полем `source` («откуда узнали»), `quiz` с ответами знакомства (раздел 11), тариф `plan` и срок `planUntil` (в корне и в `user`); `404`, если пользователя нет |
| `GET /api/admin/projects` | `query` по названию/id/почте владельца, `limit`, `offset`, `days` | проекты с расходом, числом диалогов и временем последнего запуска |

`previousTotal` равен `null`, когда в предыдущем окне такой же длины расхода не было: это не ноль,
а отсутствие базы для сравнения. Числа приходят обычными `number` — `BIGINT` и `numeric` из
Postgres приводятся на сервере, потому что node-postgres отдаёт их строками. Даты — ISO-строки.

### 7.2. Деньги: расходы и экономика подписки

Токены показывают нагрузку, но не отвечают на вопрос «какую цену ставить». Для этого нужны деньги:
сколько платформа потратила на модели и инфраструктуру, сколько получила и сколько остаётся с
каждого тарифа. Источники те же, что у биллинга: `model_usage`, `billing_payments` (только
`status = 'paid'`), `billing_subscriptions` (действующие подписки).

| Маршрут | Параметры | Что отдаёт |
|---|---|---|
| `GET /api/admin/stats/costs` | `days` = 1…90 (30) | расход по моделям, дням, пользователям, проектам и тарифам; `complete` и `warnings` говорят, всё ли посчитано |
| `GET /api/admin/stats/economics` | `days` = 1…90 (30), `margin` = 0…0.9 (0.7) | выручка, MRR, расход, маржа, экономика каждого тарифа, цена «по себестоимости» и цена под целевую маржу |

`days` по умолчанию 30, а не 7: для решения о цене неделя слишком коротка и легко искажается
одним большим запуском. `margin` — доля выручки, которую хотим оставить после расходов: `0.7`
значит «70 % себе, 30 % на себестоимость».

#### `/api/admin/stats/costs`

| Поле | Смысл |
|---|---|
| `pricing` | какие цены действуют: `configured`, `source` (`model-prices` / `single-price` / `polza-catalog` / `none`), `models`, `catchAll`, `freeModels` |
| `infra` | постоянные расходы: `monthly`, `perDay`, `period`, `configured` |
| `totals` | запуски, токены, проекты и активные люди, `modelCost`, `infraCost`, `totalCost`, стоимость на запуск/проект/человека, `complete` |
| `daily` | дни периода без пропусков: токены, запуски, расход модели, инфраструктуры и всего |
| `models` | по каждой модели: токены, запуски, люди, `cost`, `tokenShare`, `costShare`, `priced`, `priceSource` |
| `plans` | `free` / `pro` / `team`: активные люди, токены, запуски, модельный расход, доли |
| `topUsers`, `topProjects` | до 10 крупнейших потребителей; `cost` и `costComplete` |
| `sources` | откуда взяты деньги: `ai` (каталог Polza: `configured`, `source`, `fetchedAt`, `stale`, `currency`, `models`) и `infra` (прайс-лист МВС и состав ВМ: `monthly`, `compute`, `disks`, `network`, `resources`, `rates`) |
| `warnings` | человеческие объяснения: нет цен, нет инфраструктуры, неизвестная модель, резерв free-model, недоступный каталог |

`complete: false` — не ошибка запроса, а честная граница: у какой-то модели нет цены, и её токены
не вошли в деньги. Такие модели перечислены в `unpriced` (в `totals` — через `warnings`), а не
превращены в ноль: ноль означал бы «бесплатно», а не «неизвестно».

`topUsers` и `topProjects` отбираются по токенам (до 25 кандидатов, в ответе — 10), а деньги
считаются для них: при неизвестной цене модели сортировка по деньгам спрятала бы крупного
потребителя вниз. Поэтому у строки есть `costComplete` — если `false`, `cost` неполная.

#### `/api/admin/stats/economics`

| Поле | Смысл |
|---|---|
| `currencies` | `cost`, `revenue` (`RUB`) и `comparable`: можно ли сравнивать суммы |
| `revenue` | `paidInPeriod` — фактически оплаченные счёта за период, `payments`, `mrr` по действующим подпискам, число подписчиков по тарифам |
| `users` | всего, активные за период, платные, бесплатные, конверсия |
| `costs` | расход за период и в месяц: модели, инфраструктура, всего, `complete`, `unpriced` |
| `margin` | `period` (оплаты минус расход), `monthly` (MRR минус месячный расход), `monthlyRate` |
| `plans` | по тарифу: подписчики, активные люди, расход модели, доля инфраструктуры, оплаты за период, MRR, маржа |
| `unit` | расход на активного человека, инфраструктура и дотация free-тарифа на платящего, выручка и маржа на платящего |
| `priceGuidance` | по платным тарифам: текущая цена, себестоимость, рекомендуемая цена, маржа при текущей цене |
| `minimumSubscription` | самая дешёвая действующая платная подписка: `plan`, `currentPriceRub`, `breakEvenPrice`, `suggestedPrice`, `targetMargin`, `coversCostAtCurrentPrice`; `null`, если платящих нет |
| `sources` | те же источники, что у `/stats/costs`: каталог Polza и прайс-лист МВС |
| `warnings` | те же предупреждения плюс несовпадение валют и отсутствие платящих |

Месячные числа — оценка темпа, а не бухгалтерский месяц: `period × 30 / days`. Инфраструктура
разложена по 30 дням, поэтому период в 7 дней получает 7/30 месячной суммы, а не всю.

Себестоимость подписчика считается так:

```
модель на подписчика = расход модели тарифа × 30/days / подписчиков тарифа
инфраструктура       = infraMonthly / всех платящих
дотация free         = расход модели free × 30/days / всех платящих
себестоимость        = модель + инфраструктура + дотация
рекомендуемая цена   = ceil(себестоимость / (1 − margin) / 10) × 10
```

Дотация бесплатного тарифа здесь не мелочь: если бесплатные пользователи тратят платную модель,
кто-то должен её оплатить. Цена округляется вверх до 10 ₽: 1 073 ₽ выглядит как ошибка, 1 080 ₽ —
как цена. В расчёт попадают только тарифы, где есть подписчики; `free` показан как расход, а не
как цена. Текущая цена берётся из действующей настройки магазина (`ROBOKASSA_PRICE_PRO` /
`ROBOKASSA_PRICE_TEAM`), а не из каталога, поэтому MRR не разойдётся с реальной выручкой.

Если валюта расходов не `RUB`, `currencies.comparable` равно `false`: `margin` приходит `null`, а
`priceGuidance` пустой. Складывать доллары с рублями нельзя, и лучше показать «не сравнимо», чем
красивую неверную маржу.

### 7.3. Цены моделей и инфраструктуры

Цены подтягиваются автоматически из двух источников, а ручные переменные остаются
переопределением и резервом:

- **AI** — каталог Polza.ai (`GET /v1/models?type=chat&include_providers=true`). Для каждой модели
  платформы выбирается тот upstream-провайдер, который задан её routing: `fixed` — первый из
  списка, `cheapest` — первый по цене, `auto` — `top_provider` каталога. Цена в каталоге в рублях
  за 1M токенов. Результат кэшируется на 15 минут и переживает сбой каталога ещё 6 часов
  (`stale: true` в `sources.ai`).
- **Инфраструктура** — официальный прайс-лист МТС (vCPU, RAM, сетевые диски, активные внешние
  IP) плюс Compute API, из которого берутся фактические ВМ проекта: тип, зона, диски и адреса.
  Стоимость считается как «ставка × ресурсы». Публичного Billing API у МВС нет, поэтому это
  оценка по прайс-листу, а не остаток по счёту. Все ВМ включаются в расчёт независимо от
  текущего питания: целевой production — две ноды, и выключенная вторая не должна занижать
  минимальную цену подписки. В `sources.infra.resources` видно, какие ВМ и диски вошли.

`PLATFORM_AI_MODEL_PRICES` остаётся главнее автоцены: если модель есть в ручной таблице, её
правило побеждает. Это нужно для индивидуальных ставок и для случая, когда каталог ошибся.

| Переменная | По умолчанию | Смысл |
|---|---|---|
| `PLATFORM_AI_MODEL_PRICES` | пусто | JSON-таблица цен за 1M токенов по моделям; перекрывает автоцены Polza |
| `PLATFORM_AI_PRICE_INPUT_PER_MILLION` | пусто | общая ставка на вход, если таблицы нет или модель не найдена |
| `PLATFORM_AI_PRICE_OUTPUT_PER_MILLION` | пусто | общая ставка на выход |
| `PLATFORM_AI_PRICE_CURRENCY` | `USD` | валюта расходов; для сравнения с выручкой — `RUB` |
| `PLATFORM_INFRA_COST_PER_MONTH` | пусто | ручной резерв, если прайс-лист или Compute API недоступны |
| `PLATFORM_INFRA_EXTRA_PER_MONTH` | пусто | прочие постоянные расходы сверх ВМ и дисков: S3, SMS, домены |
| `MTS_PRICING_URL` | страница прайс-листа mws.ru | другой адрес официального прайс-листа |
| `MWS_PROJECT` | из `keyId` | проект для Compute API, если доступ выдан готовым `MWS_IAM_TOKEN` |

Пример для текущей модели платформы в Polza.ai (цены за 1M токенов в рублях — сверяйте в
кабинете Polza). JSON — **одной строкой**: выкатка пишет переменные в `.env` построчно:

```json
{"deepseek/deepseek-v4.1-flash-1017":{"input":5.70,"output":21.88},"free-model":{"input":0,"output":0}}
```

`PLATFORM_AI_PRICE_CURRENCY=RUB` вместе с этим примером. В GitHub значения удобнее держать в
**Variables**, а не в Secrets: это не ключи, и выкатка прокидывает их в `.env` на ВМ, а
`docker-compose.yml` — в контейнер. Ключ таблицы ищется как часть имени модели, поэтому длинное
имя `deepseek/deepseek-v4.1-flash-1017` можно сократить до `deepseek-v4.1-flash`. Если ключей
несколько и один входит в другой, побеждает более длинный (например `deepseek-v4.1-flash-1017`
важнее `deepseek`). Число вместо объекта задаёт одну ставку на вход и выход.

Запуски бесплатной модели записываются как `free-model` и стоят ноль, пока для них явно не задана
цена. Это осознанная оценка снизу: если бесплатные ключи Agnes недоступны, шаг уходит на платную
модель платформы, но в журнале остаётся `free-model`. Админка предупреждает об этом, когда резерв
настроен; точная стоимость таких запусков потребовала бы записи фактического адреса модели в
`model_usage` — это отдельная задача, а не догадка в отчёте.

Оценка стоимости в карточке аккаунта по-прежнему использует общую ставку `PLATFORM_AI_PRICE_*`.
Админская статистика точнее, когда задана таблица по моделям; если нужны одинаковые числа в обоих
местах, задайте обе настройки либо только общую ставку.

### 7.4. Проверка после выкатки

Статистика читает SQL, поэтому нужен `WEBNESTDEV_STORAGE=postgres` (production); на JSON-хранилище
в разработке эти маршруты отвечают `500`.

```bash
TOKEN=…  # токен из /api/admin/2fa/verify
curl -s -H "Authorization: Bearer $TOKEN" 'https://panel.example.com/api/admin/stats/overview?days=7'
curl -s -H "Authorization: Bearer $TOKEN" 'https://panel.example.com/api/admin/stats/costs?days=30'
curl -s -H "Authorization: Bearer $TOKEN" 'https://panel.example.com/api/admin/stats/economics?days=30&margin=0.7'
curl -s -H "Authorization: Bearer $TOKEN" 'https://panel.example.com/api/admin/users?limit=5'
```

Что должно быть в ответе `costs`: `pricing.configured: true`, `totals.complete: true`, пустой
`warnings`, ненулевой `totals.modelCost`. В `economics`: `currencies.comparable: true`, заполненный
`revenue.mrr` при наличии подписок и `priceGuidance` с `breakEvenPrice`. Если `priceGuidance` пуст
при платных подписчиках — скорее всего не совпала валюта или не посчитана хотя бы одна модель.

### 7.5. Инфраструктура: диск, Docker, песочницы, бакеты, база

Код: `server/src/routes/admin-infra.ts`. Тесты: `server/src/routes/admin-infra.test.ts`,
`server/src/storage/object-store.test.ts`. Оба маршрута — только чтение, `Bearer`-токен и
`cache-control: no-store`; тяжёлые пробы кэшируются на 15–30 секунд.

| Маршрут | Параметры | Что отдаёт |
|---|---|---|
| `GET /api/admin/infra` | — | снимок: `host`, `disk`, `docker`, `nodes`, `sandboxes`, `buckets`, `database`, `alerts`, `unavailable` |
| `GET /api/admin/sandboxes` | `state` = `cold` (по умолчанию), `running`, `never`, `all`; `limit` 1…200 (50) | `total` — число подходящих до `limit`, `sandboxes` — страница, отсортированная по `lastActiveAt`; у каждой строки есть `node` |

**Любая секция необязательна.** Если сервер не может что-то измерить, поле приходит `null` (или
секция отсутствует), а в `unavailable` появляется `{section, reason}`. Ноль вместо «не знаю» здесь
запрещён: админка должна отличать «на диске правда пусто» от «statfs не ответил».

- `disk.pressure` — `ok` / `warn` (≥80%) / `danger` (≥90%) по худшему разделу, а не по среднему.
  В `mounts` попадают `/`, `/var/lib/docker` и каталоги песочниц/данных, если они лежат на отдельных
  файловых системах; одинаковые устройства не дублируются. `filesystem` берётся из `/proc/mounts`.
- `docker.available: false` — Docker не установлен или недоступен; `containers`, `images` и
  `reclaimableBytes` тогда не выдумываются. `dockerBytes`/`reclaimableBytes` считаются по
  `docker system df`; если хоть одна строка не разобрана, сумма приходит `null`.
- `nodes` — реестр исполняющих узлов: `status`, `registryStatus`, `memoryTotalMb`, `memoryUsedMb`, `containers`,
  `projects`, `freeMemoryMb`, `cpuPercent`, `loadAvg1m`, `cpuCores`, `fresh`, `lastSeenAt`. `status` — эффективный: `online` без свежего
  heartbeat приходит как `offline` (`fresh: false`), а сохранённый статус реестра лежит в
  `registryStatus`. Выведенный из обслуживания узел остаётся в списке, но новые проекты на него
  не размещаются. Если реестр не прочитан, секции нет, а причина лежит в `unavailable`.
- `sandboxes.running` — живой предпросмотр (контейнер или статическая раздача), `cold` — проект
  известен, но не работает: рабочая папка на диске, архив в бакете или остановленный контейнер.
  `neverStarted` — проекта нет ни на диске, ни в бакете. В этой платформе контейнер предпросмотра
  удаляется при остановке, поэтому «холодный» не может означать только остановленный контейнер.
  Если не прочитан хотя бы один из источников состояния (отметки архива, контейнеры, каталог
  песочниц), раздел `sandboxes` не присылается вовсе, а `GET /api/admin/sandboxes` отвечает `503`:
  частичные счётчики выглядели бы точными, хотя часть проектов попала бы не в ту категорию.
- `sandboxes.coldStarts24h`, `averageStartMs`, `slowestStartMs` считаются по журналу
  `preview_starts` за последние 24 часа. В счётчик входят только успешные runtime-запуски
  (`container` и `hybrid`): статическая сборка — не остановленный контейнер, а неудачный запуск
  не должен раздувать среднее. `averageStartMs` и `slowestStartMs` равны `null` при нуле стартов.
  В PostgreSQL журнал общий для обеих реплик и переживает рестарт; в JSON-режиме он живёт в
  памяти процесса, поэтому после рестарта окно начинается заново. `startMs` в строке песочницы —
  последний успешный runtime-старт этого проекта за те же 24 часа, иначе `null`.
- `diskBytes` в списке — измеренный размер проекта (для архивного — размер архива, он же входит в
  квоту аккаунта). Если замера ещё нет, приходит `null`, а `sandboxes.diskBytes` тоже становится
  `null`: частичная сумма выдавала бы себя за полную. У проекта без файлов это честный `0`.
- `buckets` — один настроенный бакет `PLATFORM_S3_*`. Объекты и байты считаются `ListObjectsV2` под
  префиксом; на пределе страниц `truncated: true`, и цифры не выдаются за полные. `updatedAt` пока
  `null`.
- `database` — только для `WEBNESTDEV_STORAGE=postgres`: имя базы, размер, соединения и таблицы
  (`rows` — оценка `pg_stat_user_tables.n_live_tup`, размеры точные). `lastBackupAt` читается из
  `latest.json` последнего бэкапа в S3; если манифеста нет или он не прочитан, поле `null`, а причина
  в `unavailable` (`database.lastBackupAt`). На JSON-хранилище секции нет, в `unavailable` — причина.
- `host.memory.usedBytes` считается как `total - MemAvailable`, а не `total - MemFree`: иначе кэш
  Linux выглядел бы занятой памятью. `host.memory.availableBytes` и `host.memory.freeBytes`
  приходят отдельно. `host.swap` — `{totalBytes, freeBytes, usedPercent}` или `null`, если swap нет.
- `monitoring` — готовый вердикт для админки: `status` (`ok` / `degraded` / `unknown`), `checks`
  (диск 75%, память 85%, swap 50%, ошибки архивации > 0 за час, бэкап старше 30 ч), `thresholds`,
  `archiveErrorsLastHour` и `alertEmailConfigured` (сам адрес не раскрывается).
- `alerts` — до пяти коротких фраз для баннера: диск, Docker, память, swap, бакет, база, архивация,
  бэкап.

Что проверить после выкатки:

```bash
TOKEN=…
curl -s -H "Authorization: Bearer $TOKEN" 'https://panel.example.com/api/admin/infra'
curl -s -H "Authorization: Bearer $TOKEN" 'https://panel.example.com/api/admin/sandboxes?state=cold&limit=10'
# Проверка канала аварийных писем: одно письмо на ALERT_EMAIL
curl -s -X POST -H "Authorization: Bearer $TOKEN" 'https://panel.example.com/api/admin/infra/test-alert'
```

В снимке должны быть `generatedAt`, `host.build` (та же сборка, что в `/api/version`), заполненный
`disk` и `docker.available`; в `unavailable` не должно быть `sandboxes` и `docker`, если Docker
работает. Если `buckets` пуст, а `PLATFORM_S3_*` заданы — смотреть причину в `unavailable`.

### 7.6. Безопасная очистка Docker

Код: `server/src/routes/admin-prune.ts`. Тесты: `server/src/routes/admin-prune.test.ts`.

Кнопка «Безопасная очистка» удаляет ровно две категории: кэш сборки (`docker builder prune -a -f`)
и висячие образы без тегов (`docker image prune -f`). Остановленные контейнеры — это песочницы
проектов в холодном старте, а в томах может лежать состояние проекта, поэтому `container prune`,
`volume prune` и `system prune -a` маршрут не выполняет и не принимает: тело разбирается строгой
схемой и `{"scope":"volumes"}` отвечает `400`, а не «молча ничего не делает». По той же причине
команды идут в Docker массивом аргументов (`execFile`, без шелла) — подставить свои аргументы через
тело запроса нечем.

| Маршрут | Параметры | Что отдаёт |
|---|---|---|
| `GET /api/admin/infra/prune` | — | `scope` (`builderCacheBytes`, `danglingImages`, `safeTotalBytes`), `keep` (`stoppedContainers`, `volumes`), `commands`, `canRun`; при отказе пробы ещё и `reason` |
| `POST /api/admin/infra/prune` | тело `{confirm: true}` | `ok`, `freedBytes`, `beforeBytes`, `afterBytes`, `ranAt`, `details` — по строке на команду |

`reclaimableBytes` из `GET /api/admin/infra` — это сумма **всех** строк `docker system df`, вместе с
холодными песочницами и томами: показывать её как «мусор к удалению» нельзя. Поэтому безопасная
часть считается отдельно — `builderCacheBytes` (то, что Docker вернёт из `Build Cache`) плюс
`danglingImages.bytes`, итог в `safeTotalBytes`. `keep` — не цель очистки, а цена нажатия: сколько
холодных песочниц и томов останется.

Если не ответил `docker system df`, `docker image ls` или `docker ps`, приходит `canRun: false` и
причина в `reason`, а приложение кнопку блокирует: неполная оценка не должна выглядеть кнопкой
«удалить». Числа в этом ответе — нули, и выдают их за измерение именно `canRun: false` рядом, а не
молчание.

Ограничения: не чаще одного раза в 30 секунд (`429` с `Retry-After`), каждая команда под таймаутом
60 секунд, набор команд не зависит от запроса. `freedBytes` — разница итогов `docker system df` до
и после; если итог не разобран, берётся сумма «Total reclaimed space» из вывода команд, чтобы
освобождённое место не показывалось нулём. Событие уходит в журнал безопасности действием
`infra.docker.pruned` с `freedBytes`, `beforeBytes`, `afterBytes` и списком команд.

Что проверить после выкатки:

```bash
TOKEN=…
curl -s -H "Authorization: Bearer $TOKEN" 'https://panel.example.com/api/admin/infra/prune'
# ожидаем scope.safeTotalBytes, keep.stoppedContainers и canRun: true

docker ps -aq --filter status=exited | wc -l      # до
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"confirm":true}' 'https://panel.example.com/api/admin/infra/prune'
docker ps -aq --filter status=exited | wc -l      # после — то же число

curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"scope":"volumes"}' \
  'https://panel.example.com/api/admin/infra/prune'   # ожидаем 400
```

Главная проверка — число остановленных контейнеров до и после совпадает, а `GET /api/admin/infra`
после очистки показывает те же холодные проекты.

### 7.6.1. Версии выкатки на диске

Код: `server/src/routes/admin-releases.ts`, политика брокера — `deploy/docker-broker/policy.mjs`.
Тесты: `server/src/routes/admin-releases.test.ts`, `deploy/docker-broker/policy.test.mjs`.

Зачем это нужно. «В админке занято 12.5 ГБ, я удалил зависший проект, и цифра не изменилась» —
это не баг уборки, а разница между двумя разными числами. `df` по `/` показывает занятое **всем
разделом**, и один образ выкатки (~1.45 ГБ) — лишь его часть. На рабочей ВМ на 48 ГБ при 13 ГБ
занятых это примерно: образы и слои Docker 5.0 ГБ, База/ОС 2.3 ГБ, swap-файл 4.1 ГБ, журналы
0.5 ГБ, песочницы 0.2 ГБ. Удаление зависшего контейнера освобождает мегабайты, поэтому в
процентах и не видно.

`GET /api/admin/releases` отдаёт обе цифры рядом, чтобы вопрос «куда уходит место» решался по
цифрам, а не по интуиции:

```json
{
  "generatedAt": "2026-11-07T09:00:00.000Z",
  "pattern": "webnestdev",
  "keep": 2,
  "available": true,
  "disk": { "totalBytes": 512110190592, "usedBytes": 13958643712, "freeBytes": 38654705664 },
  "docker": { "imagesBytes": 5015000000, "imagesCount": 6, "reclaimableBytes": 3071000000, "dockerBytes": 5237000000 },
  "releases": [
    {
      "id": "sha256:867954…", "shortId": "867954ffab9e",
      "tags": ["ghcr.io/misha4323223/webnestdev:sha-867954ffab9e"],
      "repo": "ghcr.io/misha4323223/webnestdev", "buildSha": "867954ffab9e",
      "createdAt": "2026-11-06T21:20:00.000Z", "ageDays": 0,
      "sizeBytes": 1450000000, "sizeText": "1.45GB",
      "status": "active", "kept": true, "rank": 1,
      "activeContainers": [{ "name": "webnestdev-server-1", "state": "running", "removable": false }],
      "holders": [], "canDelete": false,
      "reason": "образ работает: webnestdev-server-1"
    }
  ],
  "summary": { "count": 2, "totalBytes": 2900000000, "activeBytes": 1450000000,
    "rollbackBytes": 1450000000, "deletableBytes": 0, "stuckBytes": 0, "oldest": { "shortId": "527e4e3dfb80", "createdAt": "…" } },
  "reason": null
}
```

Состояния версии — ровно те, о которых спрашивают в панели:

| `status` | Что значит | Можно удалить |
|---|---|---|
| `active` | На этом образе работает контейнер | Нет: это остановка сайта, `409` |
| `previous` | Версия в окне откката (`keep`, по умолчанию 2 на репозиторий) | Да, но откат станет `docker pull` из GHCR |
| `stuck` | Не работает, но её держат контейнеры — обычно зависшие `wnd-cmd-…`; место не освобождается | Да, с `containers=remove` |
| `old` | Сверх окна и ничего не держит — та самая «старая, но не удалённая» | Да, обычным `DELETE` |

Рядом с каждым релизом есть `holders` (кто держит: имя, состояние, `removable` — может ли сервер
снять контейнер) и `kept` (входит ли в окно откката). Зависшая версия может быть и внутри окна:
тогда в ней видно и `stuck`, и `kept: true` — именно этот случай раньше держал третью версию на
диске при `KEEP_IMAGES=2`.

Удаление одной версии:

```bash
TOKEN=…
# старое и ничего не держит
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" \
  'https://nestdev.ru/api/admin/releases/sha256%3Aabcd…?confirm=1'
# зависшая: сначала контейнеры, потом образ (только wnd-…; чужие контейнеры — 409)
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" \
  'https://nestdev.ru/api/admin/releases/abcd1234ef56?confirm=1&containers=remove'
```

`:id` принимает полный ID, короткий ID (`867954ffab9e`) или тег (`ghcr.io/…:sha-…`). Ответ 200: `ok`,
`deleted` (удалённый релиз целиком), `removedContainers`, `freedBytes` (разница `docker system df`
до и после, `null` — если `df` не разобрался), плюс свежие `releases`, `summary`, `disk`, `docker`,
чтобы панели не нужно было сразу делать второй запрос. Ошибки: `400` — нет `confirm=1` или
неизвестное значение `containers`; `404` — такой версии нет; `409` — активная версия, чужие
контейнеры, держащие контейнеры без `containers=remove` или Docker не смог снять образ;
`502` — Docker не ответил. Удаление уходит в журнал безопасности действием `infra.release.deleted`.

Настройка: `PLATFORM_RELEASES_PATTERN` (по умолчанию `webnestdev` — имя образа платформы) и
`PLATFORM_RELEASES_KEEP` (1–10, по умолчанию 2). Окно должно совпадать с `KEEP_IMAGES` выкатки,
иначе панель будет считать «старой» версию, которую уборка сознательно оставляет. Базовые образы
песочниц (`node:26-bookworm`), кеш сборки и висячие слои в список не попадают: первые — не релизы,
вторые — раздел 7.6.

Чтобы `docker rmi` вообще был возможен, брокер разрешает `DELETE /images/{name}` без `force`:
с `force` отказ 403, чтобы нельзя было снести теги у работающего образа.

### 7.7. Действия над аккаунтом

До этих маршрутов админка только читала: проблему было видно, а сделать с ней ничего нельзя.
Каждое действие отвечает на один вопрос и не делает заодно второе.

| Метод и путь | Тело | Что меняется |
|---|---|---|
| `GET /api/admin/users/:id/restriction` | — | только чтение: `blocked` и `restriction` |
| `POST /api/admin/users/:id/sessions/revoke` | `{confirm: true}` | все сессии аккаунта удалены, `blocked` не меняется |
| `POST /api/admin/users/:id/block` | `{confirm: true, reason?}` | запись блокировки **и** отзыв всех сессий |
| `POST /api/admin/users/:id/unblock` | `{confirm: true}` | блокировка снята, сессии не восстанавливаются |
| `POST /api/admin/users/:id/plan` | `{confirm: true, plan, months?, days?, notify?}` | подписка без оплаты; `plan: "free"` — снять |
| `POST /api/admin/users/:id/tokens` | `{confirm: true, tokens, notify?}` | надбавка к пулу текущего месяца |
| `POST /api/admin/users/:id/message` | `{confirm: true, message}` | сообщение на аккаунт (в колокольчик), до 300 знаков |

Общие правила:

- схема тела **строгая**: `confirm: true` обязателен, лишнее поле — `400` (запрос с `scope` или
  чем-то похожим не «игнорируется», а отвергается);
- цель обязана существовать — `404`, иначе админка правила бы записи несуществующих аккаунтов;
- свой аккаунт заблокировать нельзя (`400`). Администраторы живут в отдельной таблице
  (`admin_users`), поэтому проверка — страховка, а не единственная защита;
- каждое действие пишет событие в журнал безопасности (`user.blocked`, `user.unblocked`,
  `user.sessions.revoked.admin`, `user.plan.granted`, `user.tokens.granted`, `user.message.sent`) вместе с id админа.

**Блокировка** действует на всех активных входах (пароль, регистрация, Яндекс ID, VK ID):
`attachSession` не выдаёт сессию заблокированному, а `getCurrentUser` не пускает по уже выданной
cookie. При входе по паролю человек видит `403` и причину, которую администратор указал
в `reason`, а не «ошибку сети»; у социальных входов остаётся общее сообщение о блокировке.
Данные и тариф при блокировке не меняются — действие обратимо. Телефонный вход отменён навсегда
и в этой проверке не участвует.

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"confirm":true,"reason":"спам в поддержку"}' \
  'https://nestdev.ru/api/admin/users/<id>/block'
```

```json
{
  "ok": true,
  "blocked": {
    "userId": "…",
    "blockedAt": "2026-10-27T09:00:00.000Z",
    "blockedBy": "…",
    "blockedByLabel": "admin@example.test",
    "reason": "спам в поддержку"
  },
  "revoked": 3
}
```

**Тариф без оплаты** (`plan`) собирает запись по тем же правилам, что и настоящий платёж:
если подписка ещё действует, срок считается от текущего `planUntil`, а если её нет — от сегодня.
Это верно и при продлении того же тарифа, и при переходе на другой: выдача не отнимает уже
оплаченные дни. Поле `plan` принимает `pro` («Плюс»), `team` («Премиум»), `enterprise`
(«Бизнес») или `free` (снять подписку). `months` от 1 до 12 (по умолчанию 1) или `days` от
1 до 366 — для короткой компенсации; передавать оба сразу нельзя (`400`).

Отличия от платежа, которые важно сохранить: `autoRenew: false` — свипер не выставит счёт живому
человеку, и `noticeAt: null` — письмо о списании не уходит. `plan: "free"` — истечение срока
сейчас; если подписки нет, ответ `409`, а не «ок». В ответе всегда есть `planUntil` — по нему
админка подтверждает, что срок действительно сдвинулся.

```json
{ "ok": true, "plan": "pro", "planName": "Плюс", "planUntil": "2026-11-28T09:00:00.000Z", "message": "Вам активировали «Плюс» на 1 месяц", "subscription": { "plan": "pro", "status": "active", "renewsAt": "2026-11-28T09:00:00.000Z", "autoRenew": false }, "notified": false }
```

**Токены** — надбавка к пулу, а не правка расхода: `model_usage` остаётся единственным источником
правды, поэтому «выдали 5 млн» не искажает статистику. Сумма складывается с уже начисленным
(`bonus` в ответе — итог месяца), на следующий месяц не переносится, на бесплатном тарифе
(`agentCreditsPerMonth: 0`) не расширяет ничего — это видно по `appliesToPool: false`. `tokens` в
ответе — новый доступный остаток по старому токенному пулу (`budget.remaining`), а `credits` —
новый бюджет кредитов: 1 000 начисленных токенов дают 1 кредит (1 млн токенов = 1 000 кредитов). `granted` — сумма этой выдачи;
по этим полям админка показывает, что баланс действительно вырос.

```json
{ "ok": true, "tokens": 53800000, "credits": { "month": "2026-10", "used": 120, "limit": 13000, "bonus": 5000, "remaining": 12880 }, "message": "Начислено 5 000 кредитов", "month": "2026-10", "granted": 5000000, "bonus": 5000000, "appliesToPool": true, "budget": { "used": 1200000, "limit": 55000000, "bonus": 5000000, "remaining": 53800000 } }
```

**Сообщение администратора на аккаунт** (`POST /api/admin/users/:id/message`) приходит
человеку в тот же колокольчик, без письма на почту. Тело строгое: `{confirm: true, message}`,
где `message` — от 1 до 300 знаков. Ответ `{ok: true, notified: true, notification: {id, kind:
"message", message, tokens: null, plan: null, planUntil: null, createdAt, readAt: null}}`.
Если сохранить сообщение не удалось, ответ `500`: в отличие от подарка, уведомление и есть само
действие. Событие пишется в журнал как `user.message.sent` с текстом сообщения.

**Уведомления человека.** Оба маршрута принимают `notify: true`; тогда вместе с действием
создаётся уведомление только этому аккаунту. Так баланс не меняется молча: в шапке сайта и в
колонке главной появляется колокольчик со счётчиком. Человек читает их под своей сессией:

| Метод и путь | Что возвращает |
|---|---|
| `GET /api/me/notifications` | `{notifications: [{id, kind, message, tokens, plan, planUntil, createdAt, readAt}], unread}`; `kind`: `gift` — токены, `plan` — тариф, `message` — сообщение администратора |
| `POST /api/me/notifications/:id/read` | `{ok: true}`; чужое или неизвестное уведомление — `404` |
| `POST /api/me/notifications/read-all` | `{ok: true, read: <сколько отмечено>}` |

Пример уведомления о тарифе: `{"kind":"plan","message":"Вам активировали «Плюс» на 1 день","tokens":null,"plan":"pro","planUntil":"2026-10-29T09:00:00.000Z"}`.
О подарке токенов: `{"kind":"gift","message":"Начислено 500 кредитов","tokens":500000,"plan":null,"planUntil":null}`. В тексте уведомления сумма указана в кредитах по курсу 1 000 токенов = 1 кредит; поле `tokens` по-прежнему хранит исходную сумму в токенах.
Если `notify` не передан или равен `false`, действие проходит без уведомления, а `notified` в
ответе равно `false`.

Сброса второго фактора (`2fa/reset`) здесь нет намеренно: у пользователей панели TOTP нет
вовсе — второй фактор есть только у администраторов, и перевыпуск их кодов уже описан в 2.3.

### 7.8. Реестр платежей и подписок

Данные магазина (`billing_payments`, `billing_subscriptions`) лежали в хранилище, но ни один
маршрут их не отдавал: «кто истекает на этой неделе», «у кого автопродление упало дважды» и
«сколько денег реально пришло» нельзя было узнать вообще.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/billing?days=30&limit=100'
```

```json
{
  "generatedAt": "2026-10-27T09:00:00.000Z",
  "window": { "days": 30, "from": "…", "to": "…" },
  "money": { "paidRub": 1980, "paidCount": 2, "initialPaid": 2, "renewalsPaid": 0,
             "pendingRub": 990, "pendingCount": 1, "failedRub": 990, "failedCount": 1,
             "renewalsRetried": 1 },
  "payments": [
    { "invId": 100001, "userId": "…", "email": "payer@example.test", "plan": "pro",
      "planName": "Плюс", "amount": 990, "status": "paid", "kind": "initial",
      "autoRenew": false, "attempts": 0, "createdAt": "…", "paidAt": "…" }
  ],
  "subscriptions": {
    "total": 3, "live": 2, "canceled": 0,
    "expiringSoon": [
      { "userId": "…", "email": "…", "plan": "pro", "planName": "Плюс",
        "renewsAt": "2026-10-28T09:00:00.000Z", "autoRenew": true, "status": "active", "daysLeft": 1 }
    ],
    "renewalFailures": [ { "userId": "…", "attempts": 1, "autoRenew": true, "status": "active" } ]
  },
  "pool": {
    "month": "2026-10", "subscribers": 2, "medianTokens": 7500000, "p90Tokens": 15000000,
    "averageTokens": 7500000, "fullPoolShare": 0, "nearPoolShare": 0,
    "fullPoolCount": 0, "nearPoolCount": 0
  }
}
```

Правила чтения:

- `money` считается по тому же окну, что и `payments`: «пришло 1 980 ₽» и список под ним
  сходятся, иначе цифра и таблица рассказывают разное;
- `pending` — счёт выставлен, уведомление не пришло; `failed` — отказ банка или три неудачи
  автопродления, после третьей подписка истекает;
- `expiringSoon` — действующие подписки со сроком в ближайшие 7 дней;
- `renewalFailures` — у кого `renewalAttempts > 0`: один-два отказа ещё лечатся, третий закрывает
  доступ;
- **`pool` — историческая калибровка по токенам.** `medianTokens` и `p90Tokens` считаются по
  действующим подписчикам за календарный месяц из `model_usage`. Пользовательский лимит теперь
  считается в кредитах (`agentCreditsPerMonth`), поэтому `fullPoolShare`/`nearPoolShare` — это
  сырая аналитика, а не решение о размере тарифа. `p90Tokens` — масштаб, а не решение: столько
  токенов покрывает 90% подписчиков. Общий расход для этого вопроса слишком грубый: он смешивает
  кабинет с тяжёлым пользователем.

Ответ не кэшируется (`cache-control: no-store`): это живые деньги.

### 7.8.1. Настройка докупки кредитов

Покупатель вводит любое количество кредитов от 1 000; цена считается по ставке за 1 000.
Владелец задаёт ставку и границы через внешнюю админку, без выкатки:

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/billing/credits'
```

```json
{
  "creditTopUp": {
    "pricePer1000Rub": 220,
    "pricePer1000Label": "220 ₽",
    "minCredits": 1000,
    "maxCredits": 100000,
    "minAmountRub": 220,
    "maxAmountRub": 22000,
    "currency": "RUB"
  },
  "examples": [
    { "credits": 1000, "amountRub": 220, "priceLabel": "220 ₽" },
    { "credits": 5000, "amountRub": 1100, "priceLabel": "1 100 ₽" }
  ]
}
```

Изменение — частичное: можно прислать только цену, только границы или всё сразу.

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"pricePer1000Rub":250,"minCredits":1000,"maxCredits":50000}' \
  'https://nestdev.ru/api/admin/billing/credits'
```

Правила:

- `pricePer1000Rub` — целое число рублей от 1 до 1 000 000. Сумма счёта:
  `ceil(credits × pricePer1000Rub / 1000)`, то есть целые рубли с округлением вверх;
- `minCredits` — от 1 000 до 1 000 000; `maxCredits` — от 1 000 до 1 000 000 и не меньше
  минимума. Минимум ниже 1 000 не принимается;
- неизвестные поля и пустое тело отклоняются с `400`, поэтому опечатка не сохраняется молча;
- изменения действуют только на новые счета: уже выставленный счёт и его сумма не меняются;
- старый `packId` в `POST /api/billing/credits/checkout` продолжает работать, но его цена тоже
  считается по текущей ставке — обойти настройку через старый клиент нельзя;
- настройки лежат в зашифрованном `CREDIT_SETTINGS` и скрыты из формы ключей платформы;
- докупка по-прежнему доступна только на «Плюсе» и «Премиуме».

`GET /api/billing` возвращает те же значения покупателю в `creditTopUp`; `examples` — только
для админки. `creditPacks` остаётся в ответе для старых клиентов: это те же три пресета, но с
ценой по текущей ставке и только в пределах действующих минимума и максимума.

### 7.8.2. Награда за приглашение

Рефералка платит после первой оплаты приглашённого: кредиты получают обе стороны. Сколько
именно — задаёт владелец через внешнюю админку, без выкатки:

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/billing/referrals'
```

```json
{ "referrals": { "inviterCredits": 500, "invitedCredits": 500 } }
```

Изменение — частичное: можно прислать одну сторону или обе.

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"inviterCredits":700,"invitedCredits":300}' \
  'https://nestdev.ru/api/admin/billing/referrals'
```

Правила:

- `inviterCredits` — кредиты пригласившему, `invitedCredits` — приглашённому: целые числа от 0
  до 1 000 000; `0` отключает награду этой стороне;
- неизвестные поля и пустое тело отклоняются с `400`, поэтому опечатка не сохраняется молча;
- значение лежит в зашифрованном `REFERRAL_SETTINGS` и главнее переменных
  `REFERRAL_INVITER_CREDITS` / `REFERRAL_INVITED_CREDITS`: переменные задают базу до первой
  правки из админки;
- новые начисления идут по новому числу сразу; уже начисленные кредиты не пересчитываются;
- каждое изменение пишется в журнал безопасности как `billing.referrals.updated`.

### 7.8.3. Квоты аккаунтов

Экран «остатки квот» раньше не мог показать лимиты: сервер отдавал только агрегаты. Теперь
есть один запрос по всем аккаунтам — лимит и остаток токенов, проекты, функции и место.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/quotas'
```

```json
{
  "generatedAt": "2026-12-09T12:00:00.000Z",
  "month": "2026-12",
  "accounts": [
    {
      "userId": "…",
      "email": "ivan@nestdev.ru",
      "plan": "pro",
      "planName": "Плюс",
      "tokenLimit": 50000000,
      "tokensUsed": 1409499,
      "tokensRemaining": 48590501,
      "projects": 2,
      "projectLimit": 6,
      "functions": 3,
      "functionLimitPerSite": 5,
      "sites": 1,
      "siteLimit": null,
      "storageBytes": 18450000,
      "storageLimitBytes": 2147483648
    }
  ],
  "quotas": [
    { "…": "тот же список: ключ для экрана остатков" }
  ]
}
```

Правила:

- `tokenLimit` — пул тарифа плюс админская надбавка на текущий месяц; `tokensUsed` — сумма
  `prompt_tokens + completion_tokens` из `model_usage` с 1-го числа (UTC); `tokensRemaining` не
  бывает отрицательным;
- `projects`, `functions`, `storageBytes` — занято. `projectLimit` и `storageLimitBytes` — из
  каталога тарифов; `functions` считается по манифестам `nestdev.functions.json` в проектах,
  `functionLimitPerSite` — лимит на один сайт; `siteLimit: null` — отдельного лимита нет;
- `plan` берётся по действующей подписке: просроченная сразу считается `free`;
- `storageBytes` — место проектов (`project_sizes`) плюс опубликованные релизы (`site_releases`,
  `status='ready'`); `quotas` — тот же массив, что `accounts`;
- список отсортирован по доле использования: сверху те, кому квоты не хватает;
- ответ не кэшируется. В файловом режиме (не PostgreSQL) — `503 QUOTAS_NEED_POSTGRES`: пустой
  список выглядел бы как «квоты всем хватает»;
- манифест проекта, который не прочитался, даёт 0 функций, а не ошибку всего отчёта.

### 7.9. Карточка проекта

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/projects/<id>'
```

```json
{
  "project": { "id": "…", "name": "Магазин цветов", "createdAt": "…", "updatedAt": "…",
               "node": "local",
               "repository": { "owner": "acme", "name": "shop", "fullName": "acme/shop",
                               "defaultBranch": "main", "url": "https://github.com/acme/shop" } },
  "owner": { "id": "…", "email": "owner@example.test", "createdAt": "…" },
  "preview": { "running": true, "ready": true, "port": 3000, "host": "172.17.0.4",
               "settled": true, "viaExec": false, "startedAt": 1761555600000,
               "lastUsedAt": 1761559200000, "error": null,
               "reservation": null },
  "secrets": { "count": 2, "variables": [
    { "name": "DATABASE_URL", "file": ".env.local", "preview": "скрыто · 1 строк" },
    { "name": "API_TOKEN", "file": ".env.local", "preview": "скрыто · 1 строк" }
  ] },
  "deploy": { "file": "deploy_project.md", "exists": true, "target": { "kind": "server", "domain": "shop.example.com" },
              "total": 6, "done": 4, "complete": false, "blocked": [], "updatedAt": "…" }
}
```

Что важно знать:

- **значений секретов в ответе нет** — только имя, файл и форма значения (`preview`): админке
  нужно понять, какой переменной не хватает, а не прочитать ключ;
- `preview.error` — причина, по которой живое превью не отвечает (`hint` менеджера); у выключенного
  превью поля нет;
- `preview.reservation` — активная бронь запуска (`projectId`, `ownerUserId`, `node`, `createdAt`,
  `expiresAt`) или `null`. Если она есть, а `preview.running=false`, пользователь видит «уже
  запускается»: это зависший запуск, его разбирают в разделе 7.9.2. `preview.reservationError`
  появляется, только если состояние брони прочитать не удалось;
- `deploy` — последний план выкатки из `deploy_project.md` в песочнице проекта. Отдельного
  хранилища выкаток нет: план — единственная запись, которая переживает перезапуск, поэтому
  «последний деплой» читается из него. Если файла нет, `exists: false`;
- `repository: null` — проект без подключённого репозитория.

### 7.9.1. Холодный ярус руками оператора

Две ручки для случаев, когда ждать трёх часов простоя нельзя: диск кончается сейчас, или надо
разобраться, почему проект «не открывается». Обычно этим занимается планировщик сам, поэтому
ручки нужны оператору и приёмке, а не панели пользователя.

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/projects/<id>/archive'
# 202 {"archived":false,"queued":true,"jobId":"…","state":"queued"}

curl -s -X POST -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/projects/<id>/restore'
# 202 {"archived":true,"restored":false,"restoring":true,"jobId":"…","bytesDone":0,"bytesTotal":18342122}

curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/jobs?state=failed&limit=20'
# {"jobs":[{"kind":"project.archive","state":"failed","attempts":3,"lastError":"…"}],"counters":{…}}
```

Что важно знать:

- **архивация теперь асинхронная.** Ручка ставит задание в очередь и отвечает `202`: `tar` и
  загрузка в бакет больше не держат HTTP-запрос (на проекте в 200 МБ это были минуты). Если
  проект уже в бакете — сразу `200 {"archived":true,"bytes":…,"alreadyArchived":true}`;
- **рабочая папка удаляется только после подтверждения размера бакетом.** Ошибка загрузки,
  несовпадение размера или недоступное хранилище оставляют проект на диске, а задание
  закрывается `failed` с причиной: видно в `GET /api/admin/jobs` и в счётчике
  `archiveErrorsLastHour`;
- `409 PROJECT_BUSY` / `409 PREVIEW_RUNNING` — проект нельзя упаковывать, пока в нём работает
  агент или открыт предпросмотр: `tar` читал бы файлы, которые прямо сейчас пишутся;
- `restore` без отметки архива — не ошибка: `200 {"archived":false,"restored":false,"restoring":false,"jobId":null}`;
- оба действия пишутся в журнал безопасности (`admin.project.archived`, `admin.project.restored`)
  с id проекта и автором;
- прогресс возврата — через `GET /api/projects/:id/archive` (фаза, байты, ошибка) или
  `GET /api/admin/projects/:id`, где видно, на каком узле проект закреплён;
- задания переживают рестарт: если процесс упал посреди работы, аренда истекает и воркер
  возвращает задание в очередь; после трёх неудач оно закрывается `failed` с текстом ошибки,
  а не крутится вечно. `GET /api/admin/jobs` принимает `state`, `kind`, `projectId`, `limit`.

### 7.9.2. Зависший предпросмотр руками оператора

Бронь запуска живёт 15 минут. Если процесс упал до создания контейнера или Docker не ответил,
пользователь до истечения TTL видит «Этот предпросмотр уже запускается», а логов у предпросмотра
нет: контейнера ещё нет. Автоматика принимает уже существующий контейнер, но не может угадать,
что запуска нет и бронь пора снять. Для этого — отдельная ручка.

Сначала посмотрите карточку проекта: `preview.reservation` покажет активную бронь, её узел и
срок. Если бронь есть, а `preview.running=false`, это и есть зависший запуск.

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"confirm":true}' \
  'https://nestdev.ru/api/admin/projects/<id>/preview/reset'

# 200
# {
#   "ok": true,
#   "removedContainers": ["2ad5917a7078"],
#   "remainingContainers": [],
#   "stateRemoved": true,
#   "reservationCleared": true,
#   "warnings": []
# }
```

Что делает ручка:

- находит контейнеры с меткой проекта на узле проекта и на узле из текущего состояния, затем
  удаляет их через `docker rm -f`;
- убирает строку предпросмотра из локального кэша и общего реестра;
- снимает активную бронь запуска;
- удаляет временные env-файлы предпросмотра;
- пишет в журнал безопасности `admin.preview.reset` с числом удалённых контейнеров.

Важно:

- тело обязательно содержит `"confirm":true`; без него — `400 CONFIRM_REQUIRED`;
- это **останавливает текущий предпросмотр**. Если контейнер работал, пользователь запустит его
  заново; состояние проекта и файлы не затрагиваются;
- если Docker недоступен или контейнер не удалился, `reservationCleared` всё равно снимает
  блокировку, а причина остаётся в `warnings` и `remainingContainers`. Повторный вызов безопасен;
- ручка не удаляет контейнеры других проектов: фильтр строго по `webnestdev.preview=<id>`;
- после сброса следующий `startPreview` создаёт новый контейнер. Если старый всё же остался
  (например, узел был недоступен), его подхватит автоматическое принятие по метке или следующая
  уборка.

### 7.9.3. Ремонт прав проекта руками оператора

Если в дереве проекта остались файлы `root:root` (старая сборка от root, распакованный архив,
восстановленный дамп), контейнер с uid 1000 не может их удалить, и установка падает с
`EACCES: permission denied, unlink '.../node_modules/...'`. Автоматически это лечит таймер
`webnestdev-sandbox-ownership` на каждой ВМ: раз в минуту, рекурсивно, с бюджетом 45 с. Ручка
нужна, когда ждать нельзя или таймер выключен.

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" \
  'https://nestdev.ru/api/admin/projects/<id>/permissions'

# 200
# {
#   "ok": true,
#   "projectId": "253dae87-01b7-4ed0-8594-3459a68eec8a",
#   "entries": 58,
#   "repaired": 58,
#   "failed": 0,
#   "truncated": false
# }
```

Что делает ручка:

- рекурсивно обходит каталог проекта на общем storage (`sandboxes/<id>`), включая `node_modules`
  и точечные каталоги npm;
- меняет владельца только у элементов с чужим uid/gid на `1000:1000`; файлы не удаляются и не
  перезаписываются, поэтому повторный вызов безопасен и почти бесплатен;
- символические ссылки не трогает: `chown` по ссылке сменил бы владельца цели вне проекта;
- пишет в журнал безопасности `admin.project.permissions` со счётчиками;
- `409 NO_WORKSPACE` — у проекта ещё нет каталога на общем storage (новый проект без запусков);
- `truncated: true` — обход упёрся в потолок (200 000 элементов): повторите вызов, он продолжит
  с уже исправленного места, потому что чужие элементы больше не выбираются.

Ответ `200` с `repaired: 0` — нормальный: значит чинить нечего.

### 7.10. Тарифы и скидки

Администратор меняет название, описание, пункты карточки, базовую цену и скидку трёх платных
тарифов: «Плюс» (`pro`), «Премиум» (`team`) и «Бизнес» (`enterprise`). Скидка считается на
сервере и применяется к счёту, чеку и следующему списанию; в ответе и на витрине рядом стоят
зачёркнутая базовая цена и итоговая. Значения переживают выкатку: они лежат в зашифрованном
хранилище рядом с ключами платформы, а не в `.env` контейнера.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/plans'
```

```json
{
  "plans": [
    { "id": "pro", "name": "Плюс", "description": "Для регулярной разработки",
      "features": ["Личный тариф: без компаний и отделов", "6 проектов", "8 000 кредитов на агента в месяц"],
      "priceRub": 1500, "discountPercent": 34, "annualDiscountPercent": 0,
      "annualPriceRub": 0,
      "priceLabel": "990 ₽", "basePriceLabel": "1 500 ₽",
      "annualPriceLabel": "11 880 ₽", "annualBasePriceLabel": "11 880 ₽" },
    { "id": "team", "name": "Премиум", "description": "Для команд: компания до 5 мест, общие проекты и кредиты",
      "features": ["Компания до 5 мест: общие проекты, кредиты, приглашения и роли",
        "9 проектов", "16 000 кредитов на агента в месяц"],
      "priceRub": 2500, "discountPercent": 20, "annualDiscountPercent": 0,
      "annualPriceRub": 0,
      "priceLabel": "2 000 ₽", "basePriceLabel": "2 500 ₽",
      "annualPriceLabel": "24 000 ₽", "annualBasePriceLabel": "24 000 ₽" },
    { "id": "enterprise", "name": "Бизнес", "description": "Для компаний без ограничения мест: продаётся по счёту",
      "features": ["Компании и отделы без ограничения мест: общие проекты, роли и приглашения",
        "SSO-вход для сотрудников", "Журнал аудита действий", "Приоритетная поддержка",
        "32 000 кредитов на агента в месяц", "50 ГБ хранилища"],
      "priceRub": 4990, "discountPercent": 0, "annualDiscountPercent": 0,
      "annualPriceRub": 49900,
      "priceLabel": "4 990 ₽", "basePriceLabel": "4 990 ₽",
      "annualPriceLabel": "49 900 ₽", "annualBasePriceLabel": "59 880 ₽" }
  ]
}
```

`POST` принимает тарифы `pro`, `team` и `enterprise`: `pro` и `team` обязательны, `enterprise`
необязателен — старый клиент его не присылает, и сохранённые настройки «Бизнеса» не теряются.
У каждого тарифа: `name` (1–48 символов), `description` (1–180), `features` (до 20 строк по 80
символов), `priceRub` — цена до скидки (целое 1–10 000 000), `discountPercent` — целое 0–90,
`annualDiscountPercent` — целое 0–90, `annualPriceRub` — точная сумма года (целое 0–100 000 000,
0 — не задана). Без поля `features` старый клиент сохраняет пункты тарифа, а пустой список
возвращает пункты каталога. Бесплатный тариф всегда показывает каталог. Ответ
`{ saved: true, plans: [...] }` показывает то, что уже уйдёт в оплату; в списке три платных
тарифа (`pro`, `team`, `enterprise`).

Пункты `features` в ответе (витрина `GET /api/billing/plans`, `GET /api/admin/plans`, ответ
`POST /api/admin/plans`) всегда начинаются с роли тарифа: у «Плюса» — «Личный тариф: без
компаний и отделов», у «Премиума» — «Компания до 5 мест: общие проекты, кредиты, приглашения и
роли», у «Бизнеса» — компании и отделы без ограничения мест, SSO-вход для сотрудников,
журнал аудита действий и приоритетная поддержка. Сервер ставит эти строки первыми и в каталоге,
и поверх сохранённого списка: через админку их нельзя убрать из карточки. На витрине карточка
показывает до 6 пунктов, компактные карточки — первые 2–3, поэтому роль тарифа видна везде.

Годовая оплата — поле `annualDiscountPercent` (0–90) и поле `annualPriceRub` — точная сумма
года в рублях (целое число, 0–100 000 000). Если `annualPriceRub` больше нуля, она важнее
процента: год стоит ровно эту сумму. `annualPriceRub: 0` сбрасывает точную сумму, и год снова
считается по скидке. Если старый клиент админки не присылает поля, сохранённые значения
остаются прежними. База года — 12 месячных цен после скидки тарифа, поэтому две скидки не
складываются; по умолчанию годовой скидки нет и год стоит ровно 12 месяцев. Ответ показывает
`annualDiscountPercent`, `annualPriceRub` (0 — точная сумма не задана), `annualPriceLabel` и
`annualBasePriceLabel` — те же суммы уходят в счёт при выборе периода `year`.
Срок хранения — новая миграция `billing-period`: у платежа и подписки есть поле `months`
(1 или 12), по нему продлевается срок и считается следующее списание.

### 7.11. Узлы исполнения и drain

Код: `server/src/routes/admin-nodes.ts`. Тесты: `server/src/routes/admin-nodes.test.ts`.
Реестр хранится в PostgreSQL (в JSON-режиме — `nodes/state.json`), а проект получает поле
`node` в момент создания. Это закрепление переживает перезапуск сервера и не зависит от того,
какая реплика обработала запрос.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/nodes'
```

```json
{
  "localNodeId": "local",
  "nodes": [
    { "id": "local", "address": "", "status": "online", "registryStatus": "online",
      "memoryTotalMb": 3968, "memoryUsedMb": 1200, "containers": 4, "projects": 12,
      "freeMemoryMb": 2768, "cpuPercent": 37.4, "loadAvg1m": 1.52, "cpuCores": 4,
      "fresh": true, "lastSeenAt": "2026-10-30T12:00:00.000Z" }
  ]
}
```

`cpuPercent` — занятость процессора прямо сейчас, 0–100 с округлением до 0.1; `loadAvg1m` —
`os.loadavg()[0]` как контекст рядом с процентом; `cpuCores` — число ядер узла (0, если
неизвестно). Узел `offline`, без свежего heartbeat или без снятой метрики получает
`cpuPercent: null` и `loadAvg1m: null`, а не ложный ноль. Локальный узел сервер считает сам
по разнице снимков `/proc/stat` со скользящим кэшем 15 секунд; удалённый узел отдаёт в
heartbeat последнее значение, снятое его runner'ом (`/proc/stat` там же).

`status` в ответах админки (`GET /api/admin/nodes`, `GET /api/admin/infra`, ответы на смену
статуса и регистрацию) — **эффективный**: если в реестре у узла `online`, но heartbeat старше
окна свежести (`fresh: false`), приходит `offline`. Сохранённый статус реестра — в
`registryStatus`. Это лечит случай выключенной ВМ (например, `node-3`): её запись осталась
`online` с прошлого heartbeat, но показывать её включённой нельзя. Размещение и перенос уже
требуют `fresh`, так что поведение выбора узлов не меняется; когда ВМ поднимется и heartbeat
придёт, `status` сам станет `online`, без действий оператора. Реальное питание ВМ смотри в
`GET /api/admin/nodes/:id/power` (`power: "ON" | "OFF"`), а не по одному `online`.

`POST /api/admin/nodes/:id/status` меняет статус и требует `confirm: true`:

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"status":"draining","confirm":true}' \
  'https://nestdev.ru/api/admin/nodes/local/status'
```

`draining` — безопасный вывод: новые проекты не размещаются на узле, уже закреплённые проекты
остаются на месте, пока их не перенесут или не архивируют. `offline` исключает узел из выбора
сразу. Если онлайн-узлов не осталось, ответ содержит `warning`, а создание нового проекта
отвечает `503 NO_SANDBOX_NODE` — тихого возврата на локальную машину нет. Возврат `online` снова
разрешает размещение.

### 7.11.1. Питание ВМ и плановое переключение primary

Код: `server/src/nodes/mws-power.ts`, `server/src/nodes/switchover.ts`,
`server/src/routes/admin-nodes.ts`. Тесты: `server/src/nodes/mws-power.test.ts`,
`server/src/nodes/switchover.test.ts`, `server/src/routes/admin-nodes.test.ts`.

Внешняя админка может включить упавшую ВМ и передать роль PostgreSQL-primary другой ВМ.
Оба действия идут через API и не дают браузеру напрямую вызывать MWS или PostgreSQL.

#### Питание

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  'https://nestdev.ru/api/admin/nodes/node-2/power'
# → {"node":"node-2","power":"OFF","etag":"…"}

curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"action":"on","confirm":true}' \
  'https://nestdev.ru/api/admin/nodes/node-2/power'
```

`POST` умеет **только включать** ВМ. Выключения через API намеренно нет: одним запросом
нельзя погасить единственный healthy API. Если ВМ уже `ON`, повторный запрос ничего не меняет.
Включение не означает, что PostgreSQL станет primary: `pg_start_guard` не пустит вернувшийся
старый primary, пока peer остаётся primary. Узел сможет сразу принимать API/проекты через
текущий primary.

#### Плановый switchover

Сценарий «освободить `node-1`»: оператор выбирает `node-2` целью, контроллер догоняет WAL,
останавливает PostgreSQL и API на `node-1`, повышает `node-2` и снова поднимает API на
`node-1` уже через базу `node-2`. `node-1` остаётся рабочим API/runner-узлом, но его
PostgreSQL выключен до ручного rejoin.

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"confirm":true,"reason":"освободить node-1"}' \
  'https://nestdev.ru/api/admin/nodes/node-2/switchover'
# 202: {"operation":{"id":"…","state":"requested","target":"node-2",…}}

curl -s -H "Authorization: Bearer $TOKEN" \
  'https://nestdev.ru/api/admin/nodes/switchover'
```

Статусы: `requested` → `target_ready` → `source_stopped` → `promoted`; ошибки дают `failed`,
а источник после остановки PostgreSQL может вернуться в `rolled_back`. Пока операция в первых
трёх состояниях, повторный запрос отвечает `409 SWITCHOVER_BUSY`. `GET` возвращает также
`ageMs`, `replayLsn`, `message` и время шагов.

Правила безопасности:

- endpoint только пишет запрос в общий файл `data/ha-switchover.json`; HTTP не вызывает
  `promote` и не трогает MWS-питание;
- управляет только HA-контроллер узла; target обязан быть streaming standby и подтвердить
  LSN, source останавливает API до финальной сверки WAL, затем PostgreSQL;
- плановый switchover **не** вызывает MWS fencing: старый primary жив и не должен быть
  выключен как «упавший»;
- target должен быть `online` и `fresh` в реестре узлов; цель, совпадающая с узлом, который
  обслуживает API, отклоняется;
- автоматического failback нет. Вернуть `node-1` в роли primary можно только отдельным rejoin
  standby и явным переключением.

Для работы нужны `deploy/ha/control.py` и `switchover.py` на обоих узлах (их ставит
`install-node1.sh` / `install-node2.sh`) и общий `HA_CONTROL_PATH` в сервисах. Если файл
повреждён или содержит неизвестное состояние, контроллер пишет ошибку и не начинает
непредусмотренный promotion.

### 7.11.2. Маршрут API панели: выбор ноды или выключение

Код: `server/src/panel-api/` (`addresses.ts`, `settings.ts`, `caddy-map.ts`),
`server/src/routes/admin-panel-api-route.ts`. Тесты: `server/src/panel-api/caddy-map.test.ts`,
`server/src/routes/admin-panel-api-route.test.ts`.

Удалённая админка выбирает, API какой ноды обслуживает панель, или выключает маршрут —
тогда каждая нода отвечает своим локальным API. Проекты, превью, терминалы и база остаются
на своих нодах: меняется только путь запросов API панели на Caddy каждой ноды.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/nodes/panel-api-route'
```

```json
{
  "localNodeId": "node-2",
  "target": "node-1",
  "saved": true,
  "source": "admin",
  "upstream": "10.0.0.4:8787",
  "reloadSeconds": 30,
  "nodes": [
    { "id": "node-1", "upstream": "10.0.0.4:8787", "local": false, "status": "online" },
    { "id": "node-2", "upstream": "10.0.0.5:8787", "local": true, "status": "online" },
    { "id": "node-3", "upstream": "10.0.0.6:8787", "local": false, "status": "offline" }
  ]
}
```

- `target` — выбранная нода или `null` (выключено); `source` — откуда действует выбор:
  `admin` (сохранён в админке), `env` (прежняя `PANEL_API_VIA_NODE1=1`, пока выбора нет),
  `default` (выключено). `saved` — сохранял ли администратор выбор.
- `upstream` — куда эта нода (`localNodeId`) шлёт запросы панели; `null` — отвечает локальный API.
- `nodes` — варианты для выбора; `local` помечает ноду, на которой сейчас работает API,
  `status` — эффективный статус (`online`/`draining`/`offline`; `null`, если ноды нет в реестре):
  `online` без свежего heartbeat отдаётся как `offline`, поэтому выключенная ВМ не выглядит
  включённой.
- `reloadSeconds` — через сколько секунд после сохранения Caddy перечитает конфиг
  (таймер `webnestdev-caddy-reload` проверяет map-файл раз в 30 с).

Выбор ноды (или выключение) — один запрос; `confirm: true` обязателен, чтобы случайный клик не
перенаправил весь API панели:

```bash
curl -s -X PUT -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"target":"node-1","confirm":true}' \
  'https://nestdev.ru/api/admin/nodes/panel-api-route'
# → тот же JSON с "saved": true

curl -s -X PUT -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"target":null,"confirm":true}' \
  'https://nestdev.ru/api/admin/nodes/panel-api-route'
# → маршрут выключен: каждая нода отвечает своим API
```

Ответ содержит `warning`, если выбранная нода сейчас `offline` (Caddy будет отвечать
локальным API, пока она не поднимется) или `draining` (API она обслуживает, но новые
проекты туда не размещаются). Ошибки: `400 BAD_REQUEST` (нет `confirm` или `target` не
строка/null), `400 UNKNOWN_TARGET` (нода не найдена или у неё нет приватного адреса API),
`502 CADDY_MAP_FAILED` (не удалось записать map-файл Caddy), `500 SAVE_FAILED` (не удалось
сохранить выбор — прежний map возвращается). Каждый выбор пишется в журнал аудита
(`node.panel_api_route`, `from` → `to`).

Как это работает: выбор сохраняется в общем хранилище платформы (`PANEL_API_ROUTE`), API
пишет map-файл `panel-api.map` в `CUSTOM_DOMAINS_CADDY_DIR` (общий Gluster-каталог),
таймер `webnestdev-caddy-reload` перечитывает Caddy на нодах в пределах ~30 с. Caddyfile
импортирует `panel-api.map` в блоке панели: для каждой ноды свой статический `handle` с
активным health-check `/api/ready` и локальным API вторым upstream (`lb_policy first`,
`lb_try_duration 3s`). Если выбранная нода упала, запросы сами уходят на локальный API этой
ноды; когда она снова жива — возвращаются на неё за пару проверок (проверено на стенде).
Пока выбора нет, работает прежняя `PANEL_API_VIA_NODE1=1`; сохранённый выбор её перекрывает.
Новая нода с другим приватным IP требует строки `handle` в `deploy/Caddyfile` и порта
`10.0.0.N:8787` в её override.

Экран удалённой админки (тексты):

- Заголовок: «Маршрут API панели».
- Пояснение: «Куда Caddy отправляет запросы панели. Проекты, превью, терминалы и база
  остаются на своих нодах. Если выбранная нода упадёт, запросы сами вернутся на локальный
  API. Изменение применится в течение ~30 секунд.»
- Варианты: `Выключено — каждая нода отвечает своим API` и по строке на ноду из `nodes`
  (локальная помечается «эта нода»; для неё `upstream` — её API).
- Кнопка: «Сохранить», подтверждение: «Перевести API панели на node-1?» / «Выключить
  маршрут API панели?». После сохранения показать `warning`, если он есть, и обновить
  экран из ответа.

### 7.12. Главный AI-провайдер

Код: `server/src/routes/admin-ai.ts`. Тесты: `server/src/routes/admin-ai.test.ts`. Управление
идёт только через это API админ-приложения; отдельной веб-админки для этого нет и она не
разрабатывается. Ключ никогда не возвращается в ответе: `keySource` говорит, сохранён ли он на
сервере (`panel` — зашифрованное хранилище платформы, не веб-админка) или взят из окружения.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/ai'
```

```json
{
  "ai": {
    "configured": true,
    "provider": "DeepSeek",
    "providerSource": "panel",
    "baseUrl": "https://api.deepseek.com/v1",
    "model": "deepseek-flash",
    "hasKey": true,
    "keySource": "panel",
    "creditRates": {
      "inputPerMillion": 100,
      "outputPerMillion": 1020,
      "minimumPerRun": 1
    },
    "routing": {
      "mode": "fixed",
      "providers": ["morph/fp8", "open-inference/fp4"],
      "allowFallback": true,
      "fallbackToAuto": false,
      "assumedInputPerOutput": 10
    }
  }
}
```

Переключение — одним запросом; `apiKey` необязателен и при отсутствии сохраняет текущий ключ.
Ответ сразу содержит новое состояние, новые запуски используют его без перезапуска:

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"provider":"OpenRouter","baseUrl":"https://openrouter.ai/api/v1","model":"deepseek/deepseek-chat","apiKey":"sk-or-…","creditRates":{"inputPerMillion":60,"outputPerMillion":600,"minimumPerRun":2}}' \
  'https://nestdev.ru/api/admin/ai'
```

`creditRates` — сколько кредитов списывается за 1 млн входных и выходных токенов плюс минимум за
запуск. Это **не рубли провайдера**: закупочная цена задаётся отдельно в `PLATFORM_AI_MODEL_PRICES`.
Поле необязательное: если его нет, ставки не меняются. Частичный объект меняет только переданные
поля; `creditRates: null` удаляет значения, сохранённые через API, и возвращает ставки из
`PLATFORM_AI_CREDITS_*` или базовые `100 / 1020 / 1`. Ограничения: ставки от 0 до 1 000 000,
минимум — целое от 0 до 10 000; обе ставки не могут быть нулевыми.

`POST /api/admin/ai/test` принимает те же `provider`, `baseUrl`, `model` и необязательный
`apiKey`. Без нового ключа проверка использует сохранённый. Результат: `ok`, `latencyMs`,
`tools` (подтверждён ли вызов инструментов), `text` и `usage`; ключ в ответ не попадает.

### Маршрутизация upstream-провайдеров

У одной модели Polza.ai десятки провайдеров с разной ценой. Без настройки шлюз выбирает сам, и
это не обязательно самый дешёвый. Поле `routing` закрепляет выбор; оно необязательное — без него
работает `auto`, как раньше.

```json
{
  "mode": "fixed",
  "providers": ["morph/fp8", "open-inference/fp4", "deepseek"],
  "allowFallback": true,
  "fallbackToAuto": false,
  "assumedInputPerOutput": 10,
  "maxPrice": { "prompt": 20, "completion": 70 }
}
```

- `mode: "auto"` — поле `provider` в запрос не отправляется, выбирает шлюз.
- `mode: "fixed"` — `providers` задаёт точный порядок. Каждый запрос идёт с
  `provider.only = [текущий]` и `allow_fallbacks: false`; сервер сам переходит к следующему, если
  провайдера нет в каталоге или он отказал до первого байта ответа. Если Morph выключили, он не
  будет выбран, а запрос уйдёт к следующему из списка.
- `mode: "cheapest"` — `providers` работает как белый список (пусто — все провайдеры модели), но
  порядок считается по каталогу. Оценка: `prompt × assumedInputPerOutput + completion`, рубли за
  1M токенов. Провайдеры без `tools`, с дублем имени и `spot`/`flex`/`batch` не выбираются
  автоматически. `maxPrice` ограничивает цену сверху.
- `allowFallback: false` оставляет только первого провайдера. `fallbackToAuto: true` разрешает
  шлюзу выбрать самому, если вся цепочка недоступна; по умолчанию выключено.
- `routing: null` возвращает `auto`; отсутствие поля оставляет настройку без изменений.

Каталог для выбора отдаёт отдельный маршрут:

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  'https://nestdev.ru/api/admin/ai/providers?baseUrl=https%3A%2F%2Fpolza.ai%2Fapi%2Fv1&model=deepseek%2Fdeepseek-v4.1-flash-1017'
```

В ответе: `providers[]` с `promptPerMillion`, `completionPerMillion`, `tools`, `contextLength`,
`ambiguous`, `eligible`, `selected` и `estimatedCost`, плюс `recommended` — первый по цене
подходящий провайдер. `refresh=1` обходит пятиминутный кэш; `stale: true` означает, что каталог
временно недоступен и отдана прошлая копия. Для модели каталога Max/Mini можно передать `id=max`
и не дублировать адрес и модель.

**Черновик новой модели.** Пока модель не сохранена, её ключа нет в хранилище: передайте его
заголовком `x-ai-provider-key`, а не в query — query попадает в журнал запросов. Без `id` и без
совпадения адреса и модели с сохранённой главной моделью ответ начинается с `routing.mode: "auto"`;
чужой `fixed` от главной модели к Mini не применяется.

В `routing.providers` можно присылать как точное имя каталога (`sail-research/fp4`), так и
человеческую подпись из интерфейса (`Sail Research`). Сервер приводит подпись к точному имени по
каталогу и отмечает это в логе `[provider] «Sail Research» → sail-research/fp4`; `selected` в
ответе уже посчитан по точным именам. Если у вендора несколько вариантов (`/us`, `:batch`),
подпись без варианта выбирает обычный — `sail-research/fp4`.

`POST /api/admin/ai/test` принимает `routing` в теле; без него для того же `baseUrl` и `model`
используется сохранённая цепочка. `routing: null` в этом запросе проверяет авто-выбор.

Бесплатная модель тарифа «Старт» (`PLATFORM_AI_FREE_*`) этим маршрутом не меняется, а генерация
картинок (`PLATFORM_IMAGE_*`) настраивается отдельно — `GET/POST /api/admin/ai/image`
(раздел 7.12.2).

### 7.12.1. Зрение: отдельная модель для изображений

Код: `server/src/routes/admin-ai.ts` (маршруты `/api/admin/ai/vision*`), логика —
`server/src/provider/vision.ts` и `server/src/agent/attachments.ts`. Тесты:
`server/src/routes/admin-ai-vision.test.ts`, `server/src/agent/attachments.test.ts`,
`server/src/provider/wire-images.test.ts`.

**По умолчанию картинку видит сама главная модель.** Сервер разбирает служебный хвост сообщения
(«Эти файлы уже доступны: …»), загружает вложение — из бакета по публичной ссылке или из
песочницы по пути проекта — и подставляет его в запрос частью сообщения (`image_url` с data-URL).
Отдельного vision-вызова при этом нет, поэтому и нет прежнего отказа «vision-провайдер вернул
пустой ответ». В историю base64 не попадает: в сессии остаётся текст с публичной ссылкой, а байты
живут только в запросе этого запуска. Лимиты: не больше двух картинок и не больше 4 МБ каждая.

**Отдельная модель нужна, когда главная изображения не принимает.** Тогда её описание
вставляется в сообщение текстом и модель работает с описанием. «Не принимает» определяется двумя
способами: настройкой `PLATFORM_VISION_MODE=off` (аварийный выключатель) и фактическим отказом
провайдера — `400` про `image_url` или шаг, вернувший пустой ответ на запрос с картинкой. Вторая
модель запоминается в памяти процесса, и следующие шаги сразу идут через описание. Если отдельная
модель не задана, модель получает честную заметку «изображение недоступно», а не выдумку.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/ai/vision'
```

```json
{ "vision": { "mode": "auto", "dedicated": true, "model": "gpt-4o-mini",
  "baseUrl": "https://vision.example/v1", "provider": "Vision Gateway", "keySet": true } }
```

`POST /api/admin/ai/vision` принимает частичное тело: `mode` (`auto` | `off`), `model`, `baseUrl`,
`provider`, `apiKey`. Пустая строка стирает значение: `{"model": ""}` возвращает поведение по
умолчанию. Пустой `apiKey` означает «оставить сохранённый», поэтому смена модели не требует
повторной вставки секрета. Ключ в ответ не попадает ни в каком виде — только `keySet`.
Хранятся как `PLATFORM_VISION_MODE`, `PLATFORM_VISION_MODEL`, `PLATFORM_VISION_BASE_URL`,
`PLATFORM_VISION_API_KEY`, `PLATFORM_VISION_PROVIDER`; без своего адреса и ключа берутся
`PLATFORM_AI_BASE_URL` и `PLATFORM_AI_API_KEY`.

`POST /api/admin/ai/vision/test` проверяет черновик настоящей картинкой (1×1 PNG) и возвращает
`{ ok, model, provider, latencyMs, preview }` или `{ ok: false, error }`. Пустой текст в ответе —
это вердикт «модель не принимает изображения», а не сбой админки; так неверная модель или ключ
видны до сохранения.

### 7.12.2. Генерация изображений

Код: `server/src/routes/admin-ai-image.ts`, логика — `server/src/provider/image-generation.ts`.
Тесты: `server/src/routes/admin-ai-image.test.ts`, `server/src/provider/image-generation.test.ts`.
Это отдельный сервис от главной модели и зрения: агент рисует картинку через `image.generate`,
а разговор по-прежнему идёт через `PLATFORM_AI_*`.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/ai/image'
```

```json
{
  "image": {
    "configured": true,
    "baseUrl": "https://images.example/v1",
    "model": "image-model-1",
    "provider": "Image Gateway",
    "apiStyle": "openai",
    "hasKey": true,
    "keyCount": 1,
    "keySource": "panel",
    "sources": { "baseUrl": "panel", "model": "panel", "provider": "panel" },
    "missing": []
  }
}
```

`POST /api/admin/ai/image` принимает частичное тело:

```json
{
  "baseUrl": "https://images.example/v1",
  "model": "image-model-1",
  "provider": "Image Gateway",
  "apiKey": "…"
}
```

- `baseUrl` — адрес OpenAI-совместимого сервиса (с `/v1`, сервер допишет
  `/images/generations`) или Cloudflare Workers AI (`…/ai/run`, модель допишется к адресу).
  Пустая строка удаляет значение из панели и возвращает чтение из окружения.
- `model` — имя модели; `provider` — необязательная подпись сервиса в логах. Пустая строка
  сбрасывает значение к окружению или значению по умолчанию.
- `apiKey` — токен сервиса. Непустое значение сохраняется как `PLATFORM_IMAGE_KEY_1`; пустое или
  отсутствующее поле оставляет текущий ключ. Резервные ключи 2–3 по-прежнему задаются в панели
  или окружении и в ответе только учитываются счётчиком.
- `clearKeys: true` удаляет все сохранённые в панели ключи 1–3 и возвращает чтение из окружения.
  Одновременно передать новый ключ и `clearKeys` нельзя — это `400`.
- `fallback` — резервный сервис изображений (например, второй аккаунт Cloudflare Workers AI),
  объект `{baseUrl, model, provider, apiKey, clearKeys}`. Основная модель может быть бесплатной и
  иногда не отвечать: когда она отказала целиком, сервер рисует картинку резервом, а пользователь
  платит те же 10 кредитов — модель цену не меняет. Ошибка запроса основной модели (400/404/422)
  резерв не вызывает. `fallback: null` очищает резерв целиком. В ответе `fallback` — короткий
  блок `{baseUrl, model, provider, hasKey, keyCount, keySource}` или `null`, если не заданы ни
  адрес, ни модель резерва; `provider` по умолчанию — «резервный сервис изображений».
  Одновременно передать `fallback.apiKey` и `fallback.clearKeys: true` нельзя — это `400`.
  В журнале `platform.image.updated` есть `fallbackSaved`, `fallbackCleared`, `fallbackModel` и
  `fallbackProvider`.

Ответ на сохранение: `{ saved: true, image: … }` с новым состоянием. Значение ключа не
возвращается ни в каком виде — только `hasKey`, `keyCount`, `keySource` и `sources`. Действие
пишет событие `platform.image.updated` в журнал безопасности.

### 7.12.3. Генерация видео

Код: `server/src/routes/admin-ai-video.ts`, логика — `server/src/provider/video-generation.ts`.
Тесты: `server/src/routes/admin-ai-video.test.ts`, `server/src/provider/video-generation.test.ts`.
Это отдельный сервис от картинок и главной модели: агент делает ролик через `video.generate`, а
разговор и картинки по-прежнему идут через `PLATFORM_AI_*` и `PLATFORM_IMAGE_*`.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/ai/video'
```

```json
{
  "video": {
    "configured": true,
    "baseUrl": "https://video.example/v1",
    "model": "video-model-1",
    "provider": "Video Gateway",
    "apiStyle": "openai",
    "hasKey": true,
    "keyCount": 1,
    "keySource": "panel",
    "sources": { "baseUrl": "panel", "model": "panel", "provider": "panel" },
    "missing": []
  }
}
```

`POST /api/admin/ai/video` принимает то же частичное тело, что и картинки:

```json
{
  "baseUrl": "https://video.example/v1",
  "model": "video-model-1",
  "provider": "Video Gateway",
  "apiKey": "…"
}
```

- `baseUrl` — адрес OpenAI-совместимого сервиса (с `/v1`, сервер допишет `/videos/generations`)
  или шлюза вида `…/ai/run`, где модель дописывается к адресу. Пустая строка удаляет значение.
- `apiKey` — токен сервиса (`PLATFORM_VIDEO_KEY_1`); пустое поле оставляет текущий ключ.
- `clearKeys: true` удаляет сохранённые ключи 1–3; одновременно с новым ключом это `400`.
- `creditsPerSecond` — сколько кредитов списывается за секунду ролика. По умолчанию 26
  (себестоимость рабочей модели 5,2 ₽/с; пятисекундный ролик — 130 кредитов). Одна ставка на все
  видео-модели: `model` её не меняет. `0` возвращает значение по умолчанию. В ответе
  `video.creditsPerSecond` — текущая действующая ставка.

Ответ: `{ saved: true, video: … }`. Ключ не возвращается — только `hasKey`, `keyCount`,
`keySource`. Действие пишет `platform.video.updated` в журнал безопасности.

#### Список моделей для выбора

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{}' https://nestdev.ru/api/admin/ai/video/models
```

Тело — необязательный черновик формы: `{ "baseUrl": "https://polza.ai/api/v1", "apiKey": "…" }`.
Без полей берутся сохранённые адрес и ключ, поэтому форма админки работает в два шага: вставить
токен, нажать «обновить список», выбрать модель.

```json
{
  "baseUrl": "https://polza.ai/api/v1",
  "source": "mixed",
  "warning": null,
  "models": [
    { "id": "grok-imagine-video-1-5", "name": "Grok Imagine Video 1.5", "pricePerSecond": 1.62, "recommendedCreditsPerSecond": 9, "source": "known" },
    { "id": "bytedance/seedance-2-mini", "name": "Seedance 2 Mini", "pricePerSecond": 2.56, "recommendedCreditsPerSecond": 13, "source": "catalog" }
  ]
}
```

- Список берётся у самого сервиса (`GET …/models`; у Polza — с `?type=video`), только модели с
  видео-модальностью; дешёвые сверху. `recommendedCreditsPerSecond` — ставка, при которой ролик не
  идёт в убыток (цена ÷ 0,198 ₽), её и надо ставить в `creditsPerSecond`.
- Если каталог не ответил, ответил не JSON или не пометил видео-модели, в `warning` будет причина,
  а в `models` — известные модели Polza с ценами на 29.11.2026 (`source: "known"`). Пустого
  списка не бывает: ID всегда можно вписать вручную.
- Локальные и приватные адреса запрещены, запрос идёт только по https и с таймаутом 10 секунд.
- Асинхронные сервисы поддержаны: адрес polza.ai (`…/api/v1`) распознаётся как Media API — задача
  ставится через `POST …/media` и ждётся опросом до трёх минут.

### 7.12.4. Бесплатная модель тарифа «Старт»

Код: `server/src/routes/admin-ai-free.ts`, логика — `server/src/provider/free-model.ts`.
Тесты: `server/src/routes/admin-ai-free.test.ts`.

Это отдельный экран админки и отдельные переменные `PLATFORM_AI_FREE_*`: он не меняет главную
модель платформы (`PLATFORM_AI_*`). Резервом служит сама главная модель, поэтому отказ всех
бесплатных ключей не оставляет пользователя без ответа.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/ai/free'
```

```json
{
  "free": {
    "configured": true,
    "baseUrl": "https://apihub.agnes-ai.com/v1",
    "model": "agnes-3.0-flash",
    "provider": "Agnes AI",
    "hasKey": true,
    "keyCount": 3,
    "keySource": "panel",
    "sources": { "baseUrl": "panel", "model": "panel", "provider": "panel" },
    "missing": [],
    "fallback": { "configured": true, "provider": "Polza.ai", "model": "deepseek/deepseek-v4.1-flash-1017" }
  }
}
```

`POST /api/admin/ai/free` принимает частичное тело:

```json
{
  "baseUrl": "https://apihub.agnes-ai.com/v1",
  "model": "agnes-3.0-flash",
  "provider": "Agnes AI",
  "apiKey": "…",
  "keys": ["…", "…", "…"],
  "clearKeys": false
}
```

- `baseUrl`, `model`, `provider` — адрес, модель и подпись провайдера. Пустая строка удаляет
  значение из панели и возвращает чтение из окружения.
- `apiKey` — заменяет первый ключ. Пустое или отсутствующее поле оставляет сохранённый ключ.
- `keys` — полный набор ключей 1–3: пустая строка на месте ключа очищает его. Одновременно
  `apiKey` и `keys` не передаются.
- `clearKeys: true` удаляет все три ключа и возвращает чтение из окружения. Вместе с новым
  ключом это `400`.

Ответ на сохранение: `{ saved: true, free: … }` с новым состоянием. Значение ключа не
возвращается ни в каком виде — только `hasKey`, `keyCount`, `keySource` и `sources`. Действие
пишет событие `platform.keys.updated` с `free: true` в журнал безопасности.

`POST /api/admin/ai/free/test` проверяет связь и вызов инструментов до сохранения:

```json
{ "baseUrl": "https://apihub.agnes-ai.com/v1", "model": "agnes-3.0-flash", "apiKey": "…" }
```

Без полей берутся сохранённые адрес, модель и первый ключ, поэтому форму можно проверить, не
вставляя секрет заново. Ответ — тот же, что у `/api/admin/ai/test`.

### 7.13. Дополнительные модели платформы (Max и Mini)

Код: `server/src/routes/admin-ai-models.ts`, хранилище — `server/src/platform/platform-models.ts`.
Тесты: `server/src/routes/admin-ai-models.test.ts`, `server/src/platform/platform-models.test.ts`.
Управление идёт только через это API: веб-админка не нужна, мобильное приложение использует тот
же `Authorization: Bearer`, что и остальные маршруты `/api/admin/*`.

Главная модель (`NestDev`, `PLATFORM_AI_*`) остаётся в разделе 7.12 и работает по умолчанию.
Здесь — дополнительные модели, которые пользователь видит на платном тарифе: `NestDev Max`,
`NestDev Mini` или любые другие OpenAI-совместимые точки входа. Ключи шифруются на диске и
никогда не возвращаются даже замаскированными; в ответе только `hasKey`.

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/ai/models'
```

```json
{
  "models": [
    {
      "id": "max",
      "name": "NestDev Max",
      "description": "Для сложных задач",
      "provider": "DeepSeek",
      "baseUrl": "https://api.deepseek.com/v1",
      "model": "deepseek-v4-pro",
      "plans": ["pro", "team"],
      "enabled": true,
      "contextTokens": 180000,
      "creditRates": { "inputPerMillion": 250, "outputPerMillion": 2550, "minimumPerRun": 2 },
      "routing": {
        "mode": "fixed",
        "providers": ["morph/fp8", "open-inference/fp4"],
        "allowFallback": true,
        "fallbackToAuto": false,
        "assumedInputPerOutput": 10
      },
      "hasKey": true,
      "createdAt": "2026-11-01T10:00:00.000Z",
      "updatedAt": "2026-11-01T10:00:00.000Z",
      "reasoning": { "enabled": true, "effort": "medium", "status": "unknown", "checkedAt": null }
    }
  ]
}
```

Добавить Max одним запросом (повторный `PUT` обновляет запись; пустой `apiKey` сохраняет прежний):

```bash
curl -s -X PUT -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "name":"NestDev Max",
    "description":"Для сложных задач",
    "provider":"DeepSeek",
    "baseUrl":"https://api.deepseek.com/v1",
    "model":"deepseek-v4-pro",
    "apiKey":"sk-…",
    "plans":["pro","team"],
    "contextTokens":180000,
    "creditRates":{"inputPerMillion":250,"outputPerMillion":2550,"minimumPerRun":2},
    "routing":{"mode":"fixed","providers":["morph/fp8","open-inference/fp4"]}
  }' \
  'https://nestdev.ru/api/admin/ai/models/max'
```

`id` — 2–32 символа: латиница в нижнем регистре, цифры и дефис. Заняты `nestdev`,
`nestdev-air`, `air` и `free`. Обычные id: `max` и `mini`; для них `name` и `description`
подставляются автоматически, а `provider` по умолчанию `OpenAI-compatible`. Обязательны только
`baseUrl`, `model` и (для рабочей модели) `apiKey`. `plans` — только `pro` и `team`; по умолчанию
обе. `enabled: false` скрывает модель из выбора, не удаляя её. `contextTokens` — бюджет промпта
для этой модели; пусто — общий бюджет платного тарифа. `clearKey: true` удаляет ключ (например,
перед сменой провайдера). `routing` — та же маршрутизация upstream-провайдеров, что у главной
модели (раздел 7.12): `fixed` с порядком, `cheapest` по каталогу, `auto` по умолчанию;
`routing: null` возвращает `auto`. Если Morph отключат, сервер пропустит его по каталогу и
перейдёт к следующему из списка, а не уйдёт молча к дорогому провайдеру.

**Кредиты.** `creditRates` — сколько кредитов стоит 1 млн входных и выходных токенов этой модели
плюс минимум за запуск. Для `max` стартовые ставки `500 / 5100 / 2`, для `mini` — `50 / 510 / 1`,
для остальных id — базовые `100 / 1020 / 1`. Поля можно присылать частично: `PATCH
{"creditRates":{"outputPerMillion":3000}}` не меняет вход и минимум. `creditRates: null`
возвращает стартовые ставки модели. Формула списания и ограничения — в `docs/PLANS_AND_LIMITS.md`;
для основной модели те же ставки читаются из `PLATFORM_AI_CREDITS_*` и меняются через
`POST /api/admin/ai` (раздел 7.12).

Если провайдер даёт цену в долларах за 1M токенов, пересчитайте её в кредиты по своей базовой
ставке. Например, при базе 100 кредитов за 1M входа и 1020 за 1M выхода множитель `×5` означает
`500 / 5100`. Не ставьте Max с ценой Claude за `×5`, если себестоимость выше: кредиты должны
отражать реальную цену, иначе дорогая модель съест маржу тарифа.

Проверка — настоящий вызов с инструментом. Без `apiKey` берётся сохранённый ключ:

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"id":"max"}' 'https://nestdev.ru/api/admin/ai/models/test'
```

Ответ: `ok`, `latencyMs`, `tools` (подтверждён ли вызов инструментов), `text`, `usage` и
`reasoning`; ключ не возвращается. Проверка использует сохранённый `routing` модели; можно
передать свой `routing` в теле, а `routing: null` проверяет авто-выбор. Удаление —
`DELETE /api/admin/ai/models/max`.

Выбор модели пользователем проверяется на сервере: клиент присылает `model` (`nestdev`,
`nestdev-air` или id из этого каталога), а `agent-ws` и рантайм сверяют его с тарифом. Подставить
имя upstream-модели в обход каталога нельзя. Бесплатный тариф видит `NestDev Air` и закрытые
Max/Mini как апселл; платный — основную модель и все включённые дополнительные.

### 7.14. Передача проектов другому аккаунту

Аварийное действие: человек потерял доступ к старому входу, а проекты нужны на новом. Удалять
и создавать заново нельзя — в проектах остались диалоги, секреты, репозиторий и опубликованный
сайт. Маршрут меняет владельца, а не содержимое.

| Метод и путь | Тело | Что меняется |
|---|---|---|
| `POST /api/admin/users/:id/projects/transfer` | `{confirm: true, toUserId, projectIds?}` | владелец проектов, их сайтов, релизов, размеров и холодных архивов |

`id` в пути — **источник**, `toUserId` — получатель. Список проектов источника для выбора
отдаёт `GET /api/admin/users/:id` (раздел 7.1), а `toUserId` находится через
`GET /api/admin/users?search=…` (раздел 7.1). Если `projectIds` не передан, переносятся все
проекты источника; если передан — ровно перечисленные. Массив ограничен 500 id, пустой массив
отвергается (`400`). Чужой или несуществующий id отменяет весь запрос (`404`,
`code: "PROJECT_NOT_FOUND"`), а не пропускается молча.

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"confirm":true,"toUserId":"<id нового аккаунта>"}' \
  'https://nestdev.ru/api/admin/users/<id старого аккаунта>/projects/transfer'
```

```json
{
  "ok": true,
  "from": { "id": "…", "email": "old@example.test" },
  "to": { "id": "…", "email": "new@example.test" },
  "transferred": [
    { "id": "…", "name": "Магазин цветов" },
    { "id": "…", "name": "Лендинг" }
  ],
  "counts": { "from": 0, "to": 3 }
}
```

`counts` — число проектов у каждого аккаунта **после** переноса: по нему админка подтверждает,
что источник действительно опустел, а получатель получил ровно столько, сколько ожидалось.

Что переезжает вместе с проектом:

- `projects.user_id` — сам проект; `sites.user_id` и `site_releases.user_id` — опубликованный
  сайт и все его релизы, адрес сайта не меняется;
- `project_sizes.user_id`, а `user_storage` обоих аккаунтов пересчитывается из проектов;
- `project_archives.user_id` — отметка холодного яруса; ключ объекта в бакете остаётся прежним,
  поэтому архив не скачивается и не загружается заново;
- `project_counters` обоих аккаунтов пересчитываются по таблице проектов.

Что остаётся у источника намеренно: тариф и подписка, платежи, купленные кредиты, расход по
моделям, подключения GitHub/GitLab/облаков/доменов и настройки аккаунта. Это свойства человека,
а не проекта; тихая передача подписки или чужого GitHub-доступа была бы подарком за счёт
платформы.

Файлы песочницы, диалоги, провайдеры и секреты проекта отдельно не обновляются: они привязаны к
`projectId`, а не к `userId`, поэтому после смены владельца новый аккаунт видит их сразу.

Ошибки:

| Код | `code` | Когда |
|---|---|---|
| `400` | `SAME_USER` / схема | получатель совпадает с источником; нет `confirm`; лишнее поле |
| `404` | `USER_NOT_FOUND` | нет источника в пути или получателя в теле |
| `404` | `PROJECT_NOT_FOUND` | хотя бы один id не принадлежит источнику |
| `409` | `NO_PROJECTS` | у источника нет проектов |
| `409` | `PROJECT_BUSY` | агент ещё работает над проектом; в `projects` — какие именно |
| `409` | `PROJECT_CHANGED` | проект удалили между чтением списка и записью; повторите запрос |

В PostgreSQL смена владельца проекта, сайта, релизов, размера и архива идёт одной транзакцией.
Поэтому `PROJECT_CHANGED` откатывает весь перенос, а не оставляет половину проектов у старого
аккаунта. Успешное действие пишет событие `projects.transferred` в журнал безопасности с id
администратора, обоими аккаунтами и числом перенесённых записей (раздел 9).

Ограничения тарифа получателя при переносе не проверяются: это восстановление доступа, а не
создание новых проектов. Если у получателя после переноса окажется больше проектов, чем даёт
его тариф, уже существующие проекты продолжат работать, но создание следующего упрётся в лимит.
Об этом стоит предупредить человека до переноса.

### 7.14.1. Удаление аккаунта и массовый перенос проектов на узел

Код: `server/src/routes/admin-user-deletion.ts`, `server/src/routes/admin-user-node.ts`, логика —
`server/src/account/user-deletion.ts`, `server/src/account/project-transfer.ts`. Тесты:
`server/src/routes/admin-user-lifecycle.test.ts`.

| Метод и путь | Тело | Что делает |
|---|---|---|
| `GET /api/admin/users/:id/deletion-preview` | — | только чтение: что удалится и что мешает |
| `POST /api/admin/users/:id/delete` | `{confirm: true, mode, reason?, transferProjectsToUserId?}` | удаляет вход или вход вместе с данными |
| `POST /api/admin/users/:id/projects/node` | `{confirm: true, node, projectIds: [...]}` | переносит закрепления проектов на узел |

Предпросмотр отдаёт `user`, `counts` (`projects`, `sites`, `releases`, `domains`, `sessions`,
`files`, `storageBytes`), `active` (`runs`, `previews`), `blockers` (`code` + `message`) и
`canDelete`. Счётчики читаются из хранилищ, а не пишутся нулями; файлы проекта считаются
ограниченным обходом без `node_modules`, `.git` и каталогов сборки. Домены входят в `counts`,
хотя не удаляются: они отвязываются от сайтов, а запись в регистраторе остаётся у владельца.
Аудит предпросмотр не пишет.

Режимы удаления:

- `account` — удаляются вход, профиль, сессии и одноразовые ссылки; проекты, сайты и файлы
  остаются, а владелец меняется на константу `platform` (`account/platform-owner.ts`). Если в
  теле передан `transferProjectsToUserId`, проекты уходят этому аккаунту, а не платформе.
- `account_and_data` — каскадом удаляются проекты с диалогами, провайдерами, секретами, сайтами,
  релизами и файлами песочниц; холодные архивы и медиа убирает фоновое задание `account.delete`,
  поэтому ответ содержит `jobId` и `queued: true`. Платежи и журналы сохраняются.

Ошибки:

| Код | `code` | Когда |
|---|---|---|
| `400` | `CONFIRM_REQUIRED` | нет `confirm: true`, `mode` или лишнее поле |
| `403` | `SELF_DELETE_FORBIDDEN` | попытка удалить собственную админ-сессию |
| `404` | `USER_NOT_FOUND` | аккаунта нет (повторное удаление тоже сюда) |
| `404` | `TRANSFER_TARGET_NOT_FOUND` | получатель проектов не найден |
| `409` | `USER_BUSY` | активная работа; в `blockers` — `ACTIVE_RUNS`, `ACTIVE_PREVIEWS`, `ACTIVE_JOBS` |
| `400` | `SAME_USER` | получатель проектов совпадает с удаляемым аккаунтом |

Перенос на узел проверяет узел до первого изменения (`NODE_NOT_FOUND`, `NODE_NOT_ONLINE`,
`NODE_STALE` — все ответы 409/404 и ни один проект не двигается). Чужой проект в списке даёт
`403 PROJECT_NOT_OWNED`, несуществующий — `400 PROJECT_NOT_FOUND` с перечнем. Проект с живым
предпросмотром, идущим прогоном или командой песочницы попадает в `failed` с причиной, остальные
переезжают одной транзакцией (`reassignProjectNodesAtomic`); при изменении списка между чтением
и записью — `409 PROJECT_CHANGED`. Успешная операция пишет одно событие `user.projects.node`,
удаление аккаунта — одно событие `user.deleted` (раздел 9).

### 7.15. Интернет-поиск агента

Код: `server/src/routes/admin-search.ts`, состояние — `server/src/web/search-settings.ts`,
выбор провайдера — `server/src/web/search.ts`. Тесты: `server/src/routes/admin-search.test.ts`,
`server/src/web/search.test.ts`.

| Тариф | Цепочка по умолчанию | Что нужно |
|---|---|---|
| `free` | DuckDuckGo | ничего, ключ не требуется |
| `pro`, `team` | Yandex Search API (если задан ключ и каталог) → Tavily → DuckDuckGo | `YANDEX_SEARCH_API_KEY` + каталог, `TAVILY_API_KEY` как резерв |

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/search'
```

```json
{
  "search": {
    "provider": "auto",
    "providerSource": "panel",
    "yandex": {
      "configured": true,
      "hasKey": true,
      "keySource": "panel",
      "folderId": "b1g…",
      "folderSource": "panel",
      "folderVariable": "YANDEX_SEARCH_FOLDER_ID"
    },
    "tavily": { "configured": true, "hasKey": true, "keySource": "panel" },
    "duckduckgo": { "configured": true, "requiresKey": false },
    "chains": {
      "free": ["duckduckgo"],
      "paid": ["yandex", "tavily", "duckduckgo"]
    },
    "note": null
  }
}
```

`POST /api/admin/search` принимает частичное тело:

```json
{
  "provider": "auto",
  "yandexApiKey": "…",
  "yandexFolderId": "b1g…",
  "tavilyApiKey": "…"
}
```

- `provider` — `auto` (по тарифу), `duckduckgo`, `yandex` или `tavily`. `auto` и пустая строка
  возвращают выбор по тарифу и наличию ключей.
- `yandexApiKey` и `tavilyApiKey` — ключи провайдеров. Пустое или отсутствующее поле сохраняет
  текущий ключ; для удаления есть явные `clearYandexKey` и `clearTavilyKey`.
- `yandexFolderId` — каталог Yandex Cloud. Пустая строка или `clearYandexFolderId: true`
  удаляют значение из панели; если задан `YANDEX_FOLDER_ID`, он продолжит использоваться как
  резерв.

Ответ: `{ saved: true, search: … }`. Значения ключей не возвращаются — только `hasKey`,
`keySource` и рассчитанные цепочки `chains`. `chains.paid` показывает, что реально произойдёт на
платном тарифе сейчас: провайдер без ключа в цепочку не попадает. Если ключа Yandex нет, эта
цепочка начинается с `tavily`, даже когда `YANDEX_FOLDER_ID` задан.

`WEB_SEARCH_PROVIDER` — единственное переопределение провайдера, и оно действует только на
платных тарифах. Бесплатный тариф всегда получает `["duckduckgo"]`, даже если на сервере
выбран Yandex. После сохранения новые запросы используют настройку без перезапуска сервера.
Действие пишет событие `platform.search.updated` в журнал безопасности.

### 7.16. Облако МТС: машины, диски, адреса и бакеты

Код: `server/src/routes/admin-cloud.ts`. Тесты: `server/src/routes/admin-cloud.test.ts`.
Маршрут только читает, требует `Bearer` админа и ставит `cache-control: no-store`; снимок MWS
кэшируется на 20 секунд, чтобы открытие экрана не превращалось в три запроса к облаку.

| Маршрут | Что отдаёт |
|---|---|
| `GET /api/admin/cloud/overview` | `configured`, `project`, `machines`, `disks`, `addresses`, `buckets`, `totals`, `unavailable` |

Ключ сервисного аккаунта и HMAC-ключи остаются на сервере: маршрут не возвращает ни IAM-токен,
ни `Access key`/`Secret key`. Машины, диски и внешние адреса читаются из MWS Compute и VPC.
Бакеты — через S3 `ListBuckets` ключами `PLATFORM_S3_*`; отдельного REST-метода списка бакетов
у MWS нет. Если S3-ключи не настроены, остальные секции всё равно приходят, а в `unavailable`
появляется причина `cloud.buckets`.

```json
{
  "configured": true,
  "project": "project-pimashin2015",
  "machines": [
    {
      "id": "webnestdev",
      "name": "webnestdev",
      "zone": "ru-central1-b",
      "power": "ON",
      "state": "OK",
      "vmType": "base-2-4",
      "vcpu": 2,
      "ramMb": 4096,
      "disks": [{ "id": "webnestdev-mzayotc0", "sizeBytes": 53687091200, "type": "nbs-pl2", "boot": true, "iops": 2200 }],
      "addresses": [{ "internalIp": "10.0.0.4", "externalIp": "2.59.83.250", "externalRef": "projects/project-pimashin2015/externalAddresses/ea-webnestdev-admin" }]
    }
  ],
  "disks": [{ "id": "webnestdev-mzayotc0", "sizeBytes": 53687091200, "type": "nbs-pl2", "iops": 2200, "attachedTo": [{ "id": "webnestdev", "name": "webnestdev" }] }],
  "addresses": [{ "id": "ea-webnestdev", "ipAddress": "178.236.27.102", "active": true, "attachedTo": "nlb/projects/project-pimashin2015/networks/webnestdev-net/nlbs/webnestdev-nlb-main" }],
  "buckets": [{ "name": "webnest", "configured": true }],
  "totals": { "machines": 2, "runningMachines": 1, "disks": 2, "diskBytes": 75161927680, "addresses": 2, "activeAddresses": 2, "buckets": 1 },
  "unavailable": []
}
```

Если MWS не настроен, ответ приходит `200` с `configured: false`, пустыми массивами и причиной
в `unavailable`: экран показывает «облако не подключено», а не ошибку сети. Если не прочитана
одна секция, её массив пустой, соответствующая сумма в `totals` равна `null`, а причина лежит в
`unavailable` (`cloud.machines`, `cloud.disks`, `cloud.addresses`, `cloud.buckets`). Ноль в
`totals` означает, что секция прочитана и ресурсов действительно нет.

Проверка после выкатки:

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://panel.example.com/api/admin/cloud/overview'
```

Ожидаемо: `configured: true`, проект из ключа, ненулевые `totals.machines`; при настроенных
`PLATFORM_S3_*` — непустой `buckets`. Если `buckets` пуст, а в `unavailable` есть
`cloud.buckets`, проверять нужно HMAC-ключ и роль `storage.bucket.editor`, а не Compute.

## 8. Обращения поддержки

Создание обращения по ключу невозможно: его пишет только вошедший пользователь из кнопки
«Поддержка». Админка читает обращения и получает подробную карточку автора.

| Метод и путь | Что отдаёт |
|---|---|
| `GET /api/support/tickets?limit=50` | список обращений без картинок, с профилем автора |
| `GET /api/support/tickets/<id>` | одно обращение, живая карточка автора и его прошлые обращения |
| `GET /api/support/tickets/<id>/screenshot` | скриншот обращения |
| `POST /api/support/tickets/<id>/reply` | ответ человеку письмом от имени платформы (раздел 8.3) |
| `PATCH /api/support/tickets/<id>/status` | статус обращения: `open` / `in_progress` / `closed` (раздел 8.4) |

### 8.1. Что уже есть в каждом обращении

- `reporter` — снимок аккаунта **на момент отправки**: `name`, `contactEmail`, `phone`,
  `signIn` (`password` / `phone` / `yandex`), `plan`, `planName`, `accountCreatedAt`,
  `projects` (число проектов) и `lastActiveAt`. Снимок не меняется задним числом: по нему видно,
  кем человек был тогда, даже если тариф или профиль уже другие.
- `ip` — адрес, с которого отправлено обращение; `userAgent`, `page`, `projectId`, `context` —
  как и раньше, помогают воспроизвести проблему.
- `email` — адрес обращения, `emailKind` — `real` (логин и есть почта) или `internal`
  (служебный идентификатор платформы, например `yandex-2260862792@yandex-id.webnestdev.local`),
  `contactEmail` — адрес, который человек указал в самой форме обращения. У новых обращений это
  поле самого тикета, у старых его может не быть — тогда рядом стоит `reporter.contactEmail`.
  Поля стоят рядом с `email` и в списке, и в карточке: по `emailKind` админка решает, активна ли
  кнопка «Написать автору», а письмо при необходимости отправляется на `contactEmail`. Если в
  профиле почты не было, адрес из формы сохраняется в профиль — следующее обращение подставит
  его само; ошибка этой записи не отменяет уже сохранённое обращение.
- `messages` — переписка обращения: `author` (`admin` / `user`), `authorName` (почта того, кто
  ответил), `subject`, `body`, `to` (куда ушло письмо), `status` (`sent` / `failed`), `error`,
  `messageId`, `createdAt`. Пустой массив означает «ответов не было», а не «поле не пришло»: поле
  есть и в списке, и в карточке. Неудачная отправка остаётся в переписке с причиной отказа.
- У обращений, созданных до появления снимка, `reporter` дополняется при чтении списка. Если
  аккаунт уже удалён, остаются поля самого тикета.

### 8.2. Карточка обращения

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  'https://nestdev.ru/api/support/tickets/<id>'
```

```json
{
  "ticket": { "id": "…", "category": "bug", "severity": 8, "reporter": { "…": "…" } },
  "user": {
    "id": "…",
    "email": "client@example.com",
    "name": "Иван Петров",
    "contactEmail": "ivan@example.com",
    "phone": "+7 999 123-45-67",
    "signIn": ["phone", "password"],
    "plan": "pro",
    "planName": "Плюс",
    "accountCreatedAt": "2026-01-02T03:04:05.000Z",
    "projects": 3,
    "lastActiveAt": "2026-10-26T09:30:00.000Z",
    "yandexLogin": null,
    "subscription": { "plan": "pro", "status": "active", "renewsAt": "2026-11-26T…", "autoRenew": true },
    "recentProjects": [{ "id": "…", "name": "Магазин", "updatedAt": "2026-10-26T…" }],
    "usage": { "date": "2026-10-26", "agentRuns": 2, "browserChecks": 0, "webSearches": 1 },
    "tokens": { "month": "2026-10", "used": 125000, "limit": 50000000, "remaining": 49875000 }
  },
  "history": { "total": 2, "tickets": [{ "…": "…" }] }
}
```

`user` — состояние на момент чтения, а не на момент отправки. `null` означает, что аккаунт
удалён или карточка не собралась; само обращение при этом отдаётся полностью. `history` — до 20
последних обращений того же аккаунта (включая текущее): повторные жалобы видно сразу, без
отдельного запроса. Пароля, хешей, секретов и API-ключей в карточке нет; `tokens` — только
расход модели за месяц.

Дверь одна — **сессия админ-приложения**: `Authorization: Bearer <token из
/api/admin/2fa/verify>`. Срок, бездействие и отзыв работают так же, как в остальной админке.
Cookie панели здесь намеренно не принимается — только заголовок, поэтому CSRF-барьер не
ослабляется.

Отдельного общего ключа чтения нет: статический секрет без срока и привязки к устройству не
давал ничего сверх админ-сессии, а утечка открывала все обращения до ручной смены ключа. Если
появится неинтерактивный клиент, ему нужны именные токены (хеш, срок, `lastUsedAt`, отзыв по
одному), а не ещё один общий ключ.

```bash
TOKEN=…  # токен администратора
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/support/tickets?limit=3'
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/support/tickets/<id>'
```

Без сессии любой маршрут отвечает `401`, вошедшему не-администратору — `403`; отказ пишется в лог
строкой `support read refused` с признаком `adminToken` (`not-a-session` или `absent`).

### 8.3. Ответ человеку письмом

Ответ отправляется письмом от имени платформы через тот же транспорт, что у рассылки (REST v2
Postbox): те же `POSTBOX_SENDER`, `POSTBOX_KEY_ID` / `POSTBOX_SECRET` (или ключ сервисного
аккаунта) и тот же `PLATFORM_URL`. Второй раз настраивать нечего.

**Дверь та же.** Ответить можно только сессией админ-приложения
(`Authorization: Bearer <токен /api/admin/2fa/verify>`). Создать обращение может только
пользовательская сессия — это разные полномочия, и чтение не даёт права писать людям.

```bash
TOKEN=…  # токен администратора
curl -s -X POST https://nestdev.ru/api/support/tickets/<id>/reply \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"body":"Здравствуйте! Проверка ответа из админки."}'
# → {"ok":true,"to":"chelovek@example.ru","messageId":"…","sentAt":"…"}
```

Тело: `body` (10–8 000 символов, обязательный) и необязательный `subject`; без `subject` тема —
`Обращение <id>: ошибка|идея`.

| Отказ | Код | Когда |
|---:|---|---|
| `400` | `body_too_short` | текст короче 10 символов |
| `400` | `body_too_long` | текст длиннее 8 000 символов |
| `400` | `contact_email_missing` | у аккаунта нет пригодной почты (только служебный логин) |
| `401` | — | нет сессии админ-приложения |
| `404` | `ticket_not_found` | обращения нет |
| `429` | `quota_exceeded` | выбран суточный предел писем Postbox |
| `502` | `send_failed` | Postbox отказал; причина — в тексте ошибки и в переписке |

Куда уходит письмо: сначала `contactEmail` самого обращения (почта, которую человек ввёл в форме),
потом `reporter.contactEmail` из профиля (у старых обращений — живой профиль), потом `email` логина.
Письмо о новом обращении в поддержку тоже ставит `Reply-To` на почту из формы: ответ на него
уходит автору, а не на служебный логин. Адрес проверяется на сервере теми же
правилами, что и получатели рассылки: служебные зоны (`.local`, `.internal`, `.invalid`, `.test`,
`.example`, `.localhost`, `.lan`, `.home`) и домены без точки отсекаются до отправки — письмо на них
вернулось бы отскоком и съело квоту. Если пригодного адреса нет, маршрут честно отвечает
`contact_email_missing` вместе с логином аккаунта, а не отправляет письмо в никуда.

Две вещи, которых в письме нет: ссылки отписки (ответ на обращение — не рассылка, его ждут) и
любых служебных заголовков. Есть `Reply-To` — адрес из ключа `SUPPORT_REPLY_TO` (по умолчанию
`support@nestdev.ru`): если человек нажмёт «Ответить», письмо придёт в поддержку, а не на адрес
отправителя без ответа.

**Квота общая с рассылкой.** Ответы считаются в тот же суточный предел Postbox (по умолчанию
200 писем за 24 часа), что и рассылка: это квота аккаунта, а не кампании. Иначе рассылка на 200
адресов выбирала бы предел целиком, и следующие ответы людям падали бы с `429` уже на стороне
сервиса. Когда предел выбран, маршрут отвечает `429 quota_exceeded` и говорит, сколько из суток
занято рассылкой; ответ можно отправить, когда окно освободится.

Отправленное (и неудачное) письмо дописывается в переписку обращения — файл
`<id>.messages.jsonl` рядом с самим обращением — и отдаётся полем `messages` в списке и в карточке
(раздел 8.1). События «отправлен ответ» и «ответ не ушёл» идут в журнал безопасности действиями
`support.reply` / `support.reply.failed`: письмо живому человеку от имени платформы должно быть
видно постфактум.

### 8.4. Статус обращения

```bash
curl -s -X PATCH https://nestdev.ru/api/support/tickets/<id>/status \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"status":"closed"}'
# → {"ok":true,"id":"…","status":"closed"}
```

`status` — `open`, `in_progress` или `closed`. Дверь та же, что у ответа: только сессия
админ-приложения. Тело строгое: лишнее поле — `400`. Статус живёт в файле обращения, поэтому его видит и список, и карточка.

У обращений, созданных до появления поля, статуса в файле нет: при чтении он читается как `open`,
и старые тикеты не приходится переписывать. Статус — отдельное поле, а не вывод из факта ответа:
человек может ответить сам («спасибо, помогло»), а закрывает тему поддержка. Смена статуса пишется
в журнал действием `support.status`.

### 8.5. Сводка: где болит

```bash
curl -s -H "Authorization: Bearer $TOKEN" https://nestdev.ru/api/admin/support/stats
```

```json
{
  "generatedAt": "2026-10-27T09:00:00.000Z",
  "total": 42,
  "byStatus": { "open": 12, "inProgress": 5, "closed": 25 },
  "byCategory": { "bug": 31, "idea": 11 },
  "awaitingReply": 15,
  "last7Days": 6,
  "last30Days": 19,
  "severity": { "1-3": 9, "4-6": 14, "7-8": 12, "9-10": 7 },
  "oldestOpen": { "id": "…", "createdAt": "2026-10-21T08:00:00.000Z", "ageHours": 145 }
}
```

`awaitingReply` считается по **отправленному** ответу: неудачная попытка (письмо не ушло) очередь
не закрывает. `oldestOpen` — самое старое незакрытое обращение: это и есть «сколько человек ждёт».
Счётчики берутся из тех же файлов, что и список, — отдельного хранилища метрик у поддержки нет.

## 9. Рассылка по сегментам

Письма платформы (оплата, предупреждение о списании, тикет) уходят по SMTP, рассылка — по REST API
Postbox v2: у очереди свои требования — один получатель на письмо, идентификатор отправки в ответе,
остановка на середине. Настройка ключей — `docs/MAIL.md`, раздел 4.

| Метод и путь | Что отдаёт |
|---|---|
| `GET /api/admin/mail/overview` | сегменты с числами, последние десять кампаний, квота, состояние домена, текущая очередь |
| `POST /api/admin/mail/preview` | получатели, отброшенные адреса, три примера письма, цена — ничего не отправляет |
| `POST /api/admin/mail/test` | тестовое письмо администратору |
| `POST /api/admin/mail/send` | ставит кампанию в очередь |
| `POST /api/admin/mail/campaigns/<id>/stop` | останавливает очередь |

### 9.1. Overview

```bash
curl -s -H "Authorization: Bearer $TOKEN" 'https://nestdev.ru/api/admin/mail/overview'
```

```json
{
  "generatedAt": "2026-10-27T09:00:00.000Z",
  "configured": true,
  "provider": "postbox",
  "sender": "mail@nestdev.ru",
  "fromName": "NestDev",
  "auth": { "kind": "serviceAccount", "source": "POSTBOX_SA_KEY" },
  "domainVerified": true,
  "domain": { "domain": "nestdev.ru", "checked": true, "verified": true, "dkim": { "status": "ok", "selectors": [] }, "spf": { "status": "ok", "record": "v=spf1 include:spf.postbox.yandexcloud.net ~all" }, "dmarc": { "status": "ok", "record": "v=DMARC1;p=none" }, "hint": "" },
  "quota": { "perDay": 200, "perSecond": 1, "sentToday": 12, "remainingToday": 188 },
  "sentThisMonth": 412,
  "freeThisMonth": 1588,
  "pricePer1000": 20,
  "segments": [{ "id": "active30", "label": "Активные за 30 дней", "description": "…", "recipients": 1127, "excluded": { "unsubscribed": 3, "bounced": 2, "invalid": 42, "noConsent": 17, "duplicate": 0 } }],
  "campaigns": [{ "id": "…", "subject": "…", "segmentId": "all", "segmentLabel": "Все аккаунты", "recipients": 1500, "sent": 400, "failed": 1, "skipped": 4, "status": "sending", "stopRequested": false, "error": "", "createdBy": "admin@nestdev.ru", "createdAt": "2026-10-27T08:00:00.000Z", "startedAt": "2026-10-27T08:00:01.000Z", "finishedAt": null }],
  "lastSentAt": "2026-10-27T08:06:40.000Z",
  "suppressions": { "total": 5, "recent": [{ "email": "…", "reason": "unsubscribed", "note": "ссылка из письма", "createdAt": "…" }] },
  "queue": { "campaignId": "…", "subject": "…", "status": "sending", "stopRequested": false, "sent": 400, "failed": 1, "skipped": 4, "recipients": 1500 },
  "warnings": []
}
```

Без ключей отвечает `configured: false` и `reason` — а не пустыми списками: «почта ещё не
подключена» и «в базе нет получателей» — разные вещи.

### 9.2. Предпросмотр

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"segmentId":"active30","subject":"Новое в NestDev","body":"Здравствуйте, {{name}}!\n\nВаш тариф: {{plan}}."}' \
  'https://nestdev.ru/api/admin/mail/preview'
```

Ответ: `recipients`, `excluded` (с разбором по причинам; `noConsent` — адреса без согласия на
рекламные письма), `skipped` (первые адреса с причиной), `sample` (до трёх настоящих писем с
раскрытыми тегами), `cost: { amount, currency, per1000, freeLeft, billable }`, `quota`, `footer`
и `warnings`. Согласие берётся из профиля (`productUpdates`): включить его можно в знакомстве или
в настройках аккаунта, отозвать — там же.

### 9.3. Отправка и остановка

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"segmentId":"active30","subject":"Новое в NestDev","body":"…","confirm":1127}' \
  'https://nestdev.ru/api/admin/mail/send'

curl -s -X POST -H "Authorization: Bearer $TOKEN" \
  'https://nestdev.ru/api/admin/mail/campaigns/<id>/stop'
```

`confirm` — число получателей из предпросмотра. Сервер пересчитывает сегмент сам и при расхождении
отвечает `409 { "error": "Число получателей изменилось: 1131" }`: между предпросмотром и отправкой
кто-то мог зарегистрироваться или отписаться, и это уже другой список людей. Кампания создаётся со
статусом `queued`; очередь берёт её в течение секунды и пишет состояние каждого письма в
`mail_recipients` — поэтому перезапуск сервера посреди рассылки ничего не теряет.

`stop` не отзывает уже отправленные письма: остаток очереди помечается пропущенным, кампания
получает статус `stopped` и время завершения.

### 9.4. Что в письме

Теги: `{{name}}`, `{{email}}`, `{{project}}`, `{{plan}}`, `{{unsubscribe}}`. Неизвестный тег
остаётся как есть, а предпросмотр предупреждает о нём. Ссылка отписки дописывается автоматически,
если автор письма не поставил тег сам; страница `/unsubscribe?t=<подпись>` пишет адрес в
`mail_suppressions` — после этого его пропускают и следующие рассылки, включая текущую.

Сегменты считаются по росписи аккаунтов: почта для письма — из знакомства, логин используется только
как запасной вариант и отбрасывается, если он служебный.

### 9.5. Проверка после выкатки

```bash
curl -s -H "Authorization: Bearer $TOKEN" https://nestdev.ru/api/admin/mail/overview | jq '.configured, .domain.verified'
```

`true` в обоих полях означает, что ключ читается и домен подписан. `false` в первом — смотрите
`reason` (чаще всего не задан `POSTBOX_SENDER` или нет роли `postbox.sender` у сервисного
аккаунта); `false` во втором — `domain.hint` перечисляет, какой записи не хватает.

## 10. Журнал безопасности

Экран «Безопасность» в админке: что происходило со входом и платформой. Последние события сверху,
только чтение и только по админ-токену (`server/src/security/audit-journal.ts`,
`server/src/routes/admin-audit.ts`).

### 10.1. Запрос

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  'https://nestdev.ru/api/admin/audit?limit=50&action=admin.login.failed&days=7'
```

| Параметр | По умолчанию | Смысл |
|---|---|---|
| `limit` | 100 | сколько событий вернуть, 1…500 |
| `action` | — | фильтр по имени действия; неизвестное имя даёт `400` со списком известных, а не пустой ответ |
| `actorId` | — | события одного администратора или пользователя |
| `days` | 0 | окно в сутках назад; `0` — без ограничения по времени |

### 10.2. Ответ

```json
{
  "entries": [
    {
      "id": "…",
      "at": "2026-10-26T17:40:12.345Z",
      "action": "admin.login.failed",
      "actorType": "system",
      "actorId": "",
      "actorLabel": "pimashin2015@gmail.com",
      "target": "",
      "targetLabel": "",
      "ipHash": "…",
      "details": { "reason": "bad_password" }
    }
  ],
  "total": 1,
  "range": { "days": 7, "limit": 50 },
  "actions": [{ "action": "admin.login.failed", "label": "Неудачный вход администратора" }]
}
```

- `entries` — события, `actions` — каталог для фильтра экрана (имя и подпись), его можно не
  хардкодить в приложении.
- `actorType`: `admin`, `user` или `system` (системные — отказы по лимиту попыток).
- `ipHash` — хеш адреса, не адрес: сравнить два события можно, восстановить адрес — нет.
- `details` — только строки, числа и булевы значения, не больше 12 ключей и 300 символов на
  значение. Значений ключей, паролей, TOTP-секретов и кодов восстановления в журнале нет по
  построению — вызывающие передают имена, счётчики и причины.

### 10.3. Каталог действий

| Действие | Подпись |
|---|---|
| `admin.login.failed` | Неудачный вход администратора |
| `admin.login.password` | Пароль администратора принят |
| `admin.login.success` | Вход администратора |
| `admin.login.recovery` | Вход администратора по коду восстановления |
| `admin.2fa.failed` | Неверный код второго фактора |
| `admin.2fa.enabled` | Второй фактор подключён |
| `admin.2fa.reissued` | Коды восстановления перевыпущены |
| `admin.logout.all` | Завершены все сеансы администратора |
| `platform.keys.updated` | Изменены ключи платформы |
| `platform.image.updated` | Изменена настройка генерации изображений |
| `platform.search.updated` | Изменены провайдер или ключи интернет-поиска |
| `project.deleted` | Удалён проект |
| `user.registered` | Зарегистрирован аккаунт |
| `user.login.failed` | Неудачный вход пользователя |
| `user.sessions.revoked` | Завершены все сеансы пользователя |
| `user.password.reset.requested` | Запрошено восстановление пароля |
| `user.password.reset` | Пароль восстановлен по ссылке из письма |
| `user.password.changed` | Пароль изменён в настройках |
| `infra.docker.pruned` | Очистка Docker |
| `node.status` | Статус узла изменён (online / draining / offline) |
| `user.blocked` | Аккаунт заблокирован администратором |
| `user.unblocked` | Блокировка аккаунта снята |
| `user.sessions.revoked.admin` | Сеансы пользователя завершены администратором |
| `user.plan.granted` | Тариф выдан без оплаты |
| `user.tokens.granted` | Начислены токены |
| `user.message.sent` | Отправлено сообщение на аккаунт |
| `support.reply` | Отправлен ответ на обращение |
| `support.reply.failed` | Ответ на обращение не ушёл |
| `support.status` | Статус обращения изменён |

### 10.4. Хранение

Локальный режим — `security-audit.jsonl` в `DATA_DIR` (0600); Postgres — таблица `security_audit`
с индексами по `at` и `action, at`. Запись не отменяет само действие: сбой журнала не мешает входу
или сохранению ключей, но уходит в лог сервера строкой `[audit] не удалось записать событие…`.

## 11. Знакомство: ответы на вопросы

До этой правки ответы на вопросы знакомства («Чем вы занимаетесь?», «Какой у вас опыт?», «Что
хотите создать?», «Зачем вам NestDev?», «Откуда вы о нас узнали?») уходили только агенту в
запросе на создание первого проекта и **никуда не сохранялись**: в базе были лишь имя, почта и
согласия. Теперь они лежат в таблице `onboarding_answers` и отдаются отдельным маршрутом.

### 11.1. Что и когда пишется

Ответ пишется сразу, как человек выбрал вариант, а не в конце знакомства: так в таблице остаются
и те, кто закрыл форму на середине. Поля не перезаписываются пустыми значениями — выбор на
втором вопросе не стирает ответ на первый.

| Колонка | Значение |
|---|---|
| `user_id` | аккаунт из знакомства (первичный ключ, одна строка на человека) |
| `role` | «Студент», «Разработчик», «Основатель или предприниматель»… |
| `level` | «Первый проект», «Немного практики», «Уверенно» |
| `build` | «Сайт или лендинг», «Интернет-магазин», «Веб-приложение или SaaS»… |
| `goal` | «Для работы и клиентов», «Для своего бизнеса», «Учёба и практика», «Личный проект» |
| `source` | «ВКонтакте», «Telegram», «Поиск в интернете», «Совет друга»… |
| `idea` | идея проекта своими словами (до 2000 символов), с последнего шага |
| `project_name` | название проекта (до 120 символов) |
| `created_at` | когда ответили на первый вопрос |
| `updated_at` | когда ответили последний раз |

Контакты здесь не дублируются: имя и почта берутся из `user_profiles` при чтении, иначе после
правки почты в настройках в базе остались бы два разных адреса.

Локальный режим без Postgres — файл `account/onboarding-answers.json` в `DATA_DIR`.

### 11.2. Маршрут

`GET /api/admin/onboarding?days=30&limit=100&offset=0&source=`

| Параметр | По умолчанию | Смысл |
|---|---|---|
| `days` | `30` | окно по `updated_at`, 1…365; `0` — вся история |
| `limit` | `100` | строк на страницу, 1…500 |
| `offset` | `0` | смещение страницы |
| `source` | — | точное совпадение по источнику; без параметра — все |

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
  'https://nestdev.ru/api/admin/onboarding?days=30'
```

```json
{
  "days": 30,
  "since": "2026-11-01",
  "total": 2,
  "rows": [
    {
      "userId": "8f1c…",
      "name": "Аня",
      "email": "anya@example.ru",
      "role": "Студент",
      "level": "Первый проект",
      "build": "Сайт или лендинг",
      "goal": "Учёба и практика",
      "source": "ВКонтакте",
      "idea": "лендинг для курсовой",
      "projectName": "Курсовая",
      "createdAt": "2026-11-28T09:12:31.004Z",
      "updatedAt": "2026-11-28T09:13:02.771Z"
    }
  ],
  "breakdown": {
    "role": [{ "label": "Студент", "count": 1 }],
    "level": [{ "label": "Первый проект", "count": 1 }],
    "build": [{ "label": "Сайт или лендинг", "count": 1 }],
    "goal": [{ "label": "Учёба и практика", "count": 1 }],
    "source": [{ "label": "ВКонтакте", "count": 1 }]
  },
  "sources": ["ВКонтакте", "Telegram"]
}
```

`rows` — свежие сверху, `total` — всего строк в окне и фильтре (но без учёта страницы), `breakdown` — счёт по
каждому вопросу за то же окно (пустые ответы не попадают), `sources` — каталог для выпадающего
фильтра: только то, что реально выбирали.

В карточке пользователя (`GET /api/admin/users/:id`) те же ответы лежат в поле `quiz` и `null`,
если человек ещё не отвечал.

### 11.3. Что осталось на стороне приложения

Нарисовать в Expo/Electron экран «Знакомство»: сводка `breakdown` блоками (по каждому вопросу —
список подписей с числом и долей), фильтр по `source` из `sources`, список `rows` с именем, почтой,
датой и идеей. Отдельного ключа не нужно — подойдёт админ-сессия. В приложении также должно
появиться поле «ответы знакомства» в карточке пользователя.

## 12. Push-уведомления удалённой админки

Сервер принимает Expo-токены устройств, хранит подписки и отправляет уведомления в Expo Push
API. Обе ручки требуют админ-сессию (`Authorization: Bearer`).

| Метод | Тело | Ответ |
|---|---|---|
| `POST /api/admin/push/subscribe` | `{token, platform, deviceId, deviceName?, appVersion?, topics}` | `{ok:true, subscribed:true, subscription:{topics:[...]}}` |
| `POST /api/admin/push/unsubscribe` | `{token}` | `{ok:true}` |

- `token` обязан начинаться с `ExponentPushToken[`, иначе 400. `topics` — массив из
  `signups`, `payments`, `incidents`, `nodes`, `support`, `hosting`, `showcase`, `abuse`, `visitors`;
  неизвестные темы отбрасываются, пустой массив значит «не слать ничего».
- Подписка привязывается к `adminId` из сессии и обновляется по `deviceId` (смена токена меняет
  ту же строку). Хранение: таблица `admin_push_subscriptions` (миграция `007-admin-push`) или
  JSON `admin/push-subscriptions.json`.
- Отправка идёт на `https://exp.host/--/api/v2/push/send` пачками до 100 сообщений;
  `data.route` — только внутренние пути админки, `channelId` — `admin-alerts`.
  `DeviceNotRegistered` удаляет токен сразу; после 5 ошибок подряд подписка помечается
  `disabled` и не удаляется.
- События: новый пользователь → `signups`/`/clients`; заполненное знакомство (шаг с идеей
  проекта) → `signups`/`/onboarding`; оплата (подписка, кредиты, донат) и истечение подписки за
  24 ч → `payments`/`/money`; здоровье платформы в опасном состоянии → `incidents`/`/failures`;
  память узла < 10 % или диск > 90 %, исчерпание квоты → `nodes`/`/nodes` и `/quotas`;
  новое обращение и ответ клиента → `support`/`/support/<id>`; публикация или обновление сайта
  → `hosting`/`/hosting`; карточка витрины добавлена, изменена или снята → `showcase`/
  `/showcase/<siteId>` и `/showcase`; новая жалоба → `abuse`/`/abuse/<id>`; автопроверка нашла
  нарушение или сняла сайт → `abuse`/`/hosting`; компания нажала «Я оплатил» по счёту →
  `payments`/`/money` (`company.invoice.claimed`); оплата компании подтверждена и создан акт →
  `payments`/`/money` (`company.invoice.paid`); ошибка платформы из внутреннего канала →
  `incidents`/`/failures` (`platform.error.reported`, `platform.error.reopened`; только первый
  случай группы или возврат исправленной ошибки, см. раздел 18); новый посетитель главной
  страницы → `visitors`/`/visitors` (`landing.visit`, раздел 19).
- `data.route` — только внутренние пути админки; для новых экранов (`/hosting`, `/showcase`,
  `/abuse`, `/onboarding`) клиент должен знать эти маршруты. Неизвестный маршрут заменяется
  базовым путём темы.
- Дебаунс — одно событие не чаще раза в 10 минут на админа. Ночью 23:00–08:00 МСК события
  `incidents`/`nodes` копятся и отправляются одним дайджестом после 08:00.
- Код: `server/src/push/`, `server/src/routes/admin-push.ts`, миграция
  `server/src/storage/schema/007-admin-push.ts`.

## 13. Витрина: модерация карточек

Карточки сайтов в разделе «Создано в NestDev» на `/showcase`. Владелец включает показ
переключателем во вкладке «Публикация»: карточка одна на сайт, а на публичной витрине видны
только одобренные карточки живых сайтов. Все ручки требуют админ-сессию (`Authorization: Bearer`).

Код: `server/src/showcase/` (`admin-routes.ts`, `settings.ts`, `store.ts`), таблица
`showcase_entries` (миграция `009-showcase-entries`) или JSON `<data>/showcase/entries.json`.

### 13.1. Режимы модерации

| Режим | Что происходит с новой карточкой | Когда включать |
|---|---|---|
| `post` (по умолчанию) | сразу `approved` и видна на витрине | пока витрина небольшая и хватает постмодерации |
| `pre` | `pending` — видна только в админке, пока модератор не одобрит | когда нужна проверка каждой карточки до показа |

Режим хранится в `SHOWCASE_SETTINGS` (шифрованное хранилище платформы) и меняется без
выкатки. Переключение режима не трогает уже существующие карточки: `approved` остаётся на
витрине, `hidden` остаётся скрытой, `pending` ждёт решения.

`GET /api/admin/showcase/settings` → `{ settings: { mode }, counts: { all, pending, approved, hidden } }`

`POST /api/admin/showcase/settings` с телом `{ "mode": "pre" }` → тот же ответ; `400` при
неверном режиме. Действие пишется в журнал как `showcase.settings`.

### 13.2. Статусы карточки

| Статус | На витрине | Что видит владелец в «Публикации» |
|---|---|---|
| `approved` | да, если сайт опубликован (`live` с активным релизом) | переключатель включён, «Сайт показывается на витрине» |
| `pending` | нет | переключатель включён, «На проверке у модератора» |
| `hidden` | нет | переключатель выключен и заблокирован, причина из `moderationNote` |

- `reason` принимается только для `hidden` (до 300 символов) и сохраняется в `moderationNote`.
  Владелец видит его как «Карточку скрыл модератор: <причина>». При `approved` и `pending`
  пояснение стирается.
- Правка текста владельцем не меняет статус и причину: скрытая карточка остаётся скрытой,
  ожидающая проверки — ожидает.
- Выключение показа владельцем удаляет карточку со всеми полями и локальной обложкой; после
  этого владелец может включить показ заново (в режиме `pre` она снова попадёт в очередь).
- Сайт не в статусе `live` (снят с публикации, заблокирован, удалён) не показывается на
  витрине, даже если карточка `approved`; после публикации она возвращается.

### 13.3. Список карточек

```
GET /api/admin/showcase?status=all|pending|approved|hidden&q=&limit=50&offset=0
```

- `status` по умолчанию `all`; `q` ищет без учёта регистра по названию, описанию, автору,
  `siteId` и `projectId`; `limit` 1…100 (по умолчанию 50), `offset` от 0.
- Ответ:

```json
{
  "settings": { "mode": "post" },
  "counts": { "all": 12, "pending": 2, "approved": 9, "hidden": 1 },
  "total": 9,
  "limit": 50,
  "offset": 0,
  "entries": [
    {
      "siteId": "…", "projectId": "…", "userId": "…",
      "title": "Кофейня «Утро»", "summary": "Лендинг кофейни", "category": "shop",
      "authorName": "Аня", "coverUrl": "/api/showcase/cover/…?v=…",
      "status": "approved", "moderationNote": "",
      "createdAt": "2026-12-20T09:00:00.000Z", "updatedAt": "2026-12-20T09:05:00.000Z",
      "site": { "slug": "kofeynya-utro", "status": "live", "live": true, "url": "https://kofeynya-utro.host.nestdev.ru" },
      "project": { "id": "…", "name": "Кофейня «Утро»" },
      "owner": { "id": "…", "email": "owner@example.com" }
    }
  ]
}
```

- `counts` считается по всем карточкам (до 500 последних), `total` — по текущему фильтру `status` и `q`.
- `site.live` — сайт опубликован и имеет активный релиз; `site.url` есть только у живого сайта.
- `coverUrl` может быть относительным (`/api/showcase/cover/…`) — его надо открывать от адреса API.
- Одна карточка: `GET /api/admin/showcase/:siteId` → `{ entry }` в том же виде; `404`, если её нет.

### 13.4. Смена статуса

```bash
curl -s -X POST https://panel.example.com/api/admin/showcase/<siteId>/status \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"status":"hidden","reason":"Сайт не открывается"}'
```

- Тело: `{ "status": "approved" | "pending" | "hidden", "reason"?: string }`. `reason` — до 300
  символов, используется только при `status: "hidden"`.
- Ответ: `{ entry }` — карточка с обновлённым `status`, `moderationNote` и данными сайта, проекта
  и владельца. `400` — неверный статус или длинная причина, `404` — карточки нет.
- Каждое изменение пишется в журнал безопасности (раздел 10): `showcase.status`, в `details` —
  `status` и `reason`. В `GET /api/admin/audit` это видно как «Статус карточки витрины изменён».
- Публичный `GET /api/showcase/sites` всегда отдаёт только `approved` и только живые сайты,
  поэтому скрытие и премодерация действуют сразу и не требуют перезагрузки.
- Владелец добавил, изменил или снял карточку — в удалённую админку уходит push темы
  `showcase` (`showcase.entry.created`, `showcase.entry.updated`, `showcase.entry.removed`).

## 14. Жалобы на нарушения (abuse)

Публичная форма жалобы на `/legal/abuse#complaint` и её приём описаны в
[`ABUSE_PROTECTION.md`](ABUSE_PROTECTION.md). Здесь — ручки разбора для внешнего
админ-приложения. Все они требуют админ-сессию (`Authorization: Bearer`) и отвечают с
`Cache-Control: no-store`. Жалоба сама сайт не снимает: для этого остаётся
`POST /api/admin/hosting/sites/:siteId/suspend` (раздел хостинга).

Код: `server/src/abuse/` (`admin-routes.ts`, `store.ts`, `types.ts`), таблица
`abuse_complaints` (миграция `010-abuse-protection`) или JSON `<data>/abuse/complaints.json`.

### 14.1. Поля жалобы

| Поле | Что значит |
| --- | --- |
| `id` | Номер жалобы (UUID), его показывает форма после отправки |
| `targetUrl`, `targetHost` | Нормализованный адрес страницы и имя хоста |
| `targetKind` | `platform` — поддомен `*.host.nestdev.ru`, `custom` — свой домен из `site_domains`, `unknown` — сайт платформы не найден |
| `siteId`, `siteSlug`, `siteOwnerId` | Снимок сайта на момент жалобы; пустые строки, если сайт не найден |
| `category` | `illegal-content`, `fraud-phishing`, `copyright`, `trademark`, `privacy`, `malware`, `spam`, `other` |
| `description`, `evidence` | Текст жалобы и ссылки на доказательства |
| `name`, `contactEmail` | Заявитель и почта для ответа (могут быть пустыми: анонимные жалобы принимаются) |
| `status` | `new`, `reviewing`, `resolved`, `rejected` |
| `adminNote` | Заметка администратора (до 2000 символов) |
| `handledBy`, `handledByLabel`, `handledAt` | Кто и когда последним менял статус |
| `createdAt`, `updatedAt` | Время создания и изменения (ISO 8601) |

### 14.2. Список жалоб

`GET /api/admin/abuse/complaints?status=new&siteId=<id>&limit=50&offset=0`

- `status` — необязательный фильтр по статусу;
- `siteId` — необязательный фильтр по сайту;
- `limit` — 1–200, по умолчанию 50; `offset` — от 0, по умолчанию 0.
- Ответ: `{ complaints: AbuseComplaint[], total, limit, offset }`, новые сверху.

### 14.3. Одна жалоба

`GET /api/admin/abuse/complaints/:id` → `{ complaint }`. `404` — жалобы нет, `400` —
некорректный номер.

### 14.4. Смена статуса

`PATCH /api/admin/abuse/complaints/:id`

```bash
curl -X PATCH https://panel.example.com/api/admin/abuse/complaints/<id> \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"status":"reviewing","note":"Проверяем сайт и владельца."}'
```

- Тело: `{ "status": "new" | "reviewing" | "resolved" | "rejected", "note"?: string }`, лишние
  поля запрещены. `note` не передан — прежняя заметка сохраняется; пустая строка очищает.
- Ответ: `{ complaint }` с новыми `status`, `adminNote`, `handledBy`, `handledByLabel`,
  `handledAt`, `updatedAt`. `404` — жалобы нет, `400` — неверный статус или длинная заметка.
- Событие пишется в журнал безопасности (раздел 10): `abuse.complaint.updated`, в `details` —
  `status` и непустая `note`. Получение жалобы с формы — `abuse.complaint.created`.
- О новой жалобе с формы уходит push темы `abuse` (`abuse.complaint.created`, маршрут
  `/abuse/<id>`); автопроверка сайта сообщает туда же (`hosting.abuse_check.flagged`,
  `hosting.abuse_check.suspended`, маршрут `/hosting`).

## 15. Автопроверка опубликованных сайтов

Автопроверка после публикации (локальные правила, Web Risk, URLhaus, ИИ платформы) и её
настройки описаны в [`ABUSE_PROTECTION.md`](ABUSE_PROTECTION.md), раздел 4. Здесь — ручки
для внешнего админ-приложения. Все они требуют админ-сессию (`Authorization: Bearer`) и
отвечают с `Cache-Control: no-store`.

Код: `server/src/hosting/abuse-check/` (`admin-routes.ts`, `store.ts`, `service.ts`),
таблица `hosting_abuse_checks` (миграция `011-hosting-abuse-checks`) или JSON
`<data>/hosting/abuse-checks.json`.

### 15.1. Поля проверки

| Поле | Что значит |
| --- | --- |
| `siteId`, `releaseId`, `slug`, `userId`, `host` | Сайт, проверенный релиз, адрес и владелец |
| `status` | `clean` — находок нет; `suspicious` — есть предупреждения; `blocked` — есть критическая находка; `error` — источник проверки не ответил, находок нет |
| `findings` | Массив находок `{ source, severity, category, title, evidence }`: `source` — `heuristics`, `web-risk`, `urlhaus`, `ai`; `severity` — `warning` или `critical`; `category` — `phishing`, `malware`, `fraud`, `illegal-content`, `other` |
| `sources` | Состояние источников `{ heuristics, webRisk, urlhaus, ai }`: `{ state: "ok" \| "skipped" \| "error", detail? }` |
| `contentSha256` | SHA-256 содержимого релиза |
| `action` | `none` — ничего не делали; `flagged` — сайт помечен, остался на публикации; `suspended` — сайт снят автопроверкой |
| `actionNote` | Причина снятия или пояснение (например, «релиз уже не активен») |
| `checkedAt`, `updatedAt` | Время проверки и записи (ISO 8601) |

### 15.2. Список проверок

`GET /api/admin/hosting/abuse-checks?status=suspicious&limit=50&offset=0`

- `status` — необязательный фильтр по статусу (`clean`, `suspicious`, `blocked`, `error`);
- `limit` — 1–200, по умолчанию 50; `offset` — от 0, по умолчанию 0;
- ответ: `{ checks: HostingAbuseCheck[], total, limit, offset }`, новые сверху по `checkedAt`.

### 15.3. Одна проверка

`GET /api/admin/hosting/abuse-checks/:siteId` → `{ check }`. `404` с кодом
`ABUSE_CHECK_NOT_FOUND` — проверки для сайта ещё нет; `400` — некорректный ID.

### 15.4. Ручной повторный запуск

`POST /api/admin/hosting/abuse-checks/:siteId/run`

- Проверяет активный готовый релиз сайта заново, даже если `HOSTING_ABUSE_CHECK=0`.
- Ответ: `{ check }`. `404` с кодом `NO_ACTIVE_RELEASE` — у сайта нет активного готового
  релиза; `500` с кодом `ABUSE_CHECK_FAILED` — внутренняя ошибка проверки.
- Если найдена критическая угроза и сайт всё ещё жив, сайт снимается; событие в журнале
  безопасности пишется от имени администратора. Предупреждения только обновляют карточку.
- Автоматические события журнала: `hosting.abuse_check.flagged` (предупреждения) и
  `hosting.abuse_check.suspended` (снятие); в `details` — `releaseId` и список находок.

## 16. Оплата компаний: счета, акты и тарифы

Полный контракт для удалённого приложения (Expo / Electron). Те же данные и действия, что в
веб-кабинете владельца (`/api/platform/company-billing/*`), но вход только по
`Authorization: Bearer <admin session>`; cookie, `Origin` и CORS для нативных клиентов не
участвуют. Все ответы отдаются с `cache-control: no-store`. Изменения пишутся в журнал
безопасности от имени администратора (`actorType: "admin"`). Общие схемы и действия —
`server/src/organizations/admin-actions.ts`, маршруты — `server/src/routes/admin-company-billing.ts`,
снимок — `server/src/organizations/owner-console.ts`. Подробное задание для агента приложения
(экраны, поля, тексты, сценарии, чек-лист) — [ADMIN_APP_COMPANY_BILLING_AGENT_SPEC.md](ADMIN_APP_COMPANY_BILLING_AGENT_SPEC.md).

| Метод | Путь | Тело | Результат |
|---|---|---|---|
| GET | `/api/admin/company-billing` | — | снимок кабинета владельца (без `ok`) |
| PUT | `/api/admin/company-billing/settings` | `{ seller?, plans?, graceDays? }` | `{ ok: true, ...снимок }` |
| POST | `/api/admin/company-billing/organizations/:orgId/invoices/:invoiceId/confirm` | `{ paymentReference? }` | `{ ok: true, alreadyPaid, invoice, ...снимок }` |
| POST | `/api/admin/company-billing/organizations/:orgId/invoices/:invoiceId/receipt` | `{ receiptNumber }` | `{ ok: true, invoice, ...снимок }` |
| POST | `/api/admin/company-billing/organizations/:orgId/extend` | `{ days, note? }` | `{ ok: true, organization, ...снимок }` |
| POST | `/api/admin/company-billing/organizations/:orgId/credits` | `{ credits, note? }` | `{ ok: true, balance, credits, ...снимок }` |

### 16.1. Уровни тарифа компании

Тариф компании (его создаёт владелец платформы в настройках) состоит из названия, цен, мест,
проектов, пула кредитов и **уровня** `level`. Уровень берёт лимиты и возможности из личного
тарифа с тем же именем (`PLAN_CATALOG` в `server/src/account/plans.ts`):

| Уровень `level` | Название | Кредиты по умолчанию | Хранилище | База | Функций на сайт | Картинок в день | Своих доменов | Места | `sso` / `auditLog` / `prioritySupport` |
|---|---|---|---|---|---|---|---|---|---|
| `pro` | «Плюс» | 8 000 | 2 ГБ | 128 МБ | 5 | 20 | 1 | из поля `seats` | `false` / `false` / `false` |
| `team` | «Премиум» | 16 000 | 10 ГБ | 1 ГБ | 25 | 20 | 1 | из поля `seats` | `false` / `false` / `false` |
| `enterprise` | «Бизнес» | 32 000 | 50 ГБ | 5 ГБ | 15 | 50 | 1 | **без ограничения** | `true` / `true` / `true` |

Правила:
- «Плюс» — личный тариф, компаний в нём нет. «Премиум» — командный: открывает компании
  (`companyWorkspace: true` у `team` и `enterprise`), компания по умолчанию начинает с пилота
  на 5 мест, 3 проекта, 4 000 кредитов и 14 дней. «Бизнес» — тариф для компаний без
  ограничения мест.
- Пилот (`billingPlanId: "pilot"`) и ручное продление (`billingPlanId: "manual"`) идут на уровне
  `pro`: 5 мест, 3 проекта, 4 000 кредитов в месяц, 14 дней.
- У тарифа уровня `enterprise` число мест не применяется: `seats` в запросе всё равно принимается
  (целое 1–500), но `companyLimits` возвращает `seats: null`. В API это `billing.seats: 0` и
  `usage.seatLimit: null` — «без ограничения мест» (как `projectsLimit: 0` у проектов). В счёте
  компании уровня `enterprise` — текст «без ограничения мест» и `seats: 0`.
- Признак SSO пока только тарифный (`included.sso`), сам SSO-вход не реализован. Журнал аудита
  компании уже работает на всех уровнях, в составе «Бизнеса» он помечен флагом `auditLog`;
  приоритетная поддержка — признак тарифа `prioritySupport`.

### 16.2. Снимок кабинета (`GET` и основа ответов после изменений)

Верхний уровень:

| Поле | Тип | Что внутри |
|---|---|---|
| `settings` | объект | `{ seller, plans, graceDays, updatedAt }` — сохранённые реквизиты продавца, все тарифы компаний (включая неактивные) и льготные дни |
| `sellerReady` | boolean | `true`, когда заполнены банк, БИК, корр. и расчётный счёт |
| `sellerMissingFields` | string[] | какие обязательные поля продавца не заполнены: `ФИО`, `ИНН`, `банк`, `БИК`, `корр. счёт`, `расчётный счёт` |
| `sellerDefaults` | объект | эталонные данные продавца из юридических документов и реквизиты, которые указал владелец (та же форма, что `settings.seller`) |
| `sellerSourceNote` | string | текст-пояснение: ФИО, ИНН и налоговая информация взяты из `src/lib/legal.ts`, банковские реквизиты указал владелец платформы |
| `publicPlans` | массив | только **активные** тарифы для компаний (`CompanyPlan[]`, см. ниже) — для витрины и выбора тарифа компанией |
| `organizations` | массив | все компании платформы, см. 16.2.1 |

`settings.seller` (все 11 полей — строки; при `PUT` с объектом `seller` нужно прислать все поля):

| Поле | Ограничение | Что значит |
|---|---|---|
| `fullName` | до 160 | ФИО продавца |
| `inn` | 10 или 12 цифр (пусто можно) | ИНН |
| `statusText` | до 160 | налоговый статус |
| `address` | до 300 | адрес |
| `bankName` | до 200 | банк |
| `bik` | 9 цифр (пусто можно) | БИК |
| `correspondentAccount` | 20 цифр (пусто можно) | корреспондентский счёт |
| `settlementAccount` | 20 цифр (пусто можно) | расчётный счёт |
| `email` | до 200, email или пусто | почта продавца |
| `phone` | до 40 | телефон |
| `vatNote` | до 300 | оговорка про НДС |

`settings.plans[]` и `publicPlans[]` — тариф компании (`CompanyPlan`):

| Поле | Тип | Ограничение / смысл |
|---|---|---|
| `id` | string | 2–32 символа: `[a-z0-9][a-z0-9_-]`; `pilot` и `manual` заняты |
| `name` | string | 1–80 символов |
| `description` | string | до 300 символов, по умолчанию `""` |
| `monthlyPriceRub` | number | целое 0–10 000 000 |
| `yearlyPriceRub` | number | целое 0–100 000 000; 0 — считать как 12 месяцев |
| `seats` | number | целое 1–500; у уровня `enterprise` не применяется |
| `projects` | number | целое 0–1000; 0 — без ограничения |
| `level` | string | `pro` \| `team` \| `enterprise`; по умолчанию `pro` |
| `creditsPerMonth` | number | целое 0–10 000 000; если не передано — 8 000 / 16 000 / 32 000 по уровню |
| `active` | boolean | по умолчанию `true`; неактивные тарифы остаются в `settings.plans`, но не попадают в `publicPlans` |

`settings.graceDays` — целое 0–30 (льготные дни после окончания оплаты); по умолчанию 3.
`settings.updatedAt` — ISO-время последнего сохранения (у настроек по умолчанию — `1970-01-01T00:00:00.000Z`).

#### 16.2.1. Компания в снимке (`organizations[]`)

| Поле | Что внутри |
|---|---|
| `organization` | `{ id, name, createdBy, createdAt, updatedAt, billingPlanId, billingPeriod, billingSeats, paidUntil }` — карточка компании; `createdBy` — id создателя, `billingPlanId` — `pilot`, `manual` или id тарифа из `settings.plans`, `billingSeats` — число мест из организации (у `enterprise` не применяется) |
| `billing` | сводка оплаты и лимитов (см. таблицу ниже) |
| `usage` | `{ level, seatLimit, included, credits, storage }` — уровень, лимит мест (`null` — без ограничения), что входит в уровень, кредиты и хранилище |
| `ownerEmail` | почта владельца компании или `null` |
| `membersCount` | число участников |
| `members` | `Array<{ userId, email, role }>`; `role`: `owner` \| `admin` \| `member` |
| `projectsCount` | число проектов компании |
| `projects` | `Array<{ id, name, updatedAt, ownerId }>` |
| `invoices` | счета компании, новые сверху (`createdAt` по убыванию), см. 16.2.2 |
| `pilot` | `{ department, startsAt, endsAt, status }` или `null`; `status`: `active` (если `endsAt` ещё не наступил) \| `finished` |
| `activity` | `{ lastLoginAt, lastProjectUpdatedAt, lastAuditAt, lastActivityAt }` — ISO-строки или `null` |

`billing` (`CompanyBillingSummary`):

| Поле | Тип | Что значит |
|---|---|---|
| `status` | string | `pilot` (пробный период), `active` (оплачено), `expiring` (≤ 7 дней до конца), `grace` (льготные дни), `overdue` (только просмотр), `blocked` (доступ приостановлен), `unpaid` (нет срока оплаты) |
| `accessMode` | string | `full` — полный доступ; `readonly` — только просмотр; `billing_only` — проекты скрыты, открыта оплата |
| `planId`, `planName` | string | id и название тарифа (`pilot` → «Пробный период», `manual` → «Продлён вручную», иначе название тарифа или id) |
| `period` | string | `month`, `year`, `pilot`, `manual` или пусто |
| `seats` | number | места по тарифу; **0 — без ограничения мест** (уровень `enterprise`) |
| `projectsLimit` | number | лимит проектов; 0 — без ограничения |
| `level` | string | `pro` \| `team` \| `enterprise` |
| `creditsPerMonth` | number | месячный пул кредитов компании |
| `paidUntil`, `graceUntil`, `readonlyUntil` | string \| null | сроки оплаты, конца льготных дней и конца режима «только просмотр» (ISO) |
| `daysLeft` | number \| null | сколько дней осталось до `paidUntil` (`null` — срок не задан) |
| `graceDays` | number | льготные дни из настроек |

`usage`:

- `level` — `pro` \| `team` \| `enterprise`.
- `seatLimit` — число мест или `null` (уровень `enterprise`: без ограничения).
- `included` — что входит в уровень: `{ levelName, storageBytes, databaseBytes, functionsPerSite, imagesPerDay, webSearchesPerDay, customDomains, sso, auditLog, prioritySupport }`; `imagesPerDay` и `webSearchesPerDay` могут быть `null` (без дневного лимита); `sso`, `auditLog`, `prioritySupport` — `true` только на уровне `enterprise`.
- `credits` — `{ month, used, planLimit, limit, bonus, purchased, remaining, perMonth, byMember, byProject }`:
  `month` — месяц расхода (`YYYY-MM`), `used` — израсходовано, `planLimit` — пул тарифа с надбавками,
  `limit` — общий лимит (пул + неистраченные дополнительные кредиты), `bonus` — подаренные,
  `purchased` — докупленные, `remaining` — остаток, `perMonth` — месячный пул тарифа,
  `byMember: Array<{ userId, email, credits }>` и `byProject: Array<{ projectId, name, credits }>` —
  только те, у кого расход больше нуля, по убыванию.
- `storage` — `{ usedBytes, hostingBytes, mediaBytes, limitBytes, state, projects }`;
  `state`: `ok` \| `warning` \| `full`; `projects: Array<{ id, name, sizeBytes, measuredAt }>`.

#### 16.2.2. Счёт (`invoices[]`)

| Поле | Что значит |
|---|---|
| `id`, `orgId`, `number` | id счёта, id компании, номер счёта |
| `legalName`, `inn`, `kpp`, `buyerAddress`, `buyerSignatory` | реквизиты покупателя, которые компания указала при выставлении счёта |
| `amountRub`, `description` | сумма в рублях и описание (тариф, период, места; у `enterprise` — «без ограничения мест») |
| `planId`, `planName`, `period`, `periodMonths`, `seats` | тариф, период (`month` / `year`), число месяцев, мест (у `enterprise` — 0) |
| `seller` | снимок реквизитов продавца на момент выставления счёта |
| `status` | `issued` — ждёт оплаты, `paid` — оплачен, `canceled` — отменён |
| `createdBy`, `createdAt`, `issuedAt` | кто и когда выставил счёт |
| `paidAt`, `actNumber`, `actDate` | когда оплачен, номер и дата акта (`actNumber` пустой, пока не оплачен) |
| `paymentClaimedAt`, `paymentClaimedBy` | компания нажала «Я оплатил»: время и id пользователя (`null`, пока не нажала) |
| `paidConfirmedBy`, `paymentReference` | кто из админов подтвердил оплату и ссылка на платёжку |
| `receiptNumber`, `receiptIssuedAt` | номер чека и время его внесения (`""` / `null`, пока чека нет) |

Стадия счёта для интерфейса: `issued` + `paymentClaimedAt !== null` → «На проверке» (`claimed`);
иначе `status` (`issued` → «Ждёт оплаты», `paid` → «Оплачен», `canceled` → «Отменён»).

#### 16.2.3. Пример ответа `GET /api/admin/company-billing` (сокращённо)

```json
{
  "settings": {
    "seller": { "fullName": "Пимашин Михаил Игоревич", "inn": "711612442203", "statusText": "Самозанятый (налог на профессиональный доход)", "address": "Тульская обл., г. Донской", "bankName": "ТУЛЬСКОЕ ОТДЕЛЕНИЕ N8604 ПАО СБЕРБАНК", "bik": "047003608", "correspondentAccount": "30101810300000000608", "settlementAccount": "40817810766210031760", "email": "nestdev@mail.ru", "phone": "+7 953 181-41-36", "vatNote": "НДС не облагается (применяется налог на профессиональный доход)" },
    "plans": [
      { "id": "corp", "name": "Бизнес", "description": "Для компаний", "monthlyPriceRub": 4990, "yearlyPriceRub": 49900, "seats": 1, "projects": 0, "level": "enterprise", "creditsPerMonth": 32000, "active": true }
    ],
    "graceDays": 3,
    "updatedAt": "2026-12-23T11:15:00.000Z"
  },
  "sellerReady": true,
  "sellerMissingFields": [],
  "sellerDefaults": { "fullName": "Пимашин Михаил Игоревич", "inn": "711612442203", "bankName": "ТУЛЬСКОЕ ОТДЕЛЕНИЕ N8604 ПАО СБЕРБАНК", "bik": "047003608", "correspondentAccount": "30101810300000000608", "settlementAccount": "40817810766210031760", "statusText": "…", "address": "…", "email": "…", "phone": "…", "vatNote": "…" },
  "sellerSourceNote": "ФИО, ИНН, налоговый статус, город, email, телефон и оговорка про НДС взяты из юридических документов NestDev (src/lib/legal.ts). Банк, БИК, корр. и расчётный счёт указал владелец платформы.",
  "publicPlans": [
    { "id": "corp", "name": "Бизнес", "description": "Для компаний", "monthlyPriceRub": 4990, "yearlyPriceRub": 49900, "seats": 1, "projects": 0, "level": "enterprise", "creditsPerMonth": 32000, "active": true }
  ],
  "organizations": [
    {
      "organization": { "id": "org_1", "name": "ООО «Ромашка»", "createdBy": "user-1", "createdAt": "2026-12-20T09:00:00.000Z", "updatedAt": "2026-12-20T09:00:00.000Z", "billingPlanId": "corp", "billingPeriod": "month", "billingSeats": 5, "paidUntil": "2027-01-23T09:00:00.000Z" },
      "billing": { "status": "active", "accessMode": "full", "planId": "corp", "planName": "Бизнес", "period": "month", "seats": 0, "projectsLimit": 0, "level": "enterprise", "creditsPerMonth": 32000, "paidUntil": "2027-01-23T09:00:00.000Z", "graceUntil": "2027-01-26T09:00:00.000Z", "readonlyUntil": "2027-02-09T09:00:00.000Z", "daysLeft": 31, "graceDays": 3 },
      "usage": {
        "level": "enterprise",
        "seatLimit": null,
        "included": { "levelName": "Бизнес", "storageBytes": 53687091200, "databaseBytes": 5368709120, "functionsPerSite": 15, "imagesPerDay": 50, "webSearchesPerDay": 1000, "customDomains": 1, "sso": true, "auditLog": true, "prioritySupport": true },
        "credits": { "month": "2026-12", "used": 1200, "planLimit": 32000, "limit": 33000, "bonus": 0, "purchased": 1000, "remaining": 31800, "perMonth": 32000, "byMember": [{ "userId": "user-1", "email": "owner@example.test", "credits": 1200 }], "byProject": [] },
        "storage": { "usedBytes": 1048576, "hostingBytes": 0, "mediaBytes": 0, "limitBytes": 53687091200, "state": "ok", "projects": [] }
      },
      "ownerEmail": "owner@example.test",
      "membersCount": 3,
      "members": [{ "userId": "user-1", "email": "owner@example.test", "role": "owner" }],
      "projectsCount": 1,
      "projects": [{ "id": "proj_1", "name": "Сайт компании", "updatedAt": "2026-12-22T10:00:00.000Z", "ownerId": "user-1" }],
      "invoices": [],
      "pilot": null,
      "activity": { "lastLoginAt": "2026-12-23T08:00:00.000Z", "lastProjectUpdatedAt": "2026-12-22T10:00:00.000Z", "lastAuditAt": null, "lastActivityAt": "2026-12-23T08:00:00.000Z" }
    }
  ]
}
```

### 16.3. Настройки продавца и тарифов (`PUT .../settings`)

Тело — объект, в котором есть хотя бы одно из полей `seller`, `plans`, `graceDays`; иначе
`400 COMPANY_BILLING_INVALID` («Пустые настройки»). Неизвестные поля игнорируются.

- `seller` — объект со **всеми 11 полями** из таблицы 16.2 (строки; пустые строки допустимы;
  `inn` — 10 или 12 цифр, `bik` — 9 цифр, `correspondentAccount` и `settlementAccount` — 20 цифр,
  `email` — корректный адрес или пусто; длины: `fullName` 160, `statusText` 160, `address` 300,
  `bankName` 200, `email` 200, `phone` 40, `vatNote` 300).
- `plans` — массив до 20 тарифов. **Список заменяется целиком**: если передать `plans`, все
  прежние тарифы, которых нет в новом массиве, удаляются; `plans: []` очищает список. Тарифы с
  пустыми `id` или `name`, а также с `id`: `pilot` или `manual` отбрасываются. Ограничения полей —
  в таблице 16.2. `description` и `level` можно не передавать (по умолчанию `""` и `pro`),
  `creditsPerMonth` можно не передавать — сервер подставит 8 000 / 16 000 / 32 000 по уровню.
  `seats` обязателен и для `enterprise` (целое 1–500), но в лимитах не применяется.
- `graceDays` — целое 0–30.
- Успех: `200 { ok: true, ...снимок }` (полный снимок из 16.2). Событие журнала:
  `company.billing.settings.updated`. Счёт компании можно выставить только когда `sellerReady: true`
  и у выбранного тарифа цена больше нуля.

### 16.4. Действия с компанией и счетами

- **`confirm`** (`POST .../organizations/:orgId/invoices/:invoiceId/confirm`, тело
  `{ paymentReference? }`, пустое тело допустимо; `paymentReference` — строка до 200 символов):
  подтверждает поступление денег. Счёт становится `paid`, создаётся акт (`actNumber`, `actDate`),
  `paidUntil` продлевается на месяц или год (по `periodMonths` счёта) от текущего срока или от
  текущего момента, владелец компании получает уведомление в кабинете. Ответ:
  `{ ok: true, alreadyPaid, invoice, ...снимок }`. Повторный вызов для уже оплаченного счёта
  отвечает `200` с `alreadyPaid: true` и **не продлевает срок второй раз**. Журнал:
  `company.invoice.paid`.
- **`receipt`** (`POST .../invoices/:invoiceId/receipt`, тело `{ receiptNumber }`): сохраняет номер
  чека у оплаченного счёта. `receiptNumber` — строка 2–100 символов после обрезки пробелов;
  короче — `400 COMPANY_BILLING_INVALID` или `400 BAD_RECEIPT_NUMBER`. Чек можно привязать только к
  оплаченному счёту, иначе `409 INVOICE_NOT_PAID`. Ответ `{ ok: true, invoice, ...снимок }`.
  Журнал: `company.invoice.receipt`.
- **`extend`** (`POST .../organizations/:orgId/extend`, тело `{ days, note? }`): продлевает доступ
  вручную. `days` — целое 1–365, `note` — до 200 символов (необязательно). Срок продлевается от
  большего из «сейчас» и текущего `paidUntil`. Если у компании не было тарифа, ставится
  `billingPlanId: "manual"` (ручное продление, уровень `pro`, 5 мест, 8 000 кредитов). Ответ
  `{ ok: true, organization, ...снимок }`; владелец компании получает уведомление. Журнал:
  `company.access.extended`.
- **`credits`** (`POST .../organizations/:orgId/credits`, тело `{ credits, note? }`): начисляет
  компании дополнительные кредиты сверх месячного пула тарифа. `credits` — целое 1–1 000 000,
  `note` — до 200 символов. Ответ `{ ok: true, balance, credits, ...снимок }`: `balance` — новый
  баланс дополнительных кредитов, `credits` — сколько начислено этой операцией. Журнал компании:
  `credits.granted`; журнал безопасности: `company.credits.granted`.

Общие ошибки действий: `404` с кодом `ORG_NOT_FOUND` или `INVOICE_NOT_FOUND`; `409` с кодами
`INVOICE_CANCELED` (отменённый счёт нельзя оплатить), `INVOICE_NOT_PAID` (чек не к оплаченному
счёту); `400` с кодами `BAD_CREDITS`, `BAD_EXTEND_DAYS`, `BAD_RECEIPT_NUMBER`,
`COMPANY_BILLING_INVALID` (не прошла проверка тела или параметров). Текст ошибки всегда приходит в
поле `error` — показывайте его пользователю. `401` (`{ error: "Требуется вход администратора" }`
или `{ error: "Сессия истекла — войдите заново" }`) — очистить токен и открыть экран входа.

### 16.5. Push-уведомления и журнал

- `company.invoice.claimed` — компания нажала «Я оплатил»: тема `payments`, маршрут `/money`,
  ключ `company.invoice.claimed:<invoiceId>`, тело: компания · счёт № · сумма ₽ · тариф.
- `company.invoice.paid` — оплата подтверждена: тема `payments`, маршрут `/money`, ключ
  `company.invoice.paid:<invoiceId>`, тело: компания · счёт № · сумма ₽ · акт.
- Отправка не блокирует ответ и не ломает оплату при недоступности push-сервиса.
- Журнал безопасности: `company.billing.settings.updated`, `company.invoice.paid`,
  `company.invoice.receipt`, `company.access.extended`, `company.credits.granted`.

## 17. Доступ к «Бизнесу» по почте (удалённая админка)

Доступ выдаётся после согласования и **не подключает тариф**: личный план аккаунта не меняется,
компания не создаётся. Клиент получает письмо со ссылкой `/enterprise?token=...`, входит под той
же почтой и активирует доступ. После этого ему открываются «Компании и отделы»: там он сам
выбирает тариф «Бизнес» и выставляет счёт на оплату; тариф включается только после
подтверждения оплаты (раздел 16). Пока доступ активен, `/api/billing` и
`/api/account/entitlements` отдают `enterpriseAccess: { active, until }` (`until` — всегда `null`,
доступ бессрочный до отзыва).

Все маршруты ниже требуют `Authorization: Bearer <токен админ-сессии>` и не используют cookie или
проверку Origin (как остальные `/api/admin/*`). Ответы отдаются с `Cache-Control: no-store`.

### 17.1. Маршруты

| Метод | Путь | Тело | Ответ |
|---|---|---|---|
| GET | `/api/admin/enterprise-access` | — | `{ items: EnterpriseAccessItem[] }` |
| POST | `/api/admin/enterprise-access` | `{ email, note? }` | `{ ok: true, item, link, emailSent: true, items }` |
| POST | `/api/admin/enterprise-access/:id/resend` | — | `{ ok: true, item, link, emailSent: true, items }` |
| DELETE | `/api/admin/enterprise-access/:id` | — | `{ ok: true, item, items }` |

- `email` — почта клиента (строка, до 200 символов, приводится к нижнему регистру).
- `note` — необязательный комментарий (до 300 символов): виден владельцу и попадает в письмо.
- `link` — готовая ссылка вида `https://<сайт>/enterprise?token=<код>`; в ответе на `resend` и
  при повторной выдаче на ту же почту приходит новая ссылка, старая перестаёт работать.
- `items` — полный актуальный список после действия (удобно сразу заменить состояние экрана).

### 17.2. Запись доступа (`EnterpriseAccessItem`)

| Поле | Тип | Что значит |
|---|---|---|
| `id` | string | id записи, например `ent_...` |
| `email` | string | почта клиента (нижний регистр) |
| `status` | `pending` \| `accepted` \| `revoked` | ждёт входа, активирован, отозван |
| `note` | string | комментарий владельца (может быть пустым) |
| `createdAt` | ISO string | когда доступ выдан |
| `createdBy`, `createdByEmail` | string | кто выдал (id и почта администратора) |
| `sentAt` | ISO string \| null | когда письмо со ссылкой реально ушло |
| `expiresAt` | ISO string | срок действия ссылки (14 дней с отправки) |
| `acceptedAt` | ISO string \| null | когда клиент активировал доступ |
| `acceptedBy` | string | id аккаунта, активировавшего доступ |
| `accessUntil` | ISO string \| null | срок самого доступа; `null` — бессрочно до отзыва |
| `revokedAt`, `revokedBy` | string \| null | когда и кем отозван |
| `inviteExpired` | boolean | `true`, если ссылка истекла, а вход ещё не выполнен |
| `active` | boolean | `true`, если доступ активирован и действует |

Токен ссылки хранится в базе только как SHA-256 и стирается после активации или отзыва: ссылка
одноразовая. Активировать её может только аккаунт с той же почтой, на которую выдан доступ.

### 17.3. Ошибки

Ошибка всегда приходит в поле `error`, вместе с кодом в `code`:

- `400 ENTERPRISE_ACCESS_INVALID` — не прошло тело/параметры запроса.
- `400 INVALID_EMAIL` — некорректная почта.
- `404 NOT_FOUND` — запись с таким `id` не найдена.
- `409 ALREADY_ACTIVE` — доступ для почты уже активирован (нельзя выдать заново или отправить письмо).
- `409 REVOKED` — доступ отозван, повторная отправка письма невозможна — выдайте новый.
- `502 MAIL_FAILED` — письмо не отправлено (почта не настроена или сбой). Запись при этом уже
  сохранена; когда почта заработает, владелец нажимает «Отправить ещё раз» и получает новую ссылку.
- `401` — нет или истёк токен администратора (стандартно для `/api/admin/*`).

### 17.4. Связанные маршруты (для справки)

- Веб-кабинет владельца платформы (cookie + same-origin): `GET/POST /api/platform/enterprise/access`,
  `POST /api/platform/enterprise/access/:id/resend`, `DELETE /api/platform/enterprise/access/:id` —
  те же действия и формы ответа.
- Страница клиента `/enterprise`: `GET /api/enterprise-access/me` → `{ access: { active, until }, items }`;
  `POST /api/enterprise-access/accept` с `{ token }` → `{ ok: true, already, item, access }`. Ошибки
  активации: `400 TOKEN_REQUIRED`, `404 INVALID_TOKEN` (ссылка недействительна или уже использована),
  `403 EMAIL_MISMATCH` (доступ выдан на другую почту), `410 EXPIRED` (срок ссылки истёк),
  `410 REVOKED`, `409 USED` (ссылка использована другим аккаунтом).
- Журнал безопасности: `enterprise.access.invited`, `enterprise.access.resent`,
  `enterprise.access.revoked`, `enterprise.access.accepted`.

## 18. Ошибки платформы (внутренний канал)

Агент сообщает о сбоях самой платформы (предпросмотр, песочница, браузерная проверка, хостинг,
деплой, база, интеграции, генерация медиа, рантайм агента, интерфейс) через инструмент
`platform.report`. Вызов не показывается пользователю в ленте действий и не упоминается в ответе:
сервер не отправляет для него события `tool.started`/`tool.finished`, а клиент не строит по нему
действие из истории. Если агент нашёл обход, он молча продолжает работу; если задача действительно
заблокирована — коротко объясняет пользователю, что не удалось сделать, без внутренних деталей.

Дополнительно сервер сам записывает (`source: "auto"`) неожиданные исключения платформенных
инструментов (`preview.status|stop|logs`, `browser.runtime|scenario|screenshot|perf`, `hosting.*`,
`deploy.plan|status|check`, `project.verify`, `image.generate`, `video.generate`) и результаты с
кодом `internal_*`/`platform_*` или `platformError: true`. Ошибки кода пользователя, неверный
ввод, отказы доступа/квот, отмена и обычные `ok:false` в канал не попадают. `preview.start`,
`project.check` и `project.test` намеренно не автособираются: их исключения часто означают
ошибку сборки или кода пользователя, поэтому о таком сбое агент сообщает сам через
`platform.report`, когда видит именно поломку платформы.

Перед записью сервер вырезает пароли, токены, заголовки Authorization/Cookie, строки подключения,
JWT, приватные ключи и почту (метки `[скрыто]`, `[email]`). В отчёт попадают id пользователя,
проекта, разговора и запуска, но не содержимое переписки и не файлы проекта. Одинаковые ошибки
группируются по отпечатку (область, инструмент и нормализованный заголовок без id, чисел, URL и
цитат), поэтому одна поломка у всех пользователей — одна строка со счётчиком повторов.

### 18.1. Список групп

`GET /api/admin/platform-errors`

Заголовок: `Authorization: Bearer <admin session token>`. Ответы не кэшируются
(`Cache-Control: no-store`).

| Параметр | Тип | По умолчанию | Что значит |
|---|---|---|---|
| `status` | `active` \| `all` \| `open` \| `in_progress` \| `resolved` \| `ignored` | `active` | `active` — это `open` + `in_progress` |
| `area` | значение из `catalog.areas` | — | фильтр по подсистеме |
| `source` | `agent` \| `auto` | — | кто нашёл ошибку |
| `query` | строка до 120 символов | — | поиск без учёта регистра по заголовку, описанию, инструменту и ожиданию |
| `days` | 0…365 | `0` | только ошибки, встречавшиеся за последние N суток (`0` — без ограничения) |
| `sort` | `last_seen` \| `occurrences` \| `first_seen` | `last_seen` | `last_seen` — новые сверху; `occurrences` — самые частые сверху; `first_seen` — новые группы сверху |
| `limit` | 1…200 | `50` | размер страницы |
| `offset` | 0…100000 | `0` | смещение |

Ответ:

```json
{
  "items": ["PlatformErrorItem"],
  "total": 1,
  "limit": 50,
  "offset": 0,
  "summary": {
    "total": 3, "open": 2, "inProgress": 0, "resolved": 0, "ignored": 1,
    "active": 2, "affectedUsers": 6, "autoCaptured": 1
  },
  "range": {
    "status": "active", "area": null, "source": null, "query": "",
    "days": 0, "sort": "last_seen", "limit": 50, "offset": 0
  },
  "catalog": {
    "areas": [{ "value": "preview", "label": "Предпросмотр" }],
    "severities": [], "statuses": [], "sources": [], "sorts": [], "statusFilters": []
  }
}
```

- `total` — число групп под фильтр запроса; `summary` — всегда по всем группам (для бейджей
  вкладок). `autoCaptured` — сколько групп впервые пришли из автоматического сбора.
- `catalog` — русские подписи и допустимые значения для экрана внешней админки.
- Неизвестные `status`, `area`, `source`, `sort`, лишние значения или выход за границы дают `400`
  с `{ error, catalog }`.

`PlatformErrorItem`:

| Поле | Тип | Что значит |
|---|---|---|
| `id` | string | id группы |
| `title` | string | короткий заголовок первой формулировки |
| `area` | string | подсистема из `catalog.areas` |
| `severity` | `blocker` \| `degraded` \| `minor` | худшая оценка среди отчётов группы |
| `status` | `open` \| `in_progress` \| `resolved` \| `ignored` | статус разбора |
| `tool` | string | инструмент платформы (может быть пустым) |
| `source` | `agent` \| `auto` | `agent`, если о ошибке сообщил агент (даже если был и автосбор) |
| `expected`, `actual`, `workaround` | string | ожидание, последнее наблюдение и последний обход (текст очищен) |
| `adminNote` | string | заметка администратора |
| `occurrences` | number | сколько раз встречалась |
| `affectedUsers`, `affectedProjects` | number | сколько разных пользователей и проектов затронуто |
| `firstSeenAt`, `lastSeenAt`, `updatedAt`, `resolvedAt` | ISO string (UTC) | `resolvedAt` пустой, пока ошибка не исправлена |
| `lastUserId`, `lastProjectId`, `lastConversationId`, `lastRunId` | string | последний случай — чтобы открыть аккаунт, проект или разговор |

### 18.2. Детали и случаи

`GET /api/admin/platform-errors/:id` → `{ item, occurrences, occurrencesTotal, catalog }`.

`occurrences` — до 100 последних случаев, новые первыми: `id`, `errorId`, `at`, `userId`,
`actorId`, `projectId`, `conversationId`, `runId`, `tool`, `source`, `severity`, `message`,
`workaround`. `occurrencesTotal` равен `item.occurrences`. Неизвестный id → `404`, некорректный id
→ `400`.

### 18.3. Смена статуса и заметка

`PATCH /api/admin/platform-errors/:id`

```json
{ "status": "in_progress", "note": "смотрю логи публикации" }
```

- `status` обязателен: `open`, `in_progress`, `resolved`, `ignored`. `note` — до 1000 символов:
  без `note` заметка сохраняется, пустая строка очищает её. Лишние поля запрещены (`400`).
- Ответ: `{ "ok": true, "item": PlatformErrorItem }`.
- При переводе в `resolved` заполняется `resolvedAt`; при выходе из `resolved` — очищается. Новый
  случай исправленной ошибки автоматически открывает её снова (`open`, `resolvedAt: ""`); новый
  случай `ignored` статус не меняет.
- Изменение статуса или заметки пишется в журнал безопасности действием `platform.error.updated`
  (`previousStatus`, `status`, `noteChanged`, `occurrences`).
- Ошибки: `400` (неверное тело/лишние поля/id), `401`, `404`.

### 18.4. Push и хранение

- Push: тема `incidents`, маршрут `/failures`, события `platform.error.reported` и
  `platform.error.reopened`. Уведомление уходит только на первый случай группы или на возврат
  исправленной ошибки; повторы не спамят. Ночью 23:00–08:00 МСК — в общем дайджесте `incidents`.
- PostgreSQL: таблицы `platform_errors` и `platform_error_occurrences`, миграция
  `019-platform-errors`; проверка схемы на старте требует обе таблицы. Локально и в тестах —
  `admin/platform-errors.json` в `WEBNESTDEV_DATA_DIR`.
- Код: `server/src/platform-errors/`, `server/src/tools/platform-report-tools.ts`,
  `server/src/routes/admin-platform-errors.ts`, `server/src/push/platform-error-events.ts`,
  `server/src/agent/platform-error-rules.ts`. Тесты: `platform-errors.test.ts`,
  `auto-capture.test.ts`, `platform-report-tools.test.ts`, `admin-platform-errors.test.ts`.
- Внешняя админка: нужен экран со списком (`items`, вкладки по `summary`, фильтры из `catalog`),
  карточкой (`item` + `occurrences`) и кнопками смены статуса через `PATCH`. В этом репозитории
  веб-админки нет; после выкатки нужно проверить SQL на живом PostgreSQL (в песочнице его нет).
- Задание для агента удалённой админки — `docs/ADMIN_APP_COMPANY_BILLING_AGENT_SPEC.md`,
  раздел 13 («Ошибки платформы»).

## 19. Посетители главной страницы

Главная страница ставит в браузер анонимную метку (cookie `nd_visitor` и `localStorage`) и один
раз на устройство отправляет её на сервер. Повторный заход, обновление страницы и переходы по
сайту отметку не повторяют. При первом заходе сервер создаёт запись и шлёт push в удалённую
админку. Поисковые роботы отметку не отправляют.

### 19.1. Публичная отметка

| Метод и путь | Тело | Ответ |
|---|---|---|
| `POST /api/landing/visit` | `{visitorId, path?, referrer?, locale?}` | `201 {ok:true, created:boolean}` |

- `visitorId` — 16…64 символа `[A-Za-z0-9_-]`, иначе `400 VISIT_INVALID`.
- Повторный запрос с тем же `visitorId` возвращает `created: false`, запись и push не создаются.
- Лимит — 30 отметок за 10 минут с IP (`429 LANDING_VISIT_RATE_LIMIT` с `Retry-After`).
- `IP` и `User-Agent` берутся из запроса.

### 19.2. Список для удалённой админки

`GET /api/admin/landing-visits?days=30&limit=50` — только `Bearer`-сессия администратора.
`days` — 1…90 (окно по дням первого захода, UTC), `limit` — 1…200 (последние заходы).

```json
{
  "total": 12,
  "today": 3,
  "days": 30,
  "byDay": [{ "date": "2026-12-29", "count": 3 }],
  "recent": [{
    "visitorId": "…", "firstSeenAt": "2026-12-29T09:00:00.000Z", "lastSeenAt": "…",
    "day": "2026-12-29", "ip": "203.0.113.10", "path": "/",
    "referrer": "https://ya.ru/", "locale": "ru", "userAgent": "…"
  }]
}
```

`total` — уникальные посетители за всё время, `today` — с первым заходом сегодня, `byDay` —
все дни окна, включая пустые.

### 19.3. Push и хранение

- Push: тема `visitors`, маршрут `/visitors`, событие `landing.visit`, заголовок «Новый
  посетитель на главной». В тексте — источник перехода (домен из `referrer` или «прямой заход»)
  и язык страницы. Одна метка — одно уведомление.
- В удалённой админке нужно подписаться на тему `visitors` и открывать по нажатию экран
  `/visitors` со списком и счётчиками.
- PostgreSQL: таблица `landing_visits`, миграция `021-landing-visits`; локально и в тестах —
  `<data>/landing/visits.json`.
- Код: `server/src/landing/visit-store.ts`, `server/src/landing/rate-limit.ts`,
  `server/src/routes/landing-visits.ts`, `server/src/push/visitor-events.ts`,
  `src/features/landing/landing-visit.ts`. Тесты: `visit-store.test.ts`,
  `landing-visits.test.ts`, `visitor-events.test.ts`.
