# Production deployment

## Where production runs

The production VM and the Docker containers on it live in **MWS (МТС Web Services, `mws.ru`)**, not in Yandex Cloud. The VM runs Docker Compose, the `webnestdev-server` container, Postgres and the sandbox/preview containers started through the mounted Docker socket. Yandex Cloud is used only for optional integrations (Yandex Search API, Yandex ID sign-in, Postbox) and for the object-storage keys a project may need — not for hosting. Keep this in mind when changing deploy scripts, firewall rules, disk or backup settings: they act on an MWS VM.

## Runtime topology

```
Internet
  |
  | HTTPS :443
  v
Caddy / nginx
  |-- HTTP :8787 -> WebNestDev Fastify (панель, /api, /ws)
  |-- HTTP :8788 -> дверь публичных предпросмотров (отдельный процесс)
                        |
                        +--> state/preview state -> API по 127.0.0.1:8787 (внутренний токен)
                        +--> Docker -> контейнер предпросмотра

контейнер проекта (webnestdev-preview)
  |-- HTTPS/HTTP наружу -> egress-прокси :3128 (тот же контейнер, что и API, allowlist)
  |-- прямой сокет наружу -> REJECT (DOCKER-USER на хосте, deploy/scripts/egress-firewall.sh)
```

Оба порта — один контейнер `webnestdev-server` с двумя процессами: API и дверь предпросмотра
(пункт 6.1 плана масштабирования, `server/preview-door-run.sh`). Разделение включается
`PREVIEW_DOOR_SEPARATE=1` (по умолчанию в compose) и выключается значением `0` или старым образом:
тогда дверь снова живёт внутри API. Зачем два процесса: соединения открытых вкладок и HMR-сокеты
держит именно дверь, и в общем процессе они ели бы память и файловые дескрипторы панели.
`PREVIEW_DOOR_SEPARATE=1` сама дверь не поднимет — второй процесс запускает супервизор в
контейнере, а API в этом режиме свой слушатель не открывает.

## Required production environment

- `NODE_ENV=production`
- `WEBNESTDEV_STORAGE=postgres` (or explicitly `json` for a single-VM install that keeps files in `WEBNESTDEV_DATA_DIR`)
- `WEBNESTDEV_ALLOWED_ORIGINS=https://your-domain.example`
- `DATABASE_URL=postgres://...` when `WEBNESTDEV_STORAGE=postgres`
- An unknown `WEBNESTDEV_STORAGE` value (including the old `ydb`) now stops startup instead of silently writing JSON files.
- GitHub OAuth URLs must use HTTPS when OAuth credentials are enabled.
- **Phone/SMS login is permanently out of scope (10.11.2026).** `/api/auth/phone/*` remains
  disabled; no SMS provider is needed and `PHONE_AUTH_ENABLED` must not be enabled. The legacy
  `verify_sms` step may still print `SMS-CHECK=key-unreadable`; that is expected and is **not**
  a deployment failure or a task. The Yandex service-account key remains useful for Postbox
  mail, but its SMS readiness is no longer a launch criterion. See `AGENTS.md` for the product
  decision; the old SMS details are archived in [AUTH_PRODUCTION_PLAN.md](AUTH_PRODUCTION_PLAN.md).

The server intentionally fails fast in production when the allowed-origin list is missing or contains localhost.

## Ключи сервера: панель вместо правки .env

Ключи самого сервиса — GitHub OAuth (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`), Yandex Cloud
(`YANDEX_CLOUD_ID`, `YANDEX_FOLDER_ID`, `YANDEX_SA_KEY`), модель платформы
(`PLATFORM_AI_*`), оплата (Robokassa) и почта платформы (`MAIL_*`, Yandex Cloud Postbox) — вводятся
в панели: **Настройки → Ключи сервера**. Это ответ на вопрос «как
прокинуть ключи на продакшен»: заходить на ВМ и править `.env` больше не нужно, и перезапуск тоже.

- Значения лежат в `WEBNESTDEV_DATA_DIR/platform/env.json` — вне каталога кода, поэтому
  переживают выкатку (каталог кода заменяется, `DATA_DIR` — нет) — и зашифрованы тем же ключом
  `WEBNESTDEV_ENCRYPTION_KEY`, что и подключения интеграций. В браузер значения не возвращаются:
  список показывает форму (`sk-…f3a2`, `строк: 23`) и источник (панель / `.env` / не задан).
- Ключ из панели важнее переменной окружения и читается на каждый запрос, поэтому вход через
  GitHub и почта начинают работать сразу после сохранения. Пустое поле возвращает ключ к
  значению из `.env` — «как было», без правки файла на ВМ.
- **Кому открыта панель.** Только администратору, которого называют в окружении:
  `WEBNESTDEV_ADMIN_EMAILS=you@example.com` (через запятую) или `WEBNESTDEV_ADMIN_USER_IDS=…`.
  Это значение читается только из окружения и намеренно не хранится в панели: редактор ключей,
  который сам себе выдаёт доступ, — не замок. Пока список пуст, вкладка показывает это и
  подсказывает переменную, вместо того чтобы открыть ключи первому зарегистрированному аккаунту.
  В выкатке адрес администратора передаётся секретом `WEBNESTDEV_ADMIN_EMAILS` (workflow кладёт
  его в `.env` на ВМ и переносит при пересборке `.env`).
- **Загрузка `.env` и вставка полем.** Панель принимает и отдельные поля, и целый файл (или
  перетаскиванием, или вставкой текста). Понимаются `export`, комментарии, одинарные и двойные
  кавычки, CRLF из Windows, значение в кавычках на нескольких строках, JSON authorized key,
  склеенный в одну строку с литеральными `\n`, и JSON, куда при копировании попали настоящие
  переносы строк внутри `private_key` — такой ключ чинится при сохранении и хранится уже
  каноническим JSON. Плохая строка не отменяет остальные: ответ перечисляет, что сохранено, что
  возвращено к `.env` и что пропущено с причиной (`NODE_ENV — изменяется при выкладке`).
- **GitHub OAuth.** Callback в настройках OAuth-приложения:
  `https://<домен панели>/api/github/callback`; `GITHUB_FRONTEND_URL` — `https://<домен панели>/`.
  `GITHUB_CALLBACK_URL` и `GITHUB_FRONTEND_URL` можно не задавать: адрес выводится из домена, на
  котором открыта панель. Ротация секрета — «Generate a new client secret» на GitHub, вставить
  новое значение в панель; старый секрет перестаёт работать сразу после этого.
- **VK ID.** Для кнопки «Войти через VK ID» создайте веб-приложение в сервисе авторизации
  VK ID (`https://id.vk.ru`), укажите базовый домен панели и доверенный redirect URL
  `https://<домен панели>/api/auth/vk/callback`, затем вставьте `VK_CLIENT_ID` в панель
  «Ключи сервера». Публичному приложению больше ничего не нужно; конфиденциальному — ещё
  `VK_SERVICE_TOKEN` и IP сервера в списке разрешённых. Самозанятый регистрирует профиль
  бизнеса как «Физическое лицо → Самозанятый» и подтверждает его через Госуслуги, Сбер ID
  или T-ID в течение 60 дней. Подробности — [AUTH_PRODUCTION_PLAN.md](AUTH_PRODUCTION_PLAN.md#vk-id-sign-in).
- **Yandex Cloud.** `YANDEX_CLOUD_ID=b1g…` и `YANDEX_FOLDER_ID=b1g…` — поля панели. Ключ
  сервисного аккаунта вставляется в `YANDEX_SA_KEY` файлом authorized key целиком (многострочным —
  поле это выдерживает) либо указывается путь внутри контейнера в `YANDEX_SA_KEY_FILE`
  (`/var/lib/webnestdev/secrets/yandex-sa-key.json`).  Ключ предпочтительнее готового IAM-токена:
  токен живёт около 12 часов, ключ сервер обменивает на свежий сам.
- **Почта платформы (Yandex Cloud Postbox).** Письма об оплате, предупреждение о списании и
  обращения поддержки: сервисный аккаунт с ролью `postbox.sender`, API-ключ с областью
  `yc.postbox.send` (идентификатор ключа — логин SMTP, секрет — пароль), адрес отправителя на
  подтверждённом по DKIM домене. Пошаговая настройка — [MAIL.md](MAIL.md). Без почты
  автопродление не включается: предупреждение о списании обязательно (376-ФЗ).
- **Если ключи заданы в GitHub Secrets.** GitHub **не даёт создать секрет или переменную с
  префиксом `GITHUB_`** — он зарезервирован под служебные значения (`GITHUB_TOKEN` и другие), и
  поле имени просто не сохраняется. Поэтому в настройках репозитория ключи GitHub OAuth
  называются `GH_OAUTH_CLIENT_ID` и `GH_OAUTH_CLIENT_SECRET` (секреты), `GH_CALLBACK_URL` и
  `GH_FRONTEND_URL` (переменные) — workflow сам записывает их в `.env` как `GITHUB_CLIENT_ID`,
  `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL`, `GITHUB_FRONTEND_URL`. Вместе с ними workflow
  передаёт `YANDEX_CLOUD_ID`, `YANDEX_FOLDER_ID`, `WEBNESTDEV_ADMIN_EMAILS`,
  `WEBNESTDEV_ADMIN_USER_IDS` в `.env` на ВМ
  (`PLATFORM_ENV_FILE` в [`deploy/scripts/vm-deploy.sh`](../deploy/scripts/vm-deploy.sh)); пустой
  секрет ничего не стирает. Это удобно для чистой ВМ, но не обязательно: те же значения,
  введённые в панели, важнее и переживают любую выкатку.

## PostgreSQL

The server creates its required tables on startup with `CREATE TABLE IF NOT EXISTS`. Persistent application metadata is stored in PostgreSQL; the local filesystem remains for the sandbox workspace itself.

### Current two-node pre-production layout: system PostgreSQL on node-1

The single-VM `docker-compose.yml` still defines a `postgres` service, but the node-specific
overrides in [`deploy/node1/docker-compose.override.yml`](../deploy/node1/docker-compose.override.yml)
and [`deploy/node2/docker-compose.override.yml`](../deploy/node2/docker-compose.override.yml) use the
**host system cluster**. As tested on 2026-11-08:

- **node-1** (`10.0.0.4`): PostgreSQL 17.11, cluster `17/main`, port `5433`, primary after the
  final test. HAProxy listens on `:5432` and forwards to `127.0.0.1:5433`; the API reaches it
  through `host.docker.internal:5432`. GlusterFS volumes `sandboxes`, `sites` and `data` are
  mounted at the same host paths as on `node-2`, and node-1 runs Caddy, the API, docker-broker
  and `node1-runner`.
- **node-2** (`10.0.0.5`): GlusterFS peer with the same mounts and HAProxy on `:5432` pointing
  to the primary. During the test its PostgreSQL `17/main` ran on port `5433` as a streaming
  standby; API/Caddy/runner were verified. It is **currently powered off after the test**;
  production HA will turn it on permanently later. 18 projects are in the replicated database
  and shared storage. `WEBNESTDEV_AUTO_MOVE_PROJECTS=1` remains enabled for projects pinned to
  a node that is unavailable.
- The old container `src-postgres-1` is stopped. Its volume `src_postgres-data` still exists and
  was deliberately not deleted; do not remove it until the old data has been checked and backed
  up.

The public address is separate from these internal addresses: `178.236.27.102` is the MWS
external address `ea-webnestdev` attached to NLB `webnestdev-nlb-main`, with Caddy on
node-1 (`10.0.0.4`) and node-2 (`10.0.0.5`) as backends. Node-1's management address is
`2.59.83.250` (`ea-webnestdev-admin`). Node-2 has no stable external management address:
its MWS NAT changes, so use `10.0.0.5` through the ProxyCommand on node-1, or read the current
NAT from the MWS API when node-1 is down. Management addresses must not be used in DNS.

Both failover directions were tested on 08.11.2026: with `node-1` off, node-2 completed fencing,
promotion, API/Caddy startup and served `/api/ready=200`; with `node-2` off, node-1 did the same
and served `https://nestdev.ru=200`. On 10.11.2026 the current HA code was installed on both
nodes and the planned switchover was exercised in both directions (`node-1 → node-2 → node-1`),
with rejoin and a cold start of node-2. The destructive drill was repeated with the current code
on 10.11.2026, but only with a temporary Gluster `quorum-type=none`: automatic storage-quorum
and node-1 automount remain broken. This is not a full production HA yet: automatic failback is
not implemented and there is no third witness/quorum. `node-2` is the second production node, currently powered off only because the
pre-production HA setup is not launched yet and the VM costs money while it is on; its data and
configuration are not test data. Ingress is the MWS NLB on the existing `178.236.27.102`, so DNS
does not switch between VMs; with node-2 off only node-1 is a healthy backend until production HA
is enabled.
Details are in
[HA_BIDIRECTIONAL_PLAN.md](HA_BIDIRECTIONAL_PLAN.md). A known startup trap was observed during the first promotion: if the API
starts before PostgreSQL is out of recovery, it initializes storage in read-only mode and hangs
until the API container is restarted. Before starting the API after promotion, verify
`pg_is_in_recovery() = f`; the startup sequence still needs an explicit gate.

**HA scripts are not part of the image deploy.** The application image only replaces API/broker
containers. `switchover.py`, `control.py`, `failover.py` and the start-guard live in
`/opt/webnestdev-ha` and are installed by `deploy/ha/install-node1.sh` /
`deploy/ha/install-node2.sh`. If a VM checkout is stale, installing from it silently restores an
old controller without switchover support. Copy the current `deploy/ha` from the working tree or
release bundle to both VMs, run the installers, restart both failover units, and verify
`switchover.py`/`control.py` plus `HA_CONTROL_PATH` before the launch drill.

Check the live state with:

```bash
sudo pg_lsclusters
sudo -u postgres psql -p 5433 -Atc 'select pg_is_in_recovery();'
sudo ss -ltnp | grep -E ':(5432|5433)\b'
```

The backup shell now supports both `PG_MODE=container` and the host system cluster; on `node-1` the
`auto` mode selects the system cluster because the `postgres` container is stopped. On 2026-11-08
the updated script was run manually over SSH against the system cluster: `backup`, `check` and
`restore-drill` succeeded, and the restore produced 55 tables in a scratch database (then removed
it). The scheduled GitHub Actions run with this script is still pending commit/push. Details:
[`POSTGRES_BACKUP.md`](POSTGRES_BACKUP.md).

For an existing installation that still has JSON metadata, run from `server/` with `WEBNESTDEV_STORAGE=postgres` and `DATABASE_URL` set:

```bash
npm run migrate:json-to-ydb
```

The migration is idempotent and uses UPSERTs. It covers users, sessions, projects, conversations, providers, GitHub, Yandex, database connections, encrypted project secrets and the secret audit journal; platform keys stay in `platform/env.json` and are used by both backends.

A daily logical backup of this database goes to the platform bucket, is checked for freshness, and is restored into a scratch database once a month. Setup, key layout, retention and the restore drill are in [POSTGRES_BACKUP.md](POSTGRES_BACKUP.md). A backup that has never been restored is not considered a backup. The tested path for the current host system cluster is `PG_MODE=system` (or `auto`); on 2026-11-08 it produced a dump and a successful restore drill with 55 tables.

## Docker

Build from the repository root:

```bash
docker build -f server/Dockerfile -t webnestdev:production .
```

The image contains the built Vite frontend, Fastify server, Chromium for browser inspection, and Docker CLI for the current sandbox architecture.

Do not expose the Docker socket publicly. The current socket-based sandbox is an interim architecture; the production target is a dedicated sandbox worker.

## Remote runner node (stages 3.2–3.3)

The API can execute a project on a separate machine instead of its own Docker daemon. The runner
is the same image with a different command, no database, no platform/payment keys and no access
to `.env` secrets:

```bash
# on the runner machine
WEBNESTDEV_RUNNER=1 \
WEBNESTDEV_NODE_ID=node-2 \
WEBNESTDEV_SANDBOX_DIR=/srv/webnestdev/sandboxes \
WEBNESTDEV_SANDBOX_HOST_DIR=/srv/webnestdev/sandboxes \
WEBNESTDEV_PREVIEW_CACHE_DIR=/var/lib/webnestdev/preview-cache \
WEBNESTDEV_PREVIEW_CACHE_HOST_DIR=/var/lib/webnestdev/preview-cache \
WEBNESTDEV_SHARED_SANDBOX=1 \
RUNNER_TOKEN='<the same 32+ character secret as the API>' \
RUNNER_BIND=0.0.0.0 RUNNER_PORT=8790 \
RUNNER_PREVIEW_BIND=0.0.0.0 RUNNER_PREVIEW_HOST=10.0.0.12 \
node server/dist/runner/main.js
```

For local development the same process starts with `npm run runner --workspace=server`. The
runner needs a working Docker CLI/socket (the API's Docker broker is only for the API host), the
sandbox image (`SANDBOX_IMAGE`, default `node:26-bookworm`) and the project workspace.
`WEBNESTDEV_RUNNER=1` tells the shared image entrypoint not to prepare API data or secrets; without
it every restart would recursively `chown` the shared workspace. The runner container has the Docker
socket, which is root-equivalent on that machine; keep the machine dedicated to the runner and do
not mount the API's data, secrets or `.env` into it. If `PREVIEW_NETWORK` is set explicitly on the
API, set the same `PREVIEW_NETWORK` on the runner; otherwise the runner picks a network containing
`preview` and refuses the database/API network. `RUNNER_PREVIEW_NETWORK` is only the policy
allowlist for unusual names; setting `PREVIEW_NETWORK` covers both selection and policy.

**The hot workspace must be shared.** The API reads files, builds the project's file context and
serves static previews; the runner executes containers. Both must see the same absolute path
with the same files. Mount one POSIX filesystem (NFS/GlusterFS/cloud file share) at the same path
on both machines and set `WEBNESTDEV_SHARED_SANDBOX=1` on **both**. The API refuses to open a
remote project without this flag and also refuses to create an empty local directory when the
mount is missing, so a broken mount fails clearly instead of showing an empty project. File
permissions must allow the API's uid and the container uid 1000 to write (`chown` is attempted;
on NFS use matching UID/GID or `all_squash` with writable permissions). Do not use two local
disks — the API would write one copy and the runner would execute another.

On the API set the same token and either register the node with the admin API or declare it once
the environment (entries are idempotent; the heartbeat supplies real capacity):

```bash
WEBNESTDEV_RUNNER_TOKEN='<same secret>'
WEBNESTDEV_SHARED_SANDBOX=1
WEBNESTDEV_REMOTE_NODES='[{"id":"node-2","address":"10.0.0.12:8790"}]'
# optional: move projects off a node that has been offline for the freshness window
WEBNESTDEV_AUTO_MOVE_PROJECTS=1
```

`POST /api/admin/nodes` (admin cookie) registers a runner at runtime with
`{"id":"node-2","address":"10.0.0.12:8790"}`; `GET /api/admin/nodes` shows capacity, heartbeat
age, project count, live previews per node and the nearest-rank p95 of preview starts in the last
30 minutes (`previewStarts.count/p95Ms/failures`). `POST /api/admin/nodes/:id/status` with `{"status":"draining","confirm":true}`
stops new placement; existing projects keep executing. `offline` removes the cached host and
returns a clear `NODE_UNAVAILABLE`/503 instead of falling back to the API machine. When
`WEBNESTDEV_AUTO_MOVE_PROJECTS=1`, opening a project whose node is offline/stale moves only its
pin to an eligible online node on the same shared workspace; it refuses while a preview or a long
job is active, so it never abandons a live container.

Network/firewall requirements:

- API → runner `8790/tcp` (JSON control API) and the private preview relay ports. The relay binds
to `RUNNER_PREVIEW_BIND`; `RUNNER_PREVIEW_HOST` is the address the API uses to reach it. Allow the
API host to the runner's private interface (ephemeral TCP range on Linux) and never expose either
port to the internet. A public preview still goes through the API's public-preview listener and
ticket; the relay is not a public endpoint.
- The runner's `/health` is public on the bind and only says `{ok,nodeId}`; all other endpoints
require `Authorization: Bearer $RUNNER_TOKEN`. Use a private network/VPN and TLS termination if
the network is not trusted; a shared secret alone is not a substitute for network isolation.
- The runner accepts only hardened `docker run` shapes (read-only, non-root, cap-drop ALL,
  no-new-privileges, CPU/memory/PID limits, project-only mounts) and only operates on containers
  carrying platform labels. It cannot `exec` into PostgreSQL or the API container even with the
  token.

Runner replies include observed memory/container counts; the API polls `/v1/status` every 30 s
(`WEBNESTDEV_RUNNER_HEARTBEAT_MS`) and writes `last_seen`. A failed poll does not invent a
heartbeat: the node becomes stale by the normal placement window. `RUNNER_REAP_ON_START=0`
disables the runner's cleanup of labelled preview/job containers on boot; set it only when you
know why orphans should survive a runner restart.

Verification without a second machine:

```bash
npm run test:broker
node --import tsx --test server/src/runner/*.test.ts
node --import tsx --test server/src/sandbox/remote-host-routing.test.ts
npx tsc -p server/tsconfig.json --noEmit
```

The code and protocol can be exercised locally; the stage acceptance criteria (a real project on
a second machine, 30 previews across two nodes, a node failure) still require the second VM.

## Sandbox and preview

Agent commands and the live preview run in containers started by the server through the mounted socket. Both mount the project directory from `WEBNESTDEV_SANDBOX_DIR`, and that path is resolved by the **Docker daemon on the VM**, not by the server process. The directory therefore has to exist on the host under exactly the same absolute path and be mounted into the server container the same way: `docker-compose.yml` does it with `SANDBOX_DIR` (default `/var/lib/webnestdev/sandboxes`), and [`deploy/scripts/make-env-vm.sh`](../deploy/scripts/make-env-vm.sh) writes the same path into `.env` and creates it. A named volume or a container-only path is not enough — the sandbox and preview containers would get an empty directory while the agent writes files into the server's own copy.

- Project directories are handed to the sandbox user, not just chmod-ed: the containers run as uid 1000. Before stage 2.2 the server wrote files as root, and the entrypoint still normalises ownership of legacy trees on the first start; after that the server also runs as 1000, so new files belong to the same user as the container. Files and directories are `chown`ed to 1000 (775/664, secrets 600); on a host where that is impossible, permissions fall back to 777/666 only so the container can still write. File ownership is what git checks: a repo whose `.git` belongs to root while git runs as 1000 answers `dubious ownership`, and writes to `.git/FETCH_HEAD` or `.git/index` fail with `Permission denied`. The `.git` tree is re-opened before every container command, and the command container carries `safe.directory=*` so a legacy root-owned repo is usable immediately. Vite caches under `node_modules` that were created by a non-container user are removed, since Vite cannot write into them and they are disposable.
An installation that predates the host path keeps its project files in the `webnestdev-data` volume; move them once with [`deploy/scripts/migrate-sandboxes.sh`](../deploy/scripts/migrate-sandboxes.sh) (`SANDBOX_DIR=/var/lib/webnestdev/sandboxes bash migrate-sandboxes.sh` from the deployment directory), otherwise existing projects open empty. An **image deploy does this itself**: `vm-deploy.sh` copies the volume into `SANDBOX_DIR` when that directory is still empty and says so when it is not (`MIGRATE_SANDBOXES=0` disables it).
- **Git inside the container works on a repo the server owns.** The worktree and `.git` belong to uid 1000 (the server chowns them), the agent's `git.commit` supplies the platform author (`NestDev Agent`) instead of requiring a `user.name` that project repos never had, and remote operations are not attempted from the container at all — `git.pull` and `git.push` run in the server process with the connected token (see those tools), because the container has no network and no credentials. `git.push` sends commits only when the user asked for it in the last message and confirmed the approval card; finishing a task never pushes.
- **The sandbox image is the full Node 26 image, not `-slim`.** It is the environment for the agent's commands, `npm install` and the preview container, and the agent's git tools run `git` inside it. Node 26 is the platform's own LTS, and it matters on its own: projects declare `"engines": { "node": ">=24" }`, and npm 10 on Node 22 died mid-install with `Exit handler never called!` and `ENOTEMPTY`, leaving `node_modules` without `.bin`. `node:26-bookworm-slim` has no git at all, so «Работа с Git» answered `/bin/sh: 1: git: not found` (exit 127) while the panel's history kept working (it uses isomorphic-git in the server process). The full image is buildpack-deps based: it brings git, `make` and a C compiler, so native `npm install` and git-URL dependencies work too. It costs about 1 GB on disk instead of ~330 MB; the deploy pre-pulls it best-effort (`SANDBOX_IMAGE`, default in `server/src/sandbox/config.ts`), and a host that wants the small image back builds its own slim+git image and sets `SANDBOX_IMAGE` to it — the platform does not assume git exists and says so in the tool error instead of returning the shell's answer as repository state. The npm cache is pointed at `/workspace/node_modules/.cache/npm` rather than `$HOME/.npm`: `/tmp` is a 256 MB tmpfs and a few hundred packages overflow it, while the project disk does not (`node_modules` is excluded from cold-tier archives and installed by the preview on demand). Dependency installation also has its own time limit: `NPM_INSTALL_TIMEOUT_MS` (default 10 minutes, clamped to 30) instead of the 120-second command limit, because a tree of a few hundred packages does not fit in two minutes. The same limit applies to the preview's automatic install, so `preview.start` and `npm.install` agree.
- The two paths are kept apart in code, not assumed equal. The server writes projects into `WEBNESTDEV_SANDBOX_DIR`, while every container mount uses `WEBNESTDEV_SANDBOX_HOST_DIR` (same value by default) — so a sandbox directory that is *not* mounted at the same absolute path in the server container can still be made to work by naming its host path. A relative path is reported as a failure instead of being passed to `docker run -v`, where it would silently resolve against the host root.
- **`node_modules` is node-local, not shared.** `PREVIEW_CACHE_DIR` (default `/var/lib/webnestdev/preview-cache`) is mounted at the same absolute path into the server and the Docker broker, and into each command/preview container as `/workspace/node_modules`. The source project stays on `SANDBOX_DIR`/Gluster. The cache is created by the server (or runner) as uid 1000, so Docker never creates a root-owned mount source, and the broker policy accepts it only at `/workspace/node_modules` and only read-write. A project moved to another node gets a cold cache and installs once there. `WEBNESTDEV_PREVIEW_CACHE_TTL_DAYS` (default 30) controls cleanup; the server and each runner delete idle project caches every six hours. Set `WEBNESTDEV_PREVIEW_CACHE=0` to fall back to the old in-project `node_modules` during a rollout.
- **The path contract is checked, not trusted.** At startup the server writes a marker file into the sandbox directory and asks a container to read it back through the same mount a command uses; the result stays in `GET /api/health` under `sandbox.mount` and in the startup log. `docker compose exec -T webnestdev-server node server/dist/scripts/sandbox-selfcheck.js` runs the check on demand and prints both directories plus a machine-readable `SANDBOX-MOUNT=` verdict (`ok`, `mismatch`, `image`, `docker`, `disk`). This exists because the reverse of it is what happened in practice: the VM ran a `docker-compose.yml` older than the repository, the server fell back to its own default directory, the containers mounted a host path that was empty, and the symptom surfaced as an agent reporting that files had disappeared.

- Starting a preview first installs what the project declares (`npm install --no-audit --no-fund`, the only step with outbound network, the same command as `npm.install`) and puts its output into the preview's log. A project the agent has just created has no `node_modules`: the build used to fail on a missing `vite`, the dev server behind it, and a failed start now also names its cause as a `[preview]` line in the server container, so `docker compose logs webnestdev-server` shows why instead of only the attempt.
- A preview runs in one of two modes and `PREVIEW_MODE` picks it. `auto` (the default) builds the project with `npm run build` inside the sandbox and serves the output (`dist`, `build` or `out` containing an `index.html`; `PREVIEW_STATIC_DIR` overrides the choice) **from the server process itself** — no container, so a small host keeps several projects previewable at once. A project without a build script, with a failing build, or without an `index.html` falls back to the per-project dev server and the panel says why. `container` is that dev server with live reload; `static` forbids the fallback. A static preview has no hot reload: it is rebuilt on the next start when a source file is newer than the served build (`PREVIEW_STATIC_BUILD=always` rebuilds every start, `never` serves whatever is there), and its logs face shows the build output instead of dev-server output.
- Only a **static** preview is embedded in the panel. Docker and hybrid open in a separate tab: the panel shows a link and does not send a heartbeat for them, and its status/log reads do not count as use. That is what lets a runtime preview actually become idle. A container preview is stopped after three minutes without a request in production (`PREVIEW_IDLE_MS=180000`; `PREVIEW_SWEEP_MS=30000` keeps the stop near 3–3.5 minutes). Static and hybrid previews keep `PREVIEW_STATIC_IDLE_MS=900000` (fifteen minutes); a static preview also gets the panel heartbeat while it is visible, while hybrid opens in a separate tab and is kept alive by requests to its address. A static preview is only a listener, so it does not load a VM like a container. `PREVIEW_IDLE_MS=0` disables the whole sweep. Use means a request proxied to the app; a project with a run in flight is never swept.
- The cheapest tier comes first and is decided by the project itself, not by a flag: a project whose files are already servable (`index.html` and no build script) is **served as is, with no build and no container**, and files present in `dist`/`build`/`out` are served the same way. A project with a build script is built once and served from `dist`; a project that answers HTTP itself (express, fastify, Nest, Next in server mode, FastAPI) is recognised as such *before* anything is built, so no container is spent on a build that cannot produce a static preview. The decision and its evidence live in `server/src/preview/project-kind.ts` (structure, dependencies and commands together — `package.json` alone proves nothing).
- **A user's `Dockerfile` is never executed.** `docker build` runs its steps as root without the memory, PID and network limits that `docker run` applies, so it is not the same trust level as the rest of the platform; the file is reported as evidence and the project is served by our own image. An isolated builder is a separate product, not a flag.
- A runtime preview is the one kind that is counted, and it is counted **per account**: `PREVIEW_MAX_PER_USER` (default `1`, `0` disables it). A user's second runtime preview stops *that user's* oldest one — two projects of one person do not fight over the host, and nobody waits for a slot. Another user's running app is never stopped behind their back. The account count is shared between API replicas, so one user cannot get a second preview on another node. Docker and hybrid have separate per-node caps: `PREVIEW_MAX_CONTAINERS` for clean Docker previews (default derived from host memory, at most `8`) and `PREVIEW_MAX_HYBRID` for hybrid (defaults to the Docker cap). They also share a node budget in hybrid slots: `Docker * PREVIEW_CONTAINER_UNITS + hybrid <= PREVIEW_HOST_UNITS`. Production uses `2` Docker, `8` hybrid, `12` units and Docker weight `6`, so two Docker leave no room for hybrid, one Docker leaves six hybrid, and eight hybrid use `8/12` slots. `0` removes a cap, except the Docker weight, where `0` falls back to `1`. Static previews are not counted: a listener costs ~0.5 MB.
- `GET /api/health` reports what the host is doing right now — the three queues (runs, sandbox containers, Chromium) with `active`/`queued`/`limit`, live previews per kind, disk usage of the sandbox directory and RSS/swap. These are the four numbers from the launch checklist, and the point of them is that a queue nobody can see is indistinguishable from a hang. Полные поля отдаются только запросу с loopback; снаружи, через Caddy, ответ содержит лишь `ok`, `service`, `build` и `sms`, чтобы не публиковать пути и очередь хоста.
- The preview container is not published on the host. It joins a dedicated preview network (`webnestdev-preview` in compose) that the server also joins, and is reached at its own container address on port 3000, so a user's app never appears on the VM's public address. PostgreSQL stays on the `webnestdev` network with the server and Caddy; previews never join it, so project code cannot reach the platform database. Caddy's subnet on `webnestdev` is fixed, and that subnet is what the server trusts for `X-Forwarded-For` — an address would change every time the container is recreated. `PREVIEW_NETWORK` pins another network; it is unset by default because Compose prefixes names with the project (the VM's `src` gives `src_webnestdev-preview`), so the server resolves its own preview network from Docker instead. `PREVIEW_REAP_ON_START=0` skips removing preview containers left over from a previous server run (set it when several replicas share one Docker host). The preview container is started **without `--rm`**: a dev server that exits on its own mistake (bad start script, occupied port, OOM) would otherwise be deleted by Docker before the server could read its output, and the panel showed `Error response from daemon: No such container: <id>` instead of the reason. An exited preview therefore stays stopped until the stop button, the next start or the next status read removes it, and `/api/projects/:id/preview/logs` answers `running: false` for a container Docker no longer knows rather than returning that message as application logs.
- **That network is found, checked and repaired, not assumed.** Docker isolates bridge networks from each other, so a preview container left in the network by default is invisible to a server that runs in its own container — while `docker exec` into it still works. That combination is the one that looks like a platform fault from the panel: the preview reports itself running and ready, everything the agent asks about the address fails with `fetch failed`, and the framed app is a white screen. The server therefore resolves its own networks from three sources (`PREVIEW_NETWORK`, the container's hostname, and matching its own IP addresses inside `docker network inspect` when a compose file sets a custom `hostname:`), starts the preview on them, and — when the app answers inside the container but not at the container address — **connects the running preview container to the preview network** (`docker network connect`; never to the database network) and confirms the new address. Only then does it fall back to the TCP relay for an app bound to `127.0.0.1`. The status the panel sees carries `settled`: the address was confirmed by a request from the server itself, which is the same door the panel iframe and Chromium use.
- **When the address cannot be repaired, the panel is still served — through `docker exec`.** `docker exec` does not depend on the network at all, and it is already how the platform asks the app whether it is up (`previewAppAnswers`). So the proxy tries the container address first — streamed, WebSocket HMR included — and, if that fails while the app answers inside the container, serves the same request from inside it (`server/src/preview/exec-proxy.ts`): the method, the body, the query and the app's own request headers go in, and the status, headers and body come back. The panel then shows the app (slower — one process per asset — and without hot reload) instead of a white frame under a preview that reports itself running. The state carries `execOnly`, the status the panel sees carries `viaExec` together with a hint saying exactly this, and recovery costs nothing: the unreachable address is re-checked at most once every `PREVIEW_EXEC_RETRY_MS` (default 60 000; `0` re-checks on every read), so as soon as the network is repaired or the container is restarted the direct address takes over again. Because each such request is a Node process *inside* the preview container, how many run at once is bounded (`PREVIEW_EXEC_MAX_CONCURRENT`, default 4; the rest wait in a finite queue — `PREVIEW_EXEC_MAX_QUEUE`, `PREVIEW_EXEC_QUEUE_TIMEOUT_MS`), and `/api/health` shows that queue as `activity.previews.exec`. These and every other preview knob must be listed in the `environment:` block of `docker-compose.yml`: compose passes a container only the variables named there, so a value that exists in `.env` but not in that block is silently ignored — which is exactly why `PREVIEW_NETWORK` (and the limits above) are now named there. A preview started without the exec path is not affected in any way.
- **Any of that can be measured on the VM, without waiting for a user to hit it.** `docker compose exec -T webnestdev-server node server/dist/scripts/preview-selfcheck.js` starts a throwaway container on the resolved network and port and prints which of the cases the host is in: `PREVIEW-NETWORK=ok` (the server reaches it), `ok-after-connect` (it did not, and the platform's repair fixes it), `unreachable` (neither — set `PREVIEW_NETWORK`), `start-failed` (the probe container never started — a Docker problem, not the network), `no-docker`, `image`. Every image deploy runs the same check and prints its verdict in the run log (`PREVIEW_CHECK=0` skips it); a failure does not fail the deploy, because this is a property of the host rather than of the shipped build. The same deploy log also answers whether Docker works *inside* the server container at all (`DOCKER-CHECK=ok|no-cli|no-socket|failed`, `DOCKER_CHECK=0` skips it): `spawn docker ENOENT` in the server log means the image has no docker CLI, and `Cannot connect to the Docker daemon` means neither the broker socket nor a direct `/var/run/docker.sock` is reachable from it (the direct socket is deliberately not mounted, so the broker is the only path) — without either, no preview and no agent command can start a container at all.

## Isolation: gVisor and a non-root server

`SANDBOX_RUNTIME` selects the Docker runtime for every command, long job, preview and self-check container. In production it must be `runsc` (gVisor): the server defaults to `runsc`, and an explicit `docker` stops startup and the deploy instead of silently running on the shared kernel. `docker` remains a development-only mode. The broker has the same default and must receive the same value.

No terminal on the VM is required. The deploy installs gVisor before switching the application version whenever `docker info` does not list `runsc`; this is now the default path, not an opt-in flag. A deployment that finds neither a usable `runsc` nor permission to install it stops **before** replacing the working stack. `SANDBOX_RUNTIME=docker`, an unknown value and `SANDBOX_RUNTIME_CHECK=0` are all rejected by the production deploy and by the server; there is no bypass switch.

The workflow sends `deploy/scripts/install-runsc.sh` to the VM in base64, so it does not depend on the VM's checkout being current. `vm-deploy.sh` runs it with `sudo -n` before switching the application version. The deploy user therefore needs passwordless sudo (`sudo -n true`). If that is not available, the deploy stops with an explicit log line; a host administrator must install `runsc` once or grant that permission. `RUNSC_INSTALL=0` (a repository Variable or Secret, passed to the deploy) disables automatic installation for a host that is already prepared; `RUNSC_INSTALL=auto` is the default.

The script downloads the pinned gVisor release, verifies the `SHA256SUMS` file against a SHA256 pinned in this repository (not against a hash served by the same GitHub release), then verifies the tarball against that file, keeps `runsc` and its `gvisor-bin/` sidecars together, registers the runtime through `runsc install`, and reloads Docker. The release is bzip2-compressed; if the host has `tar` but no `bzip2` binary, the installer installs `bzip2` through apt/apk/dnf/yum. This matters on minimal VM images: `tar --help` can advertise `-j` and still fail with `bzip2: Cannot exec` at extraction. If the reload does not expose `runsc`, the deploy passes `RUNSC_RESTART_DOCKER=1`, and the script restarts Docker, waits for it, and verifies the runtime. Containers with `restart: unless-stopped` come back on their own; the deploy then starts the new version. Expect a short Docker interruption on the first run — do it in a maintenance window. If installation fails, the deploy stops **before** switching the application version, so the previous working stack is not replaced by a server whose sandbox cannot start containers.

The deploy log must say `SANDBOX-RUNTIME=runsc: Docker знает gVisor`; the server log prints `[sandbox] рантайм контейнеров: runsc (gVisor)`. The deploy already runs `sandbox-selfcheck` and `preview-selfcheck`; their verdicts are in the Actions log, so no VM shell is needed:

```text
SANDBOX-MOUNT=ok
PREVIEW-NETWORK=ok
```

For a real project, open it through the panel and run `npm install`, `npm run build`, git status and preview/HMR. The checks and ordinary containers use the same runtime; a preview self-check run under runc would not prove anything. gVisor is slower on syscall-heavy work such as a cold `npm install`; that is expected. A host without a working `runsc` is a deployment failure, not a reason to fall back to `docker`: keep the previous application version running until the host is repaired. The runtime stays installed, so later deploys need no reinstall.

### Server process is not root

The server container's entrypoint starts as root only to prepare persistent state, then `exec`s the Node process through `setpriv` as uid/gid 1000. The broker deliberately remains root because it is the only process that sees the real `docker.sock`; it creates its Unix socket with mode `0660` and group `BROKER_SOCKET_GID` (default 1000), so the unprivileged server can still reach the broker but not the Docker daemon directly.

At startup the entrypoint:

- chowns `WEBNESTDEV_DATA_DIR` to `WEBNESTDEV_UID:WEBNESTDEV_GID`; stage 2.2 accepts only `1000:1000`, because sandbox containers and the broker policy already use that uid, and any other value would leave files the container cannot write. An unsupported value stops the container with a clear `[entrypoint]` error instead of producing a working-looking but broken server;
- recursively normalises the sandbox directory once, then records a marker in the data volume so later starts do not rescan `node_modules`;
- copies host secrets from the read-only `WEBNESTDEV_SECRETS_DIR` into a private runtime directory owned by the server, because the deploy may create the host directory as `root:root 0700`; `YANDEX_SA_KEY_FILE` and `POSTBOX_SA_KEY_FILE` are rewritten to the copy;
- sets `HOME`/`XDG_CACHE_HOME` to writable paths in `/tmp` (Chromium and Node must not try to write `/root`).

The internal `GET /api/health` response carries `sandbox.runtime` (the runtime the server will pass to the next container) and `activity.process.uid`/`gid`; the uid/gid come from the running process, not from an environment variable. A deploy prints `SERVER-USER=ok uid=1000` after reading `/proc/1/status` inside the container (`SERVER_USER_CHECK=0` skips it). `docker compose exec` itself still runs as root — that is why the check reads PID 1, not `id` in an exec session. If the entrypoint cannot prepare a volume, it logs the exact path and the server may fail to write; the previous image still works because it can write files owned by 1000.

Runner nodes already exist and run the platform's containers (`node1-runner`, `node2-runner`, `node3-runner`), but the Docker daemon on each of them is still root. Rootless Docker on those nodes is open work, not part of this change: it makes the API process unprivileged without pretending that the Docker daemon itself is rootless.

Rollback is asymmetric, and this matters during an incident. gVisor is no longer turned off with `SANDBOX_RUNTIME=docker`: production rejects that value. Roll back to the previous application image or repair the host's `runsc`; do not disable the sandbox to recover. The non-root server is reverted by deploying the previous image, because the old image is the one that runs as root. Mounting `/var/run/docker.sock` back into the current image does **not** restore Docker access: the socket is `root:docker 0660`, and uid 1000 is not in that group. `WEBNESTDEV_DOCKER_BROKER=0` is likewise not a rollback for the current image. The full sequence is in `docs/DOCKER_BROKER.md` §6.

## Preview details

- **The app's address is settled from evidence, not assumed.** The launch command asks for `--host 0.0.0.0 --port 3000`, but only a tool that parses those flags obeys them (Vite, Next); a dev script built from `concurrently`, `npm-run-all` or a plain `node server.js` stays on its own port, and Vite without `--host` listens on `127.0.0.1` *inside* the container — visible to `docker exec`, invisible to the server, the proxy and Chromium. The platform therefore reads the container's `/proc/net/tcp` for the port the app actually holds, and an app that answers on loopback only gets a TCP relay inside its own container on a free platform port (`server/src/preview/preview-address.ts`). `settled` in the preview state means the address has been confirmed by a request; until it is, the next status read tries again, so a slow first start heals itself. When nothing can be repaired, `project.verify` reports whether the app answered *inside* the container instead of only `Unable to reach Preview: fetch failed` — the difference between «the dev server never came up» and «it is running where nobody can reach it» (the latter used to burn the three verification attempts and end the run).
- **A preview that never comes back is an answer, not a white frame.** The proxy waits at most `PREVIEW_PROXY_TIMEOUT_MS` (default 30 000) for the app and then reports what happened, distinguishing a connection that was refused (nothing listens on that port any more) from one that was accepted and never answered (the app is alive inside the container but unreachable from outside — the network/loopback case above). Without the bound the request waited for the server's own request timeout, and the panel showed an empty white frame with no reason for minutes.
- **A deploy never leaves an open tab on the previous build.** Three layers, because a cached shell leaves no trace in the deploy log. (1) The document is served with `no-store, no-cache, must-revalidate, max-age=0`, `pragma`/`expires`, **and without `etag`/`last-modified`**: with a validator still present a proxy may answer `304 Not Modified`, and the tab keeps the old document plus its links to the old build's assets — those carry a hash and are cached 30 days, so the old version keeps working and looks healthy. The rule lives in one place (`server/src/routes/cache-headers.ts`, applied by `routes/panel-static.ts`, covered by `panel-static.test.ts`), while hashed `assets/*` keep `immutable, max-age=30d` and unhashed files (icons) keep `no-cache`. The preview proxy applies the same no-store rule to everything it serves: a reloaded frame must show the project's current state. (2) Every tab compares its own build with the server's: `ARG GIT_SHA` reaches the frontend build as `VITE_BUILD` (Vite exposes `VITE_*` from the build environment, so `vite.config.ts` is untouched), the same value answers `GET /api/version` — build number only, no Docker/database, so it is cheap enough to poll — and a mismatch reloads the tab once with a cache-busting `?v=` query (`src/lib/app-build.ts`, polled every two minutes and on returning to the tab). The attempt is recorded per served build in `sessionStorage`, so a build that cannot reach a given tab never causes a reload loop; a build with no SHA (dev, a local build) disables the check. (3) The deploy already fails when the live build is not the shipped one (`verify_version` above), so the three layers agree on what "the new version" is.
- The preview is framed by the workspace, so the server answers with `X-Frame-Options: SAMEORIGIN` and the proxy rewrites the app's root-absolute URLs (`/assets/...`, `/@vite/client`, `/_next/...`) onto the proxy prefix. Live WebSocket HMR keeps working on the app's direct address, which is what the agent's `browser.*` checks use; inside the frame the page reloads after each agent run.

## How much this host runs at once

Three things are bounded, and they are not the same thing: **conversations**, **containers** and
**Chromium**. What costs memory is the second and the third; a conversation mostly waits for the
model over the network. Bounding the conversation was a mistake this section used to describe:
one user held the whole host while doing nothing, and everyone else queued behind an idle chat.
All three limits are printed at startup (`[agent] …`, `[sandbox] …`).

- `AGENT_MAX_CONCURRENT_RUNS` (default `150`) — conversations running at once. A run that arrives
  while the limit is reached waits in a queue (`AGENT_MAX_QUEUE`, default `200`) and the panel says
  so instead of looking stuck; `AGENT_QUEUE_TIMEOUT_MS` (default `300000`) bounds the wait, and a
  closed tab or a pressed stop releases the place at once. The weekly run quota is consumed only
  once the run really starts, so a full queue never spends one of the user's weekly runs; a request
  that finds no place at all is answered with `SERVER_BUSY`. Raise this with the provider's rate
  limit (and the budget), not with the host's memory.
- `SANDBOX_MAX_CONCURRENT` (default `2`) — **the memory limit of the platform**. Every command
  (`terminal.exec`, `npm.install`, `git.*`, the project terminal, the static preview's build)
  starts a fresh `docker run --rm --memory SANDBOX_MEMORY` container that lives seconds, so this is
  what has to fit in RAM. `--memory` is a ceiling rather than an allocation: a typical Vite build
  peaks at 300-500 MB, so two containers fit next to Postgres and the server on a 2 GB VM and four
  or more fit on 8 GB. `SANDBOX_MAX_QUEUE` (default `32`) and `SANDBOX_QUEUE_TIMEOUT_MS` (default
  `180000`) bound the wait; a full queue answers `503` and the command comes back to the model as
  a retryable error.
- One run **per account**, regardless of `AGENT_MAX_CONCURRENT_RUNS`: a second tab or a second
  project of the same user is refused with `RUN_ALREADY_ACTIVE` (the panel says the agent is busy)
  and never takes a second place or a place in the queue. Otherwise a single user with two open
  tabs would fill a two-place host and everyone else would wait behind them. The account is freed
  the moment the run ends — including a failed or cancelled one — and a request that arrives
  before that moment waits for the place instead of being refused: `AGENT_ACCOUNT_WAIT_MS`
  (default `5000`, `0` refuses at once). The wait exists for the panel's «Отправить сейчас»,
  which closes the socket of the running task and starts the queued message right away; without
  it the user's own message was answered `RUN_ALREADY_ACTIVE`, as though a second agent had been
  started. It is bounded and holds no place in either queue.
- `AGENT_RUN_IDLE_TIMEOUT_MS` (default `900000`, 15 minutes) — сколько runtime может не присылать
  ни одного события, прежде чем сервер снимет запуск кодом `RUN_IDLE_TIMEOUT`. Сокетный
  `run.alive` не считается работой: он идёт и у зависшего провайдера. Ожидание `question.ask`
  не ограничивается. При старте API снимает аренды своей ноды, оставшиеся от предыдущего
  процесса, поэтому после рестарта аккаунт не выглядит занятым до истечения TTL.
- `BROWSER_MAX_CONCURRENT` (default `1`) — Chromium instances at once. The browser worker launches
  Chromium **inside the server container**, where no memory limit applies, so this is what keeps a
  browser check from taking the whole platform down. `BROWSER_MAX_QUEUE` (default `8`) and
  `BROWSER_QUEUE_TIMEOUT_MS` (default `60000`) bound the rest.
- `AGENT_PROVIDER_RETRIES` (default `5`), `AGENT_PROVIDER_RETRY_BASE_MS` (default `2000`),
  `AGENT_PROVIDER_RETRY_MAX_MS` (default `60000`), `AGENT_PROVIDER_RETRY_BUDGET_MS` (default
  `300000`) — how a step waits out a provider that answers `429` or `5xx` instead of ending the run.
  The place a run holds is kept while it waits, so a provider that refuses everyone makes runs wait
  rather than fail: lower the budget if the queue has to turn over faster, and raise it (or
  `AGENT_MAX_CONCURRENT_RUNS`) when the gateway's limit is the real constraint.
  `AGENT_RUN_HEARTBEAT_MS` (default `20000`) is the interval of the `run.alive` message that keeps a
  long, silent step from looking like an idle connection to a proxy or load balancer.

Raise these only together with memory. The server container has no memory limit of its own, so
exceeding the host shows up as an OOM of the entire server rather than of one sandbox.

Preview containers are the one container kind this limit does **not** cover: a `PREVIEW_MODE=container`
dev server is started by name and then lives until it is stopped, so the number of them is bounded
by the idle sweep and by the plan's project limit, not by `SANDBOX_MAX_CONCURRENT`.

### What one 2 vCPU / 4 GB VM actually serves (measured)

Numbers below were measured on this repository (server code, Node 22), not estimated, except
where marked:

| Measured | Result |
| --- | --- |
| Live agent conversation (context + stream + message array) | **~0.16-0.5 MB each** — 100 concurrent runs held in-flight added 15.7 MB of RSS in total, 0 failures |
| Static preview (listener in the server process) | **~0.5 MB each** — 30 previews added 13.7 MB |
| Baseline Node server process | ~90 MB |
| Sandbox command container | up to `SANDBOX_MEMORY` (1 GB ceiling, typically 300-500 MB) — not measurable without Docker |
| Postgres 17 in the same compose | ~150-250 MB — estimate |

What that means in practice on a 4 GB VM: OS and Docker ~0.3-0.5 GB, Postgres ~0.2 GB, the
server ~0.15-0.2 GB, **two** command containers ~0.6-1.0 GB, one or two container previews
~0.3-0.8 GB, Chromium (one at a time, inside the server) ~0.3-0.5 GB. Typical total
1.5-2.7 GB, worst case ~3.2 GB — it fits, with swap as the safety net.

So the box is limited by **containers, not by conversations**: 2 heavy operations at a time
(seconds each) and as many open conversations as the provider quota allows — conversations are
so cheap that 150 concurrent runs were measured against the gateway at 1 584 requests per minute
with no `429` (median step 2.7 s), and `AGENT_MAX_CONCURRENT_RUNS` now defaults to 150. What it
is *not* sized for is one long-lived dev-server container per project (that is what static
previews removed), and what it runs out of first is **disk**, not memory.

Practical capacity: **~100 active users**, assuming the usual 5-10 % of them work at the same
moment, of which a handful need a live runtime. The limit is the 30 GB disk: the OS, Docker
images and build cache take ~8-12 GB, and every project adds 150-400 MB of `node_modules`, which
is roughly **20-40 projects** — not enough for 100 users with one to three projects each.

### Launch checklist for a single 2 vCPU / 4 GB VM (MWS: ~2 987 ₽/month)

The current bill decomposes exactly as: compute `base` 2 vCPU / 4 GB 2 566 ₽ + 30 GB NBS-PL2
268 ₽ + active IPv4 152 ₽.

1. **Disk first** — grow the boot disk to 100 GB (or attach a 100 GB NBS-PL2 disk, 893 ₽/month)
   and put `/var/lib/docker` and `WEBNESTDEV_SANDBOX_DIR` on it. A full disk takes down Postgres,
   builds and project writes at the same time, and it happens before RAM runs out.
2. **Swap** — 4 GB swap file, `vm.swappiness=10`, and `systemd-oomd`/`earlyoom`; without it one
   simultaneous install + build + Chromium ends in an OOM that kills the whole server. Both nodes
   now get the 4 GB file and `vm.swappiness=10` from the deploy itself, idempotently: on `node-1`
   from `vm-deploy.sh` (`install_swap`, `SWAP_MB`) in `MODE=image` and `MODE=repair`, on `node-2`
   from `node2-sync.sh` (`install_swap_node2`, `NODE2_SWAP_MB`), because that node never goes
   through `vm-deploy.sh`. A swap file of a different size is left alone (host decision, not a
   deploy decision). The health check answers `ok: true` («swap не настроен») when a host has no
   swap, so nothing else would have noticed it.
   `systemd-oomd`/`earlyoom` are **not** installed on either node yet.
3. **TLS** — the session cookie gets the `secure` flag only when the request actually arrives
   over https (`X-Forwarded-Proto`, or the socket itself), so a service opened on `http://…:8787`
   logs in but sends that cookie unencrypted; `WEBNESTDEV_COOKIE_SECURE` overrides the flag in
   either direction. Terminate HTTPS (Caddy with Let's Encrypt is the shortest path) and make sure
   the proxy forwards the scheme, or the cookie stops being `secure`. Caddy also proxies
   WebSockets, which `/ws` and container-preview HMR need.
4. **Limits** — `PREVIEW_MODE=auto`, `SANDBOX_MAX_CONCURRENT=2`, `SANDBOX_MEMORY=512m`,
   `AGENT_MAX_CONCURRENT_RUNS=150`, `BROWSER_MAX_CONCURRENT=1`.
   Lower `TOOL_COMMAND_MAX_OUTPUT` (default 200 000 chars) — every command output is sent to the
   model, so this number is a *bill*, not a comfort setting.
5. **Secrets** — `WEBNESTDEV_ENCRYPTION_KEY`, `WEBNESTDEV_ALLOWED_ORIGINS`, `POSTGRES_PASSWORD`,
   `DATABASE_URL`, and the AI provider (`PLATFORM_AI_BASE_URL` / `PLATFORM_AI_MODEL` /
   `PLATFORM_AI_API_KEY`; for the free plan also `PLATFORM_AI_FREE_BASE_URL` /
   `PLATFORM_AI_FREE_MODEL` / `PLATFORM_AI_FREE_KEY_1..3`; for the agent's image tool
   `PLATFORM_IMAGE_BASE_URL` / `PLATFORM_IMAGE_MODEL` / `PLATFORM_IMAGE_KEY_1..3`).
   Secrets live in the environment,
   never in the repository.
6. **Hygiene (cron)** — weekly `docker system prune -af --filter until=168h` and weekly removal of
   `node_modules` in projects untouched for a month. The nightly `pg_dump` to Object Storage is no
   longer a manual cron: it runs from `.github/workflows/pg-backup.yml` (see
   [POSTGRES_BACKUP.md](POSTGRES_BACKUP.md)), with a daily freshness check and a monthly restore
   drill. MWS disk backups are incremental and manual only (3.456 ₽/GB·month).
7. **Firewall** — 80/443/22 only. Nothing in this platform should be reachable any other way.
8. **Watch** — `df -h /`, swap usage, `dmesg` for OOM, the `[sandbox]` queue line, and p95 waiting
   time. These are the four numbers that decide when to buy RAM (`+2 566 ₽/month` for 4 vCPU / 8 GB,
   needs a short power-off) and, much later, a second VM as a queue worker.

### How the platform scales

The design intent is that users be bounded by what they consume, not by each other's presence:

1. **One machine, bigger** — raise `SANDBOX_MAX_CONCURRENT` with the RAM (2 per 2 GB is the
   starting point) and `AGENT_MAX_CONCURRENT_RUNS` with the provider quota. No code change.
2. **Several machines** — the runner is where the memory is, so it is the thing to duplicate. Move
   the WebSocket handler and `AgentRuntime` into a separate worker process, keep the run queue in
   Postgres (`SELECT … FOR UPDATE SKIP LOCKED`), and start N workers: capacity is N × the limits
   above, the API keeps serving everyone, and a worker that dies loses nothing. Yandex Cloud does
   **not** support nested virtualization and no RU serverless container gives you a Docker socket,
   so a worker needs a plain VM with Docker — which is the cheapest thing to rent anyway.
3. **Priority instead of queueing everyone equally** — a paid plan can get its own reserved place
   (a second limiter with its own capacity, or a per-plan `AGENT_MAX_CONCURRENT_RUNS`), so a paying
   user never waits behind free traffic. This is a product decision, not a limit; the current code
   deliberately treats every account the same.
4. **Make the heavy path cheaper** — the static preview already removes the dev-server container;
   browser checks are now off unless the user turns on «Браузерная проверка» in the «Режимы» menu,
   so automatic Chromium QA does not run by default. Both reduce how often the queue is reached at all.

### What a small host costs in Russia (2026)

Prices are monthly, for a Docker-capable Linux VM, and exclude the database if it is separate —
Postgres runs comfortably in the same 2 GB as the server while the numbers here are small. The
grants are the honest way to start free:

| Where | VM | Price | Free start |
| --- | --- | --- | --- |
| VK Cloud | 2 vCPU / 2 GB (+ disk, + IP) | from ~2 086 ₽ CPU+RAM; 2 vCPU/4 GB ~2 532 ₽ | **5 000 ₽ / 60 days** for an individual, 12 000 ₽ for a company ([bonus](https://cloud.vk.ru/bonus/)) |
| Cloud.ru Evolution | 2 vCPU / 4 GB | ~1 274 ₽ by the documented hourly rate (confirm in the calculator) | **4 000 ₽ / 60 days** for an individual, 20 000 ₽ for a company; a free 2 vCPU/4 GB tier exists but is closed to accounts registered after 30 June 2026 ([bonus](https://cloud.ru/documents/promotions/active/4000-rubles-testing)) |
| Yandex Cloud | 2 vCPU / 2 GB, HDD 13 GB | from ~1 659 ₽ | **4 000 ₽** grant with a card, 10 000 ₽ with a bank transfer ([grant](https://yandex.cloud/en/docs/getting-started/usage-grant)) |
| REG.RU | 2 vCPU / 2 GB, NVMe 40 GB | ~1 382 ₽ (~1,89 ₽/hour) | a 2 vCPU/4 GB server free for 2 months for legal entities ([free VPS](https://www.reg.ru/vps/free)) |
| RuVDS | 2 CPU / 4 GB, SSD 40 GB | 1 149 ₽ on the 3-month promo, 2 432 ₽ regular | 3-day trial advertised ([tariffs](https://ruvds.com/ru/vps_start/)) |
| Selectel | 2 vCPU / 4 GB | from ~2 540 ₽ | up to 30 000 bonus ₽ for a month, for companies ([servers](https://selectel.ru/services/cloud/servers/)) |
| Timeweb Cloud | 2 vCPU / 2 GB | ~3 960 ₽ | grant programme temporarily suspended ([VPS](https://timeweb.cloud/services/vds-vps)) |

Two practical notes on the numbers above: a stopped VM usually keeps billing its disk and public
IP (Selectel additionally offers a paid *freeze* that stops CPU/RAM billing), and hourly billing is
the norm, so a spike can be paid for by the hour instead of the month. Hosting this platform itself
on Yandex Cloud Functions or Serverless Containers is **not** an option today: the sandbox needs a
Docker socket, and neither service documents one.

### How many people can keep a preview open at once

Previews are not bounded like runs, because their cost depends on the mode — and that is exactly
what `PREVIEW_MODE` decides:

| Preview | Memory per project | What limits a 4 GB host |
| --- | --- | --- |
| static (default) | ~0.5 MB — thirty static previews measured +13.7 MB on the whole server | CPU and file descriptors; tens, not the memory |
| container dev server | `SANDBOX_MEMORY`, `1 GB` by default | two or three at once, next to Postgres and the server itself |

So with the default `static`/`auto` mode many users can look at their project at the same time;
with `PREVIEW_MODE=container` the honest answer is a couple. Docker/hybrid previews free themselves
after `PREVIEW_IDLE_MS` (three minutes in production; static keeps fifteen), and a build is what costs a
moment of memory: it runs in the sandbox like any other command. Concurrent builds are not limited beyond the agent-run limit — a
preview built by the panel is a short sandbox command, not a run.

## Keeping the disk from filling up

Every deploy pulls a new image, and the server image contains Chromium — that is gigabytes per
version. Left alone, a 30 GB disk fills after a handful of deploys, and a full disk takes down
Postgres, builds and project writes at once. So the deploy script keeps the **running** image of the
deployment repository and the **previous** one (`KEEP_IMAGES`, default `2`) and removes the rest
*after* the health check passes. The spare copy costs 1.5–2.5 GB, and it buys an offline rollback
that needs no registry; drop it with `KEEP_IMAGES=1` when disk matters more — the image is already in
GHCR, and a manual rollback then begins with `docker pull`. A failed deploy still keeps the previous
image in place, because pruning runs only after a successful health check — that rollback stays
instant.

- **Automatic:** every image deploy prunes old versions; nothing to schedule.
- **A stuck container no longer pins an image:** a sandbox command is its own container
  (`wnd-cmd-…`), and if the API dies mid-command that container outlives the process — usually in
  `created` state, when `docker run` never reached start. `docker rmi` refuses an image any container
  references, so a single leftover meant three versions on disk instead of `KEEP_IMAGES` and a
  "2.5 GB can be freed" line that never shrank. Two guards close it: the deploy removes
  `created`/`dead` containers and exited job containers **before** pruning, and the server itself
  (`server/src/sandbox/cleanup.ts`) sweeps `wnd-cmd-…`/`wnd-job-…` containers in `created` (5 min),
  `exited` (15 min) and `dead` (1 min) states every ten minutes. `running` containers are never
  touched (a live job belongs to the agent) and neither are previews — a stopped preview keeps the
  logs that explain why it failed. Tunables: `SANDBOX_REAP_INTERVAL_MINUTES` (`0` disables the
  timer), `SANDBOX_STUCK_CREATED_MINUTES`, `SANDBOX_STUCK_EXITED_MINUTES`,
  `SANDBOX_STUCK_DEAD_MINUTES`. The prune log now ends with the number of versions left and warns
  when it exceeds `KEEP_IMAGES`, so a container holding an image is visible in the deploy log
  instead of being discovered when the disk fills.
- **Automatic, when the disk is already full:** a `docker pull` that fails is answered with the same
  cleanup and **one retry**. Without it a full disk was a dead end — the layers of a new image (and
  Chromium inside them) do not extract with `no space left on device`, the pull dies before the
  post-deploy cleanup can run, and every later deploy fails the same way until someone logs into the
  VM. The retry only runs on a failed pull, so a healthy deploy never pays for it.
- **By hand, without SSH:** Actions → **deploy** → *Run workflow* → `mode=prune`. It only cleans
  images and never touches the running service.
- **When the service is down but the version is right:** `mode=repair`. It runs the same cleanup
  (which also frees the space a recreate needs) and then re-creates the containers from the image
  pinned in `.env` (`WEBNESTDEV_IMAGE`), with `--force-recreate` so a container stuck in a restart
  loop is replaced rather than considered already up. It never pulls or changes the version, and
  the health, Docker, sandbox and panel checks run afterwards exactly as in a normal deploy. This
  is the one-command answer to the full-disk / restart-loop dead end that otherwise needs SSH.
- **On a timer (optional):** the same logic is reachable from the VM if the repository is checked
  out there — `MODE=prune bash deploy/scripts/vm-deploy.sh`, so a cron line
  `0 4 * * 0 MODE=prune bash /path/to/vm-deploy.sh >> /var/log/webnestdev-prune.log 2>&1` is enough.
  `KEEP_IMAGES=1` drops the spare copy if disk matters more than a fast offline rollback.
  The same applies to `MODE=repair`, which prunes first and then brings the service back up.

- **The image itself is kept small:** the runtime stage installs production dependencies only
  (`npm ci --omit=dev`), the browser is `chromium-headless-shell` rather than the full Chromium (the
  server launches it headless everywhere, which saves ~390 MB), and `docker` is the 43 MB static
  client instead of the 282 MB `docker.io` package with containerd and runc inside it.
- Other repositories (`postgres`, `node:26-bookworm`) are deliberately **not** touched: deleting
  them only means re-pulling them later. `IMAGE_REPO_PATTERN` changes which repositories are cleaned.
- Build cache is pruned too, and on a real VM it turned out to be the biggest single line in
  `docker system df` — **15 GB**, more than every image together, because an image-mode deploy never
  builds on the server. `PRUNE_BUILD_CACHE` (default `all`, because that VM never builds) sweeps the
  whole cache, `1` only what is older than a week, `0` disables it.
- `DRY_RUN=1` lists what would be removed without removing anything — worth a look the first time.

Object storage is **not** a substitute for this: a bucket cannot hold `node_modules` or `/var/lib/docker`
(no POSIX semantics, no locks), so it is for Postgres dumps and cold archives of idle projects,
not for the working disk.

That cold tier is implemented: with `PLATFORM_S3_*` set and `PROJECT_ARCHIVE_ENABLED=1`, projects
without writes for `PROJECT_ARCHIVE_IDLE_MINUTES` (three hours by default) are packed into
`<prefix>/projects/<userId>/<projectId>/workspace.tar.gz`, verified by size, and removed from the
VM disk. Derived caches (`node_modules/.vite`, `.next/cache`, `.turbo`, `coverage`, `*.tsbuildinfo`)
and `.webnestdev/screenshots` are left out of the archive: they are rebuilt or retaken on demand. The next access downloads and unpacks them automatically, so the panel and the agent see a
normal directory. On the numbers above this is what lets one 30 GB disk serve more than 20–40
projects: only projects in active use occupy it. Setup, variables and the API are in
[STORAGE.md](STORAGE.md#object-storage-cold-tier).

## GitHub Actions deployment

[`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) builds the image, pushes it to GHCR (`ghcr.io/<owner>/<repo>`) and then runs [`deploy/scripts/vm-deploy.sh`](../deploy/scripts/vm-deploy.sh) **on the server** — over SSH, or locally when the job runs on a self-hosted runner installed on the VM itself.

It runs automatically on every push to `main`, and can also be started by hand from Actions → **deploy** → *Run workflow* (for example to roll back with an older image tag).

> **There is no interactive terminal on the VM.** The operator of this deployment has no shell on the server: no `ssh` login, no `scp`, no `docker`, `caddy` or `sudo` typed by hand, and nothing can be run interactively. Any instruction that starts with "log in to the VM and run…" is unexecutable here, and documenting one is a bug in the document, not in the operator. Everything that has to happen on the server is done by [`deploy/scripts/vm-deploy.sh`](../deploy/scripts/vm-deploy.sh) during a deploy, and every value it needs is supplied through GitHub Actions secrets/variables (or already lives in `.env` on the VM). If a task seems to need a terminal, it has to become a deploy step instead of a manual procedure.

Two modes:

- **image** (default) — the VM pulls the published image and starts it with Compose (`WEBNESTDEV_IMAGE`); the code directory is not touched. The deploy **also ships `docker-compose.yml`** from the checked-out repository: the file is validated with `docker compose config` before it replaces the one on the VM (the previous file is kept as `docker-compose.yml.bak`), and a file that does not validate is skipped instead of breaking the rollout. Without this the VM silently kept an old file — which is exactly how the sandbox paths diverged. `SYNC_COMPOSE=0` turns it off.
- **source** — the VM runs `git fetch` / `git checkout` / `git pull --ff-only`, `npm ci`, `npm run build` and `sudo systemctl restart $SYSTEMD_UNIT`.

After the health check the deploy runs the sandbox self-check inside the server container and **fails (exit 4) on a path mismatch**: a deployment in which the agent writes files the sandbox terminal cannot see is not a successful deployment.

**The deploy also verifies that the version it shipped is the version that is running.** Every image carries the commit SHA it was built from (`GET /api/health` → `build`), and the script compares both the running container's image and that `build` value with the tag it deployed. A mismatch — the container was not recreated, or the service came up on something else — **rolls the VM back to the previous image and fails the job** (exit 5; exit 1 when the new version never becomes ready). Before this, a failed deploy simply left whatever was already running, and the symptom surfaced days later as "the site shows the old version again" with nothing about it in any log. `VERIFY_VERSION=0` turns the check off.

Which version is live right now, without a shell on the VM:

```bash
curl -s localhost:8787/api/health | sed -n 's/.*"build":"\([^"]*\)".*/\1/p'
```

The same number is available from `GET /api/health`. If it is the new commit while the page still looks old, the page came from the browser cache — the document is served with `cache-control: no-store` for exactly that reason, but a browser that cached it under the older 30-day rule needs one hard reload (clear site data on a phone).

Rollback by hand: run the workflow again with mode `image` and `image=ghcr.io/<owner>/<repo>:sha-<12 символов коммита>` of the previous build (every tag is listed in the GHCR package page). The previous image is still on the VM: cleanup runs only after a successful deploy, so a rollback never needs a rebuild.

Repository secrets (Settings → Secrets and variables → Actions → **Secrets**):

| Secret | Value |
| --- | --- |
| `DEPLOY_HOST` | VM address reachable from the runner |
| `DEPLOY_USER` | SSH user on the VM |
| `DEPLOY_SSH_KEY` | private key (the public one goes to `~/.ssh/authorized_keys`) |
| `DEPLOY_PORT` | SSH port, optional, default 22 |
| `DEPLOY_KNOWN_HOSTS` | required for GitHub-hosted runners; contents of `~/.ssh/known_hosts` for `DEPLOY_HOST` (the workflow fails without it) |
| `YANDEX_SA_KEY_JSON` | optional; the whole service account key file. The deploy writes it to `/var/lib/webnestdev/secrets/yandex-sa-key.json` (mode 600), points `YANDEX_SA_KEY_FILE` at it and removes the temporary copy, so Postbox and other Yandex integrations do not depend on someone placing the file by hand. Legacy SMS readiness is not a deploy criterion |
| `YANDEX_SEARCH_API_KEY` | optional; API key of the service account with the `yc.search-api.execute` scope. This is the web search of paid plans (Yandex Search API v2), not the SMS key |
| `YANDEX_SEARCH_FOLDER_ID` | optional; the folder where that account has the `search-api.webSearch.user` role. Empty — the server falls back to `YANDEX_FOLDER_ID` |
| `TAVILY_API_KEY` | optional; reserve web search provider for paid plans, used when Yandex Search API is not configured or refused |
| `PLATFORM_S3_ACCESS_KEY_ID` | optional; HMAC access key of the platform's own bucket (cold tier, `docs/STORAGE.md`). Together with the secret key it lets the server archive idle projects to S3 and restore them on first access; without the pair nothing changes and projects stay on the VM disk |
| `PLATFORM_S3_SECRET_ACCESS_KEY` | optional; HMAC secret for the access key above. Shown once by the provider when the key is created |

If the secrets directory belongs to root — docker creates a bind-mount source that way — the deploy writes the key with a one-off container from the image it just pulled: the deploy user already has docker (without it the deploy could not start a container at all), and inside that container the write happens as root, so neither `sudo` (which may ask for a password that nobody can type in a workflow) nor a login to the VM is needed. The key keeps the documented path. Only when that container cannot write — no image at hand, docker refusing — does the deploy print the one command to run instead (`sudo mkdir -p /var/lib/webnestdev/secrets && sudo chown $USER /var/lib/webnestdev/secrets`) and leave the existing key untouched.

Repository variables (same page → **Variables**):

| Variable | Value |
| --- | --- |
| `DEPLOY_APP_DIR` | deployment directory holding `docker-compose.yml` and `.env`, default `~/webnestdev/src` |
| `DEPLOY_RUNNER` | self-hosted runner label; set it (and install the runner on the VM) when the VM has no inbound SSH |
| `WEB_SEARCH_PROVIDER` | optional; `auto` (default — provider by plan), `duckduckgo`, `yandex` or `tavily`. Never lifts a paid provider into the free plan: free accounts always search DuckDuckGo (`docs/WEB_SEARCH.md`) |
| `PLATFORM_S3_ENDPOINT` | optional; S3 service address only, for MTS Web Services `https://storage.mwsapis.ru` |
| `PLATFORM_S3_BUCKET` | optional; bucket name, for example `webnest` |
| `PLATFORM_S3_REGION` | optional; signing region, `ru-central1` for MTS Web Services |
| `PLATFORM_S3_PREFIX` | optional; key prefix inside the bucket, `webnestdev` by default |
| `PROJECT_ARCHIVE_ENABLED` | optional; `1` turns the idle-project sweeper on. Without it the keys are accepted but nothing is archived |
| `PROJECT_ARCHIVE_IDLE_MINUTES` | optional; minutes without writes before a project is packed to the bucket, 180 (three hours) by default |
| `PROJECT_ARCHIVE_IDLE_DAYS` | optional legacy form in days; ignored when the minutes key is set |
| `SANDBOX_RUNTIME` | production must be `runsc` (the default); `docker` and unknown values are rejected. The deploy installs gVisor before switching versions if Docker does not know it |
| `RUNSC_INSTALL` | optional; `auto` (default) or `0`. `0` forbids the deploy from touching Docker and requires `runsc` to be pre-installed |
| `WILDCARD_CERT` | optional; `auto` (default — issue `*.preview.<domain>` when `REGRU_API_USERNAME`/`REGRU_API_PASSWORD` are set) or `0` (never touch certificates) |

Where the values come from — none of them is issued by a service, the only generated one is the key:

```bash
# on your machine: a dedicated key for the deploy, not your personal one
ssh-keygen -t ed25519 -f deploy_key -N ''
# public half goes to the deploy user on the VM:
ssh-copy-id -i deploy_key.pub <DEPLOY_USER>@<DEPLOY_HOST>
# private half (deploy_key) goes into the DEPLOY_SSH_KEY secret
ssh-keyscan -H <DEPLOY_HOST>   # verify the fingerprint, then save the output as DEPLOY_KNOWN_HOSTS
```

`DEPLOY_HOST`, `DEPLOY_USER` and `DEPLOY_PORT` are the address, login and port you already use to reach the VM; `DEPLOY_KNOWN_HOSTS` is required for GitHub-hosted runners — the workflow fails rather than run `ssh-keyscan` itself. With a self-hosted runner (`DEPLOY_RUNNER` set) the SSH secrets are not needed at all — the script runs on the VM itself. The `ci.yml` and `production-ci.yml` workflows need no secrets: `GITHUB_TOKEN` is issued automatically.

Application secrets are **not** copied into GitHub, with three deliberate exceptions: the Yandex service account key may be set as the `YANDEX_SA_KEY_JSON` repository secret, the web-search keys (`YANDEX_SEARCH_API_KEY`, `YANDEX_SEARCH_FOLDER_ID`, `TAVILY_API_KEY`) may be set as repository secrets, and the cold-tier bucket pair (`PLATFORM_S3_ACCESS_KEY_ID`, `PLATFORM_S3_SECRET_ACCESS_KEY`, plus the endpoint/bucket/region variables) may be set the same way — the deploy writes them into `.env` on the VM, where Compose passes them to the server. The service account key is a multi-line file rather than a one-line value, and hand-placing it on the VM was a recurring failure (`YANDEX_SA_KEY_FILE=/app/yandex-sa-key.json` is a path inside the image). The deploy installs it and points the variable at the installed file; without the secret the step says so and changes nothing. It is used by Postbox and other Yandex integrations; legacy SMS keys are not part of the product scope. Everything else — `WEBNESTDEV_ENCRYPTION_KEY`, OAuth client secrets and AI-provider keys — belongs to the server and stays only in the `.env` inside `DEPLOY_APP_DIR` on the VM: Compose reads them there, and the deploy workflow never sees them — it builds the image, runs the tests (they set the key they need themselves, no real secret required) and restarts the service. A second copy in Actions would add another place to leak and to rotate without giving the pipeline anything. The one GitHub-side credential the VM may need is a one-time `docker login ghcr.io` with a token that can `read:packages` — entered on the VM and kept there. Alternatively make the GHCR package public in the package settings, and no login is needed.

The `production` environment is created on the first run; add *Required reviewers* there to make every deploy wait for an approval.

What the VM needs before the first deploy: Docker with the Compose plugin, `DEPLOY_APP_DIR` containing `docker-compose.yml` and a filled `.env` (see [make-env-vm.sh](../deploy/scripts/make-env-vm.sh)), and `git` plus Node.js when using mode `source`. A private GHCR image needs a one-time `docker login ghcr.io` on the VM — the script prints the command and exits with code 3 when the pull fails. The deploy is considered successful only after `/api/ready` returns 200; otherwise the script prints `/api/health` (it answers even when readiness fails) and exits with code 1.

## HTTPS and public preview addresses

TLS terminates at a reverse proxy in front of Fastify; Fastify itself stays on the private HTTP port 8787, and a second listener (8788) serves public preview addresses. WebSocket traffic must be proxied for `/ws` — agent runs need it.

The repository ships that proxy as a `caddy` service in [`docker-compose.yml`](../docker-compose.yml) with [`deploy/Caddyfile`](../deploy/Caddyfile). [`deploy/scripts/vm-deploy.sh`](../deploy/scripts/vm-deploy.sh) installs the Caddyfile next to the compose file — validated with `caddy validate` **before** it replaces the running one, because a broken config takes down the front door rather than the service behind it — and starts the service together with the server (`SYNC_COMPOSE=0` turns the sync off). The same deploy creates a default `hosting-modes.map` and an empty `hosting-redirects.map` in `CUSTOM_DOMAINS_CADDY_DIR` when they are missing, and upgrades an older mode map that has no `hosting_slash` column; without those files the Caddyfile's imports fail validation. Domains and the Let's Encrypt contact come from `.env`:

| Variable | Meaning |
| --- | --- |
| `WEBNESTDEV_SITE_DOMAIN` | panel/API domain, e.g. `nestdev.ru` (compose default `localhost`) |
| `PREVIEW_PUBLIC_DOMAIN` | preview domain, e.g. `preview.nestdev.ru`. If unset in production, the server derives `preview.<WEBNESTDEV_SITE_DOMAIN>` (the same wildcard Caddy serves); set `off` to disable public preview addresses. Without a public domain the path-based preview in the panel is closed in production — project code must not run on the panel origin |
| `WEBNESTDEV_TRUSTED_PROXIES` | address or CIDR of the reverse proxy allowed to set `X-Forwarded-For`; compose trusts its own subnet (`172.30.0.0/24` by default), because Caddy has no pinned address — preview containers live on a separate network, so project code cannot spoof the header. Defaults to loopback only, so a non-compose deployment behind another proxy must set it |
| `ACME_EMAIL` | address Let's Encrypt writes to when a certificate cannot be issued |
| `CERTS_HOST_DIR` | host directory with the preview wildcard certificate (default `./certs` next to `docker-compose.yml`), mounted read-only into Caddy as `/certs`; written only by the deploy, which runs `deploy/scripts/wildcard-cert.sh` as its own user — no root or `sudo` on a VM that has no terminal |
| `PREVIEW_HOST_PORT` | port of the preview door inside the container (default `8788`) |
| `PREVIEW_TICKET_TTL_MS` | how long a preview link stays valid (default 12 h) |
| `PREVIEW_MAX_CONTAINERS` | clean Docker previews per node (production `2`) |
| `PREVIEW_MAX_HYBRID` | hybrid previews per node (production `8`) |
| `PREVIEW_HOST_UNITS` | shared node budget in hybrid slots (production `12`) |
| `PREVIEW_CONTAINER_UNITS` | how many hybrid slots one Docker preview consumes (production `6`) |
| `PREVIEW_IDLE_MS` | container preview stops after this much without a request (production `180000`) |
| `PREVIEW_STATIC_IDLE_MS` | static and hybrid preview idle timeout (production `900000`, fifteen minutes) |
| `PREVIEW_SWEEP_MS` | how often idle previews are checked (production `30000`) |

[`make-env-vm.sh`](../deploy/scripts/make-env-vm.sh) derives them from the same `PUBLIC_ORIGIN` it already takes (`PUBLIC_ORIGIN=https://nestdev.ru` writes `WEBNESTDEV_SITE_DOMAIN=nestdev.ru`, `PREVIEW_PUBLIC_DOMAIN=preview.nestdev.ru` and `ACME_EMAIL=nestdev@mail.ru`) and carries them across a re-run. A panel reached by IP gets no preview domain: an address that exists only by accident is worse than no address.

DNS: `A @` and `A www` point at the VM, plus a **wildcard** `A *.preview` to the same address. The wildcard is what makes every project's address resolve without a per-project DNS write, and it is also why the site block in `deploy/Caddyfile` is a wildcard address — Caddy matches exactly one label under that suffix, which is the same rule the server applies when it turns a hostname back into a project.

### Previews on `<project>.preview.<domain>`

Why it exists: the panel's proxy serves the app under `/api/projects/<id>/preview/open/…`, so the app does not live at the root and its root-absolute URLs (`/assets/…`, `/@vite/client`) have to be rewritten on the way out. On its own hostname the app *is* at the root, so absolute paths, service workers and live reload behave the way they do when the app runs normally, and the address can be opened in another tab.

How it is put together:

- **The address is derived, not stored.** The host label is the project id, so `<projectId>.<PREVIEW_PUBLIC_DOMAIN>` (36 characters, a valid DNS label) is stable across renames and unique without a new table; a deleted project's address answers 404. `PREVIEW_PUBLIC_DOMAIN` wins when set; in production an unset value falls back to `preview.<WEBNESTDEV_SITE_DOMAIN>`, matching the wildcard Caddy already serves. Set `PREVIEW_PUBLIC_DOMAIN=off` to turn public addresses off; the panel's path-based preview then answers 503 in production, because serving project code from the panel's own origin would give it the session and the panel API.
- **The door is a separate listener in the server process** (`PREVIEW_HOST_PORT`, [`server/src/preview/preview-host-server.ts`](../server/src/preview/preview-host-server.ts)). It cannot be a route in the main Fastify app: on its hostname the user's app owns the whole path, `/api/…` included, and its live reload arrives on a WebSocket from an arbitrary path — a wildcard WebSocket route there would take the `/*` that serving the panel needs. Requests go through the same proxy core as the panel path ([`preview/preview-proxy.ts`](../server/src/preview/preview-proxy.ts): direct address first, `docker exec` second, `no-store`, the app's framing headers dropped) and the upgrade is relayed byte for byte, so the app negotiates WebSocket itself.
- **Access is a ticket, not the session cookie.** The panel's session cookie is issued for the panel domain and is *not* sent to a subdomain, and widening it to the whole domain would be worse: the proxy passes request headers to the app, so the platform cookie would end up in the user's own code. Instead `POST /api/projects/:id/preview/ticket` mints a short-lived ticket bound to one project (encrypted with `WEBNESTDEV_ENCRYPTION_KEY`), and the panel opens `https://<project>.<preview-domain>/#ticket=…`. The ticket is in the **fragment**, not the query: the browser never sends a fragment to a server, so the ticket is absent from access logs, proxy logs, browser history and the app's own `Referer`. Without a cookie the door answers a link navigation with a platform page (its own CSP nonce, `no-store`), which reads the ticket from `location.hash`, POSTs it to `/__nest/preview/session` on the same origin and gets an `HttpOnly`, `SameSite=Lax` cookie there; the exchange accepts only same-origin JSON, and the page then replaces the address with the clean URL, so the app's own assets, `fetch` and WebSocket carry on without it. A resource request without the cookie still gets 401, and the door no longer accepts a ticket in the query string or in a WebSocket URL at all — old `?ticket=…` links stop working. Platform cookies (`webnestdev_session`, `webnestdev_preview`) are stripped from everything forwarded to the app.
- **By default the certificate is issued on demand, per project hostname.** A wildcard certificate needs DNS-01 against the registrar's API; per-hostname issuance needs only the `ask` endpoint (the wildcard is available as an option: [Wildcard certificate for previews](#wildcard-certificate-for-previews-previewdomain)). `on_demand_tls { ask http://webnestdev-server:8787/api/preview/tls-ask }` makes Caddy ask before every issuance, and the endpoint ([`server/src/routes/preview.ts`](../server/src/routes/preview.ts)) answers 200 only for the host of an existing project and 404 for everything else — without that check a wildcard DNS record would let anyone request a certificate for an invented name and burn the Let's Encrypt limit for the domain (50 certificates per registered domain per week). On-demand also means Caddy does **not** try to obtain the wildcard `*.preview.<domain>` certificate in the background, and the first handshake for `p1.preview.<domain>` is what asks for `p1.preview.<domain>` — the concrete name, solvable with HTTP-01/TLS-ALPN, which is why this works without DNS-01 ([automatic HTTPS](https://caddyserver.com/docs/automatic-https#on-demand-tls), [tls directive](https://caddyserver.com/docs/caddyfile/directives/tls)). Caddy's rate-limiting subdirectives (`interval`, `burst`) are deliberately not used: Caddy ≥2.9 rejects them, and the gate is the endpoint plus the certificate cache. Keep the image tag in `docker-compose.yml` and the Caddyfile in step — the deploy validates the file before installing it, and Caddy ≥2.9 would reject a file that still names those subdirectives.
- **Certificates live in `CADDY_DATA_HOST_DIR` (default `/var/lib/webnestdev/data/caddy-data`).** The old local `caddy-data` volume is migrated once by `vm-deploy.sh`; without a persistent, shared certificate store every deploy/node would ask for a certificate per hostname again. Keep it on the shared Gluster data path: the Caddyfile is replaced on deploy, the certificate store is not.
- A stopped preview answers 503 with the reason instead of an empty page, a running one whose container address the server cannot reach says so on the WebSocket (no live reload, the page still works), and a request without a ticket gets the ticket page (a navigation) or 401 (a resource). Without a public domain (`PREVIEW_PUBLIC_DOMAIN=off`, or no site domain to derive from) the path-based preview keeps working only in development; in production it is closed (503) so that project code never runs on the panel origin.

### Wildcard certificate for previews (`*.preview.<domain>`)

On-demand issuance costs one Let's Encrypt certificate per project and the limit is 50 certificates
per registered domain per week, with a handshake delay on a project's first visit. One wildcard
replaces all of them; it can only be issued over DNS-01, because a wildcard cannot be validated
with HTTP-01.

Caddy cannot do DNS-01 on its own (the official image has no DNS plugins), so
[`deploy/scripts/wildcard-cert.sh`](../deploy/scripts/wildcard-cert.sh) drives `acme.sh`, which
writes the `_acme-challenge` TXT record through the registrar's API and installs the files into
`CERTS_HOST_DIR/preview`. Caddy keeps serving a static certificate:

```
*.{$PREVIEW_PUBLIC_DOMAIN} {
	import /etc/caddy/preview-tls.caddy   # tls { on_demand }  ИЛИ  tls /certs/preview/fullchain.pem /certs/preview/key.pem
	…
}
```

`deploy/preview-tls.caddy` in the repository is the on-demand variant, so the default behaviour does
not change until a wildcard is issued. The deploy ships that file next to the Caddyfile but never
overwrites a snippet that already points at `/certs/` — otherwise every deploy would roll Caddy back
to per-hostname issuance and spend the weekly limit again. Both variants are validated by
`caddy validate` before installing, with the snippet and the certificate directory mounted.

**Switching it on is two repository secrets and a deploy** — there is no terminal on the VM (see the
box in [GitHub Actions deployment](#github-actions-deployment)). Add under **Settings → Secrets and
variables → Actions → New repository secret**:

| Secret | Value |
| --- | --- |
| `REGRU_API_USERNAME` | the reg.ru account login |
| `REGRU_API_PASSWORD` | the **API** password from «Настройки → API → Альтернативный пароль», not the account password |

The management address of node-1 (`2.59.83.250`) must be in «Настройки → API → Диапазоны IP-адресов» at reg.ru,
otherwise the API answers `ACCESS_DENIED_FROM_IP`. Then run the deploy (push to `main`, or
Actions → **deploy** → *Run workflow*). [`vm-deploy.sh`](../deploy/scripts/vm-deploy.sh) ships
[`wildcard-cert.sh`](../deploy/scripts/wildcard-cert.sh) to the VM, runs it only when both secrets
are set, and the script: issues `*.<PREVIEW_PUBLIC_DOMAIN>` over DNS-01, writes
`CERTS_HOST_DIR/preview/{fullchain,key}.pem`, switches `preview-tls.caddy` to those files and reloads
Caddy. When the certificate is younger than 30 days the step only re-reads Caddy, so it is safe to
run on every deploy. An issuance failure is logged but does not fail the deploy: previews keep
working on per-hostname certificates.

Issuance waits `ACME_DNS_SLEEP` seconds (default 600) after writing the `_acme-challenge` TXT record,
because reg.ru does not publish zone changes instantly — the API does write to the zone (a leftover
entry answers with TTL 21600), but not fast enough: two attempts with a 120 s wait both failed
validation. The wait only lengthens the deploy that actually issues a certificate. A failed attempt is not retried for
`ACME_FAILURE_COOLDOWN_MIN` minutes (default 180): the zone's SOA minimum is 10800 s (3 h), which is
how long resolvers — Let's Encrypt's included — keep the negative "no TXT record" answer, so an
immediate retry is guaranteed to hit the same cache. The wait only extends deploys that issue or
renew a certificate, not the ones that find it valid; `--force` (or deleting
`certs/preview/.last-failure`) overrides the pause.

The credentials are needed only for issuance and renewal. They are not read by any container, are
not written into `.env`, and are passed to the script as process environment only; acme.sh keeps
them in `~/.acme.sh/account.conf` (mode 600) after the first run and installs its own cron entry.
`WILDCARD_CERT=0` (repository variable) turns the whole step off.

**A daily run of its own.** That cron entry is not the only renewal path: the `deploy` workflow also
runs on a schedule (`30 3 * * *` UTC) with `MODE=cert`, which ships the snippet and the script,
issues or renews the certificate if it is due, re-reads Caddy and stops — no image pull, no service
restart, seconds of work. Issuance and renewal therefore do not depend on whether anyone pushed
that week, and they still work on a host where acme.sh's own cron was never installed (on this VM
the upstream installer does not take). `Actions → deploy → Run workflow → mode: cert` is the same
thing by hand. The schedule time is after the zone's 3-hour negative-cache window, so a retry never
lands inside it.

The script is also runnable by hand where a shell does exist:

```bash
bash deploy/scripts/wildcard-cert.sh --issue    # выпуск + включение + reload Caddy
bash deploy/scripts/wildcard-cert.sh --status   # «схема: wildcard», срок действия
bash deploy/scripts/wildcard-cert.sh --check    # код 1, если сертификат кончается
bash deploy/scripts/wildcard-cert.sh --disable  # назад на on_demand
``` Renewal is the cron entry `acme.sh --install` adds; `--install-cert` records a reload command
with absolute paths, because cron has none of the deploy environment. Check it from monitoring with
`bash deploy/scripts/wildcard-cert.sh --check` (exit 1 when the certificate is missing or expires
within `RENEW_BEFORE_DAYS`, default 30).

Rollback: `bash deploy/scripts/wildcard-cert.sh --disable` restores `tls { on_demand }`, reloads
Caddy and keeps the files, so re-enabling does not spend a new issuance. A different domain (for
example `host.<domain>` for static sites) uses `WILDCARD_DOMAIN=host.<domain>` plus its own snippet in
that site block — the preview snippet is not touched.

Check it without a shell on the VM:

```bash
# адрес проекта знает панель; health отдаёт и сам домен: activity.previews.publicDomain
curl -s localhost:8787/api/health | grep -o '"publicDomain":"[^"]*"'
# 404 — имя не обслуживается, 200 — можно выдавать сертификат
curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:8787/api/preview/tls-ask?domain=<project-id>.preview.nestdev.ru'
# без билета адрес закрыт: 401, а не приложение
curl -s -o /dev/null -w '%{http_code}\n' 'https://<project-id>.preview.nestdev.ru/'
```

The two numbers to watch when a preview address misbehaves: `/api/health` → `activity.previews.publicDomain` (is the domain configured at all) and `activity.previews.addresses` → `settled` (can the server reach the app it is being asked to serve).

## Egress filter for project code (stage 5.1)

Код проекта — чужой код на нашей ВМ. Изоляция (gVisor) закрывает ядро, но не сеть: без фильтра
контейнер может майнить, рассылать спам и атаковать чужие адреса с нашего IP. Поэтому исходящий
трафик идёт через прокси с allowlist, а прямой выход закрыт правилами Docker.

- **Прокси** — третий процесс контейнера `webnestdev-server` (`server/src/egress/proxy-main.ts`,
  `EGRESS_MODE`). Он не расшифровывает HTTPS: `CONNECT` остаётся туннелем, в журнал попадают
  только домен, порт, причина отказа и проект. Health — `127.0.0.1:8790/__health` (режим, размер
  allowlist, соединения, счётчики отказов), его печатает выкатка.
- **Allowlist** (`server/src/egress/allowlist.ts`): реестры пакетов (npm, yarn, pypi, rubygems),
  git-хостинги, типовые CDN и шрифты. Расширяется без пересборки — `EGRESS_ALLOWLIST` в `.env`
  (через запятую), встроенный минимум при этом сохраняется. Приватные адреса, loopback, CGNAT и
  metadata-сервис (`169.254.169.254`, `metadata.google.internal`) закрыты всегда, в любом режиме.
- **Режимы:** `allowlist` (по умолчанию), `private-only` (разрешено всё публичное — аварийный
  выключатель, если allowlist ломает нужный проект), `off` (прежнее поведение: прокси не
  запускается, переменные в контейнеры не передаются).
- **Адрес прокси для контейнеров** — IP сервера в сети предпросмотра, а не имя
  `webnestdev-server` (`server/src/egress/proxy-address.ts`): `npm` разрешает хост прокси внутри
  песочницы, и под нагрузкой (gVisor, много параллельных соединений) этот запрос истекал —
  `getaddrinfo EAI_AGAIN webnestdev-server`, хотя прокси был жив и пакеты через него шли.
  Сервер находит свой IPv4 в подсети сети предпросмотра и передаёт его в `HTTP(S)_PROXY`; при
  установке из лога видно строку `[egress] адрес прокси для контейнеров проекта: http://…`.
  `EGRESS_PROXY_URL` на другом хосте по-прежнему главнее (нестандартная топология); значение по
  умолчанию из compose вычисление IP не отключает. Если сеть прочитать не удалось, остаётся
  прежний адрес по имени.
- **Запрет обхода** — `deploy/scripts/egress-firewall.sh`: правила в цепочке `DOCKER-USER` для
  сети предпросмотра и отдельной сети serverless-функций `webnestdev-functions`. Из preview
  разрешён только egress-прокси сервера на `:3128` (и ответный трафик API); контейнеры preview
  не видят друг друга, API и базу. Функциям разрешён публичный интернет, но запрещены private,
  loopback, link-local, CGNAT и metadata. Те же запреты стоят на сети `bridge` по умолчанию:
  брокер разрешает `bridge` для `create`, и без правил оттуда был виден облачный metadata.
  Порты самой ВМ (`5432` HAProxy, `5433` PostgreSQL) закрыты для подсетей Docker отдельной
  цепочкой `WEBNESTDEV-HOSTGUARD` в `INPUT`: `DOCKER-USER` видит только транзит, а запрос
  контейнера на адрес хоста приходит в `INPUT`. Исключение — подсеть сети API, иначе сервер
  потеряет базу; если сеть API не найдена (контейнеры не подняты), порты не закрываются.
  Скрипт ставят оба шага выкатки соседних нод: `node2-sync.sh` и `node3-sync.sh`. Второй ставит
  его вместе с юнитом `webnestdev-egress.service` и проверяет ядро (`DOCKER-USER`, `--dport 3128`
  и `-d 10.0.0.0/8`) — без этого шага на `node-3` оставались `EGRESS_MODE=allowlist`, но пустой
  `DOCKER-USER`.
  `apply` ждёт появления сетей Docker до `EGRESS_WAIT_SECONDS` (60 с): юнит стартует после
  `docker.service`, а compose поднимается позже, и без ожидания после загрузки правила некуда
  было ставить. Не дождался — пишет об этом и применяет правила без сетей.
  Сеть функций создаётся выкаткой до старта API
  (вне compose), а брокер разрешает ровно её имя. Выкатка кладёт скрипт в
  `/usr/local/sbin/webnestdev-egress`, включает юнит `webnestdev-egress.service` (правила
  возвращаются после перезагрузки ВМ) и **перезапускает** его, чтобы уже активный oneshot
  применил новый скрипт. Для same-bridge трафика preview нужен `br_netfilter`
  (`bridge-nf-call-iptables=1`): без него `DOCKER-USER` не видит обращения к API и соседним
  preview на той же сети. Выкатка проверяет наличие новых правил в ядре и при их отсутствии
  завершается ошибкой, а не зелёным статусом. Отключить — `EGRESS_ENFORCE=0`, но тогда функциям
  и preview снова открыт прямой выход.

Выкатка проверяет фильтр на живой системе и печатает вердикт в лог Actions:

```text
egress: прокси жив, {"ok":true,"service":"egress-proxy",…}
egress: сервер ходит наружу сам (registry.npmjs.org → 200)
egress: через прокси registry.npmjs.org отвечает (200) — установка пакетов работает
egress: посторонний домен отклонён прокси (example.com → 403)
egress: контейнер проекта ставит пакеты через прокси (200)
egress: обход закрыт (прямое соединение из контейнера проекта не открывается)
egress: same-bridge API закрыт (preview не достучался до webnestdev-server:8787)
```

Если проверка не прошла, правила снимаются и юнит выключается: открытый выход хуже закрытого, но
сломанная установка пакетов хуже обоих. Причина в том же логе.

Правила требуют root на хосте — выкатка использует `sudo -n` (как для runsc). Без него фильтр
работает только прокси-частью: установка пакетов идёт через прокси, но обход сырым сокетом
возможен — в логе будет строка «правила Docker не применены».

Диагностика на живой системе без терминала:

```bash
docker compose exec -T webnestdev-server curl -s http://127.0.0.1:8790/__health
docker compose exec -T webnestdev-server curl -s http://127.0.0.1:8787/api/health  # activity.egress
```

`activity.egress` в полном `/api/health` показывает режим, адрес прокси, число соединений и
последние отказы (`denies`: домен, проект, причина) — этого достаточно, чтобы ответить «почему
`npm install` перестал ставиться» без захода на ВМ.

## Health endpoints

- `GET /api/health` — liveness plus dependency state, **when requested from loopback inside the server**. `sandbox` carries the selected runtime (`runtime`), the two sandbox directories (`sandboxDir`, `sandboxHostDir`) and the last mount check (`mount`), and `activity.disk.path` is the directory the projects actually live in — three fields that answer "why does the sandbox terminal look empty" without a shell on the VM. `activity.process.uid`/`gid` show the user the server process actually runs as (stage 2.2), rather than what the compose file asked for. `build` is the commit SHA the running image was built from (what the deploy verifies), and `sms` names the active SMS provider with whether it sends for real and how it authenticates (`credentialKind`: a self-renewing `key` or a `token` that expires). `activity.previews.door` показывает, где живёт дверь публичных адресов: `mode: in-process` (прежнее поведение) или `mode: separate` вместе с её лимитами (`maxConnections`, `maxUpgrades`, `upgradeTimeoutMs`) и живым состоянием (`connections`, `upgrades`, `uptimeSeconds`) — по ним видно, далеко ли хост от потолка и отвечает ли второй процесс вообще. `activity.previews.addresses` lists every live preview (`mode`, `port`, `settled`, `ageSeconds`): `settled: false` on a running preview is the precise answer to "the preview says it is running and the panel is empty" — the server cannot reach the address the panel would use, and `preview-selfcheck` says why on this host. `activity.egress` — режим фильтра исходящей сети (`off`, `private-only`, `allowlist`), адрес прокси, где он живёт (`in-process`/`separate`) и, в отдельном режиме, health прокси: соединения, счётчики и последние отказы (`denies`: домен, проект, причина). Публичный ответ через Caddy содержит только `ok`, `service`, `build` и `sms`; полный — командой `docker compose exec -T webnestdev-server curl -s http://127.0.0.1:8787/api/health`.
- `GET /api/ready` — readiness; returns HTTP 503 when required dependencies are unavailable, and also when the mount check reported `mismatch` — the one sandbox failure that does not heal on its own. Снаружи ответ содержит только `ok`, `service`, `build`; подробности — тем же loopback-запросом из контейнера.
- `GET /api/node/ready` — готовность именно исполнительного узла: Docker доступен, а проверка монтирования песочницы не дала `mismatch`. Его можно использовать для health-check узла в NLB, когда API должен принимать панель, но не должен получать проекты. Снаружи ответ содержит только `ok`, `service`, `build`; подробности — loopback-запросом.
- Порт `8787` опубликован только на `127.0.0.1` хоста: наружу обязан смотреть Caddy (80/443). Проверка `curl localhost:8787` на ВМ остаётся рабочей, а обход HTTPS и Origin-проверки с внешнего адреса — нет.
