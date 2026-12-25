#!/usr/bin/env bash
#
# Деплой на ВМ. Скрипт лежит в репозитории, но выполняется НА сервере: GitHub Actions
# присылает его по SSH (`ssh … "bash -s" < deploy/scripts/vm-deploy.sh`) либо запускает
# локально, если деплой идёт с self-hosted runner на самой ВМ. Права на исполнение файлу
# не нужны — его всегда запускают через `bash`.
#
# Переменные окружения (все необязательные, кроме IMAGE_REF для MODE=image):
#   MODE=image|source          что доставлять: готовый образ или сборку из репозитория
#        cert                   только wildcard-сертификат превью: сниппет TLS, выпуск/продление
#                               и перечитывание Caddy, без скачивания образа и перезапуска сервиса
#        logs                   только показать последние строки логов сервиса (без выкатки)
#        cleanup                только обнулить логи контейнеров на ВМ (диск, а не версия)
#        prune                  только убрать старые образы и кеш сборки
#        disk                   только показать, что занимает место на диске (чтение, без уборки)#        housekeeping           только ротация логов хоста (journald, glusterfs): данные не трогает
#        token                  только синхронизировать RUNNER_TOKEN из контейнера runner в .env
#        pg-password            только записать NODE2_PG_PASSWORD из PG_PASSWORD_FILE в .env
#        repair                 починить запущенный сервис, не меняя версию: уборка образов и
#                               пересоздание контейнеров из закреплённого в .env WEBNESTDEV_IMAGE
#   IMAGE_REF=ghcr.io/…        образ для MODE=image
#   IMAGE_PULL_TIMEOUT=1200    предел одной попытки скачивания образа, секунды (0 — без предела).
#                              Своего предела у `docker pull` нет: оборванное соединение с реестром
#                              оставляет команду ждать без ошибки до общего таймаута джобы, и в логе
#                              не остаётся причины. Скачанные слои при этом лежат в хранилище Docker,
#                              поэтому оборванная попытка не теряется: следующая докачивает недостающие.
#   IMAGE_PULL_TRIES=2         сколько раз подряд пробовать скачивание (каждый раз со своим пределом)
#                              до уборки образов и повторной серии попыток.
#   APP_DIR=~/webnestdev/src   каталог развёртывания (docker-compose.yml и .env)
#   COMPOSE_FILE=docker-compose.yml
#   SYNC_COMPOSE=1             обновлять docker-compose.yml из репозитория при image-деплое.
#                              Раньше выкатка готового образа не касалась compose-файла на ВМ,
#                              и он молча оставался старым: сервер не получал SANDBOX_DIR, а
#                              контейнеры проектов монтировали чужой путь (пустой /workspace).
#   CADDY_B64=…                Caddyfile в base64 (deploy/Caddyfile, его присылает workflow); без
#                              него берётся CADDY_SRC. Файл проверяется `caddy validate` и только
#                              потом подменяет тот, что лежит рядом с compose: сломанный конфиг
#                              уронил бы HTTPS, то есть саму дверь к сервису.
#   PREVIEW_TLS_B64=…          сниппет TLS публичных превью (deploy/preview-tls.caddy) в base64;
#                              без него берётся PREVIEW_TLS_SRC. По умолчанию в нём выдача
#                              сертификата на каждое имя (on_demand); после выпуска wildcard
#                              (deploy/scripts/wildcard-cert.sh) файл на ВМ уже содержит пути к
#                              сертификату, и выкатка его не перезаписывает.
#   WILDCARD_CERT=auto|1|0      выпускать ли wildcard-сертификат превью (DNS-01 через API
#                              регистратора). auto — только когда заданы REGRU_API_USERNAME и
#                              REGRU_API_PASSWORD; 0 — не трогать. Ошибка выпуска не валит выкатку:
#                              превью просто остаются на сертификате на каждое имя.
#   REGRU_API_USERNAME, REGRU_API_PASSWORD  учётные данные API reg.ru (из GitHub secrets);
#                              в .env не пишутся и контейнерам не передаются
#   CERTS_HOST_DIR=$APP_DIR/certs  каталог wildcard-сертификатов на хосте
#                              (deploy/scripts/wildcard-cert.sh); монтируется в Caddy как /certs
#   CADDY_SERVICE=caddy        сервис фронта в compose (поднимается вместе с сервером)
#   BROKER_SERVICE=docker-broker сервис Docker-брокера (docs/DOCKER_BROKER.md)
#   CADDY_IMAGE=caddy:2.11.8-alpine@sha256:…  образ для проверки конфигурации и Caddy
#   CUSTOM_DOMAINS_CADDY_DIR=$APP_DIR/../data/caddy-custom  общий каталог custom-domains.caddy;
#                              должен совпадать с монтированием Caddy и сервера в compose
#   CADDY_DATA_HOST_DIR=$APP_DIR/../data/caddy-data  общий каталог сертификатов Caddy
#   CADDY_DATA_VOLUME=src_caddy-data  старый локальный том для однократной миграции
#   MIGRATE_SANDBOXES=1        перенести файлы проектов из старого тома в SANDBOX_DIR,
#                              если на хосте каталог пуст.
#   SERVICE=webnestdev-server  сервис в compose
#   GIT_BRANCH=main            ветка для MODE=source
#   SYSTEMD_UNIT=webnestdev    юнит, который перезапускается в MODE=source
#   SWAP_MB=4096               размер /swapfile на этой ВМ (1024..16384). Swap — страховка, а не
#                              память: без него OOM killer ядра выбирает жертву по всей машине.
#                              Шаг идемпотентен: настроенный swap нужного размера не трогается.
#   HEALTH_URL=http://127.0.0.1:8787/api/ready
#   HEALTH_TRIES=30            попыток по 2 секунды
#   VERIFY_VERSION=0           не сверять живую сборку (/api/health → build) с выкаченным тегом.
#                              По умолчанию сверяется: выкатка, которую не удалось подтвердить,
#                              откатывается на предыдущий образ и завершается ошибкой (код 5),
#                              а не оставляет на сервисе версию, о которой ничего не известно.
#   KEEP_IMAGES=2              сколько версий образа оставлять на диске: работающая и предыдущая.
#                              Предыдущая стоит 1,5–2,5 ГБ, но даёт мгновенный откат без похода в GHCR.
#                              KEEP_IMAGES=1 оставляет только работающую — когда важнее место.
#   IMAGE_REPO_PATTERN=webnestdev  какие репозитории чистить
#   PRUNE_BUILD_CACHE=all|1|0  чистка кеша сборки: всё (по умолчанию), старше недели, не трогать.
#                              По умолчанию «всё», потому что эта ВМ никогда не собирает образы:
#                              выкатка приходит готовым образом, а кеш занимал 15 ГБ.
#   DRY_RUN=1                  показать шаги, ничего не меняя
#   LOG_TAIL=80                сколько последних строк логов контейнера печатать после выкатки и в
#                              MODE=logs. 0 — не печатать.
#   SMS_CHECK=0                не проверять состояние входа по SMS после выкатки. Проверка
#                              печатает провайдера, способ аутентификации и путь, по которому
#                              прочитан ключ сервисного аккаунта, — без отправки сообщений.
#   PREVIEW_CHECK=0            не проверять сеть предпросмотра после выкатки. Проверка поднимает
#                              одноразовый контейнер на сети предпросмотра и говорит, доходит ли
#                              до него сервер (PREVIEW-NETWORK=ok|ok-after-connect|unreachable|
#                              start-failed|no-docker|image).
#                              Отказ не отменяет выкатку — это состояние хоста, а не сборки.
#   DOCKER_CHECK=0             не проверять Docker внутри контейнера сервера: есть ли команда docker
#                              и доходит ли она до демона через смонтированный сокет
#                              (DOCKER-CHECK=ok|no-cli|no-socket|failed). Без неё `spawn docker ENOENT`
#                              в логе сервера виден только тому, кто зашёл на ВМ. Отказ не отменяет
#                              выкатку — это настройка хоста, а не собранной версии.
#   PANEL_CHECK=0              не проверять, что панель, которую получит браузер, — это выкаченная
#                              сборка (PANEL-BUILD=ok|mismatch|no-asset). Проверка читает документ,
#                              берёт из него файл сборки и ищет в нём номер SHA: /api/health говорит
#                              про сервер, а фронтенд едет в том же образе отдельным бандлом.
#                              Расхождение печатается громко, но выкатку не отменяет: у сервера
#                              спереди может стоять кэширующий прокси, а откат из-за этого хуже самого
#                              расхождения.
#   SERVER_USER_CHECK=0         не проверять, что процесс сервера работает не от uid 0. Проверка
#                              читает /proc/1/status; при ошибке entrypoint печатает SERVER-USER=root.
#   SANDBOX_RUNTIME_CHECK=0     запрещено: в production проверка gVisor обязательна. Проверка
#                              ничего не запускает, только читает docker info.
#   RUNSC_INSTALL=auto         при SANDBOX_RUNTIME=runsc и отсутствии runtime установить runsc
#                              через sudo -n до запуска новой версии. `0` запрещает установку
#                              (хост уже подготовлен вручную); ошибка установки останавливает
#                              выкатку, чтобы не поднять сервер с неработающей песочницей.
#   RUNNER_SCRIPT_B64=…        содержимое deploy/scripts/update-runner.sh в base64; workflow
#   RUNNER_SCRIPT_SRC=<путь>   тот же скрипт файлом (self-hosted runner). Runner — контейнер вне
#                              compose, поэтому без этого шага он молча оставался на прежней
#                              сборке, пока сервис уже работал на новой.
#   RUNSC_SCRIPT_B64=…         содержимое deploy/scripts/install-runsc.sh в base64; workflow
#                              присылает его вместе со скриптом, чтобы не зависеть от чекаута
#                              на ВМ. Без него берётся $APP_DIR/deploy/scripts/install-runsc.sh.
#   EGRESS_FIREWALL_B64=…      то же для deploy/scripts/egress-firewall.sh: правила, закрывающие
#                              обход egress-прокси (пункт 5.1 плана). Без него берётся файл из
#                              $APP_DIR, а без файла правила не применяются — прокси остаётся.
#   RUNSC_VERSION=…            переопределить закреплённую версию gVisor (необязательно).
#   RUNSC_SUMS_SHA256=…        SHA256 файла SHA256SUMS; обязателен при другой версии, иначе встроенный.
#   ENV_FILE=<путь>            файл переменных развёртывания, по умолчанию $APP_DIR/.env.
#                              Вынесен в переменную, чтобы шаг установки ключей проверялся
#                              на копии файла, не трогая настоящий .env.
#   APP_KEY_FILE=/tmp/…        файл с ключом сервисного аккаунта Yandex Cloud, уже переданный
#                              на ВМ workflow'ом (секрет YANDEX_SA_KEY_JSON). Скрипт кладёт его
#                              в каталог секретов — тот, что смонтирован в контейнер, — и
#                              правит YANDEX_SA_KEY_FILE, если она указывает внутрь образа.
#                              Так вход по SMS перестаёт зависеть от захода на ВМ руками.
#   PLATFORM_ENV_FILE=/tmp/…   файл с парами KEY=VALUE из секретов и переменных репозитория
#                              (GITHUB_*, YANDEX_CLOUD_ID/FOLDER_ID, WEBNESTDEV_ADMIN_*).
#                              Строки, которые уже есть в .env, заменяются, новые добавляются;
#                              пустое значение ничего не трогает. Ключи, введённые в панели
#                              «Ключи сервера», всё равно важнее — они лежат в DATA_DIR и
#                              переживают выкатку.
#
# MODE=cert — только wildcard-сертификат: раз в сутки workflow запускает этот режим по расписанию,
# чтобы выпуск и продление не зависели от того, были ли на этой неделе пуши.
# MODE=prune — только уборка образов, без выкатки и без перезапуска сервиса.
# MODE=repair — уборка и пересоздание контейнеров из закреплённого образа: лечит хост, на котором
# правильная версия перестала отвечать, и не требует ни новой сборки, ни правок на ВМ.
set -euo pipefail

MODE="${MODE:-image}"
IMAGE_REF="${IMAGE_REF:-}"
APP_DIR="${APP_DIR:-$HOME/webnestdev/src}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
# Production-specific override (system PostgreSQL, shared storage) must be merged into every
# compose call. Without it `up -d` recreates the server from the base file and silently switches
# DATABASE_URL back to the legacy `postgres` container — the deploy looked green while the API
# served the wrong database.
COMPOSE_OVERRIDE="${COMPOSE_OVERRIDE:-docker-compose.override.yml}"
COMPOSE_FILES=(-f "$COMPOSE_FILE")
# Production override меняет источник базы на системный PostgreSQL, но не убирает `depends_on`
# сервера от сервиса `postgres`. Обычный `up -d` из-за этой зависимости поднимал legacy-контейнер
# при каждой выкатке: он снова занимает том и память, а сервер при этом ходит в системную базу.
# С override зависимости compose не поднимает — их роль выполняет сам override.
COMPOSE_NO_DEPS=()
if [ -f "$APP_DIR/$COMPOSE_OVERRIDE" ]; then
  COMPOSE_FILES+=(-f "$APP_DIR/$COMPOSE_OVERRIDE")
  COMPOSE_NO_DEPS+=(--no-deps)
fi
SERVICE="${SERVICE:-webnestdev-server}"
# Docker-брокер появился в compose позже сервера: на ВМ со старым файлом сервиса его просто нет,
# и выкатка ведёт себя как раньше (docs/DOCKER_BROKER.md).
BROKER_SERVICE="${BROKER_SERVICE:-docker-broker}"
# Сеть serverless-функций создаётся не compose (у неё нет сервиса-владельца), а выкаткой.
FUNCTIONS_NETWORK="${FUNCTIONS_DOCKER_NETWORK:-webnestdev-functions}"
GIT_BRANCH="${GIT_BRANCH:-main}"
SYSTEMD_UNIT="${SYSTEMD_UNIT:-webnestdev}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8787/api/ready}"
HEALTH_TRIES="${HEALTH_TRIES:-30}"
DRY_RUN="${DRY_RUN:-0}"
KEEP_IMAGES="${KEEP_IMAGES:-2}"
IMAGE_PULL_TIMEOUT="${IMAGE_PULL_TIMEOUT:-1200}"
IMAGE_PULL_TRIES="${IMAGE_PULL_TRIES:-2}"
IMAGE_REPO_PATTERN="${IMAGE_REPO_PATTERN:-webnestdev}"
PRUNE_BUILD_CACHE="${PRUNE_BUILD_CACHE:-all}"
SYNC_COMPOSE="${SYNC_COMPOSE:-1}"
COMPOSE_B64="${COMPOSE_B64:-}"
COMPOSE_SRC="${COMPOSE_SRC:-}"
CADDY_B64="${CADDY_B64:-}"
CADDY_SRC="${CADDY_SRC:-}"
CADDY_SERVICE="${CADDY_SERVICE:-caddy}"
CADDY_IMAGE="${CADDY_IMAGE:-caddy:2.11.8-alpine@sha256:f6228111e5fafa1a5238258d0858e103f10599b8d1659a146e7726681a002bb9}"
CUSTOM_DOMAINS_CADDY_DIR="${CUSTOM_DOMAINS_CADDY_DIR:-/var/lib/webnestdev/data/caddy-custom}"
CADDY_DATA_HOST_DIR="${CADDY_DATA_HOST_DIR:-/var/lib/webnestdev/data/caddy-data}"
CADDY_DATA_VOLUME="${CADDY_DATA_VOLUME:-src_caddy-data}"
CADDY_FILE="${CADDY_FILE:-Caddyfile}"
# В image-режиме на ВМ может быть старый чекаут; установщик reload-таймера едет из
# проверенного коммита и раскладывается во временный каталог.
CADDY_RELOAD_INSTALL_B64="${CADDY_RELOAD_INSTALL_B64:-}"
CADDY_RELOAD_SCRIPT_B64="${CADDY_RELOAD_SCRIPT_B64:-}"
CADDY_RELOAD_SERVICE_B64="${CADDY_RELOAD_SERVICE_B64:-}"
CADDY_RELOAD_TIMER_B64="${CADDY_RELOAD_TIMER_B64:-}"
PREVIEW_TLS_B64="${PREVIEW_TLS_B64:-}"
PREVIEW_TLS_SRC="${PREVIEW_TLS_SRC:-}"
PREVIEW_TLS_FILE="${PREVIEW_TLS_FILE:-preview-tls.caddy}"
HOST_TLS_FILE="${HOST_TLS_FILE:-host-tls.caddy}"
# Каталог wildcard-сертификатов; должен совпадать с монтированием в docker-compose.yml.
CERTS_HOST_DIR="${CERTS_HOST_DIR:-$APP_DIR/certs}"
WILDCARD_CERT="${WILDCARD_CERT:-auto}"
WILDCARD_CERT_B64="${WILDCARD_CERT_B64:-}"
WILDCARD_CERT_SRC="${WILDCARD_CERT_SRC:-}"
REGRU_API_USERNAME="${REGRU_API_USERNAME:-}"
REGRU_API_PASSWORD="${REGRU_API_PASSWORD:-}"
MIGRATE_SANDBOXES="${MIGRATE_SANDBOXES:-1}"
VERIFY_VERSION="${VERIFY_VERSION:-1}"
SMS_CHECK="${SMS_CHECK:-1}"
PREVIEW_CHECK="${PREVIEW_CHECK:-1}"
DOCKER_CHECK="${DOCKER_CHECK:-1}"
PANEL_CHECK="${PANEL_CHECK:-1}"
SERVER_USER_CHECK="${SERVER_USER_CHECK:-1}"
SANDBOX_RUNTIME_CHECK="${SANDBOX_RUNTIME_CHECK:-1}"
RUNSC_INSTALL="${RUNSC_INSTALL:-auto}"
RUNSC_SCRIPT_B64="${RUNSC_SCRIPT_B64:-}"
RUNNER_SCRIPT_B64="${RUNNER_SCRIPT_B64:-}"
RUNNER_SCRIPT_SRC="${RUNNER_SCRIPT_SRC:-}"
RUNSC_VERSION="${RUNSC_VERSION:-}"
RUNSC_SUMS_SHA256="${RUNSC_SUMS_SHA256:-}"
APP_KEY_FILE="${APP_KEY_FILE:-}"
# Ключ отдельного сервисного аккаунта для Yandex Cloud Functions (файл JSON, как APP_KEY_FILE).
FUNCTIONS_KEY_FILE="${FUNCTIONS_KEY_FILE:-}"
PLATFORM_ENV_FILE="${PLATFORM_ENV_FILE:-}"
# Имя контейнера runner на этой ВМ. По умолчанию ищется node1-runner/node2-runner:
# токен должен быть тот же, что у API, иначе удалённые песочницы остаются выключенными.
RUNNER_CONTAINER="${RUNNER_CONTAINER:-}"
# Для MODE=pg-password: файл с фактическим паролем роли webnestdev на node-2.
# Файл читается на ВМ и удаляется после записи; в лог попадает только результат.
PG_PASSWORD_FILE="${PG_PASSWORD_FILE:-}"
# Метка контейнера-пробы в проверке предпросмотра (совпадает с PREVIEW_LABEL="webnestdev.preview"
# в server/src/preview/types.ts). Нужна, чтобы убирать пробы прошлых выкаток, не трогая предпросмотры
# пользователей.
PREVIEW_CHECK_LABEL="${PREVIEW_CHECK_LABEL:-webnestdev.preview=selfcheck}"
# Файл переменных развёртывания. Путь вынесен в переменную, чтобы шаг установки ключей можно
# было проверить на копии файла, не трогая настоящий .env (и чтобы его видел тест скрипта).
ENV_FILE="${ENV_FILE:-$APP_DIR/.env}"
PREVIOUS_IMAGE=""

log(){ printf '[deploy] %s\n' "$*"; }
run(){ if [ "$DRY_RUN" = "1" ]; then log "dry-run: $*"; else "$@"; fi; }

#
# Скачивание образа для выкатки.
#
# Одна вещь, из-за которой выкатка на этом шаге выглядела зависшей, не будучи сломанной:
#
# Своего предела по времени у `docker pull` нет: повторы демона не спасают от сети, которая
# перестала отвечать, и команда ждёт до убийства всей джобы по её общему таймауту — без причины
# в логе. Здесь каждая попытка ограничена `IMAGE_PULL_TIMEOUT`, а обрыв по пределу печатает
# причину: «скачанные слои остались на диске» — это правда, хранилище Docker их сохраняет.
#
# Вывод `docker pull` в логе Actions читается и без флагов: терминала там нет, поэтому докер
# печатает каждое состояние слоя отдельной строкой («Download complete», «Pull complete»), а не
# перерисовывает одну строку возвратом каретки. Флага `--progress` у `docker pull` в CLI на ВМ
# нет: он кончался `unknown flag: --progress`, и выкатка падала до записи ключей в файл переменных.
#
pull_image(){
  local image="$1" attempt tries="${IMAGE_PULL_TRIES:-2}" seconds="${IMAGE_PULL_TIMEOUT:-1200}" code=0 limit=""
  case "$tries" in ''|*[!0-9]*) tries=2 ;; esac
  [ "$tries" -ge 1 ] || tries=1
  case "$seconds" in ''|*[!0-9]*) seconds=1200 ;; esac
  if [ "$seconds" -gt 0 ]; then
    if [ "$seconds" -ge 60 ]; then limit="$((seconds / 60)) мин"; else limit="$seconds с"; fi
  fi
  for attempt in $(seq 1 "$tries"); do
    if [ "$DRY_RUN" = "1" ]; then log "dry-run: docker pull $image"; return 0; fi
    if [ -n "$limit" ]; then
      log "скачиваю образ $image (попытка $attempt из $tries, предел $limit)"
      timeout "$seconds" docker pull "$image" </dev/null && return 0
      code=$?
    else
      log "скачиваю образ $image (попытка $attempt из $tries, без предела по времени)"
      docker pull "$image" </dev/null && return 0
      code=$?
    fi
    if [ "$code" = "124" ]; then
      log "попытка $attempt: скачивание не закончилось за $limit и ошибки не сообщило — реестр перестал отдавать слой. Уже скачанные слои остаются на диске"
    else
      log "попытка $attempt: образ не скачался (код $code)"
    fi
  done
  return 1
}

#
# Ключ прямого доступа к ВМ (публичная часть). Нужен потому, что приватного ключа к
# cloud-init паре ни у кого не осталось, а cloud-init `users-groups` повторно не выполняется:
# правка user-data через API МВС после создания ВМ ни на что не влияет. Скрипт выкатки —
# единственный процесс, у которого есть рабочий SSH-доступ к хосту, поэтому ключ ставится
# здесь: выкатка идёт по push, и ключ появляется вместе с ней. Идемпотентно: строка
# сравнивается целиком, повторная выкатка ничего не дописывает.
#
# Сам ключ в репозитории не хранится: он приходит в переменной AGENT_SSH_PUBKEY из
# GitHub (Settings → Secrets and variables → Actions → Variables). Нет переменной —
# доступа не выдаём, выкатка идёт как обычно. Отзыв доступа: удалить переменную и
# строку ключа из ~/.ssh/authorized_keys на ВМ (иначе ключ продолжит работать).
#
ACCESS_PUBLIC_KEY="${AGENT_SSH_PUBKEY:-}"
ACCESS_KEY_HOME="${ACCESS_KEY_HOME:-/home/Misha}"
install_access_key(){
  # Пустой ключ — доступа не даём, но выкатка не падает.
  [ -n "$ACCESS_PUBLIC_KEY" ] || return 0
  # Значение приходит из настроек репозитория и подставляется в authorized_keys, поэтому
  # принимаем только строку с началом настоящего публичного ключа и без кавычек/переводов
  # строк: опечатка не должна становиться лишней записью в файле доступа.
  case "$ACCESS_PUBLIC_KEY" in
    *"'"*|*'"'*|*$'\n'*|*$'\r'*) log "AGENT_SSH_PUBKEY: некорректный ключ — пропускаю"; return 0 ;;
    ssh-ed25519\ *|ssh-rsa\ *|ecdsa-sha2-nistp256\ *|ecdsa-sha2-nistp384\ *|ecdsa-sha2-nistp521\ *|sk-ssh-ed25519@openssh.com\ *|sk-ecdsa-sha2-nistp256@openssh.com\ *) ;;
    *) log "AGENT_SSH_PUBKEY: не похоже на публичный SSH-ключ — пропускаю"; return 0 ;;
  esac
  # Домашнего каталога может не быть (другое имя пользователя на хосте) — тогда шаг просто
  # ничего не делает: выкатка не должна падать из-за доступа к самой ВМ.
  [ -d "$ACCESS_KEY_HOME" ] || return 0
  if [ "$DRY_RUN" = "1" ]; then log "dry-run: добавил бы ключ доступа в $ACCESS_KEY_HOME/.ssh/authorized_keys"; return 0; fi
  mkdir -p "$ACCESS_KEY_HOME/.ssh"
  touch "$ACCESS_KEY_HOME/.ssh/authorized_keys"
  if grep -qxF "$ACCESS_PUBLIC_KEY" "$ACCESS_KEY_HOME/.ssh/authorized_keys"; then
    log "ключ доступа уже на месте"
  else
    printf '%s\n' "$ACCESS_PUBLIC_KEY" >> "$ACCESS_KEY_HOME/.ssh/authorized_keys"
    log "ключ доступа добавлен в $ACCESS_KEY_HOME/.ssh/authorized_keys"
  fi
  chmod 700 "$ACCESS_KEY_HOME/.ssh"
  chmod 600 "$ACCESS_KEY_HOME/.ssh/authorized_keys"
  # sshd игнорирует authorized_keys, если владелец не тот пользователь: под root каталог
  # принадлежал бы root, и ключ не сработал бы. Владельца берём у самого домашнего каталога.
  if [ "$(id -u)" = "0" ]; then
    local owner
    owner=$(stat -c '%U' "$ACCESS_KEY_HOME" 2>/dev/null || echo root)
    chown -R "$owner" "$ACCESS_KEY_HOME/.ssh" 2>/dev/null || true
  fi
}
install_access_key

#
# Каждая выкатка приносит новый образ (в нём Chromium — это гигабайты), и без уборки диск
# кончается за несколько деплоев. По умолчанию остаются две версии: работающая и предыдущая —
# вторая копия это 1,5–2,5 ГБ ради мгновенного отката. KEEP_IMAGES=1 оставляет только
# работающую: сам образ и так лежит в GHCR и скачивается при откате.
# Ручной откат на произвольный тег всё равно начинается с `docker pull` (см. MODE=image),
# а автоматический откат после неудачной проверки здоровья идёт ДО уборки — предыдущий
# образ в этот момент ещё на месте, поэтому откат остаётся мгновенным.
#
#
# Что именно занимает место внутри Docker. `docker system df` даёт четыре строки, и в панели они
# складываются в одну — «20 ГБ образов и слоёв», а «можно освободить» получается суммой колонки
# Reclaimable. Без расшифровки в логе это число ни на что не отвечает: Docker считает освобождаемым
# целый остановленный контейнер, хотя в его записываемом слое лежит node_modules проекта, и
# называет размер образа без вычета общих слоёв. Поэтому рядом с уборкой печатаются разделы, крупные
# образы и остановленные контейнеры — по ним видно, что убирать, а что вернётся при холодном старте.
#
log_docker_space(){
  command -v docker >/dev/null 2>&1 || return 0
  local row
  while IFS= read -r row; do
    [ -n "$row" ] || continue
    log "docker df: $(printf '%s' "$row" | tr '\t' ' ')"
  done < <(docker system df --format '{{.Type}}\t{{.TotalCount}}\t{{.Size}}\t{{.Reclaimable}}' 2>/dev/null || true)
  while IFS= read -r row; do
    [ -n "$row" ] || continue
    log "образ на диске: $(printf '%s' "$row" | tr '\t' ' ')"
  done < <(docker images --format '{{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedSince}}' 2>/dev/null | head -6 || true)
  # Ровно тот формат, который разбирает админ-API версий (`GET /api/admin/releases`): одна строка
  # JSON. В логе видно, что поля ID/Repository/Tag/Size/CreatedAt на этом Docker есть — иначе список
  # версий в панели молча оказался бы пустым, а причина была бы только в версии CLI.
  log "версия (json): $(docker images --no-trunc --format '{{json .}}' 2>/dev/null | head -1 || true)"
  while IFS= read -r row; do
    [ -n "$row" ] || continue
    log "контейнер: $(printf '%s' "$row" | tr '\t' ' ')"
  done < <(timeout 60 docker ps -a --size --format '{{.Names}}\t{{.State}}\t{{.Size}}' 2>/dev/null | head -10 || true)
}

#
# Разбор «что занимает место на диске» — рядом с docker df, но про весь раздел, а не про Docker.
#
# Вопрос «в панели 13 ГБ, а Docker показывает 5.8» одним `df` не решается: разница — это ОС,
# журналы, данные платформы и расхождение между `docker system df` и байтами на диске. Отчёт
# печатает верхний уровень корня, оба хранилища Docker (слои образов лежат в containerd, а не в
# /var/lib/docker) и каталог песочниц — то есть всё, что складывается в «занято». Только чтение,
# у каждого шага свой предел: зависший `du` не должен держать выкатку.
#
log_disk_breakdown(){
  local sudo_cmd="" sandbox_dir
  # Каталоги Docker и containerd закрыты для обычного пользователя: без sudo `du` по ним молча
  # возвращает пустоту, и самой крупной строки в отчёте нет.
  if sudo -n true 2>/dev/null; then sudo_cmd="sudo -n"; fi
  log "диск: что занимает место (только чтение)"
  df -h / 2>/dev/null | sed 's/^/[disk] /' || true
  log "верхний уровень / (топ по размеру):"
  timeout 90 $sudo_cmd du -xsh /* 2>/dev/null | sort -h | tail -10 | sed 's/^/[disk] /' || true
  log "данные Docker и containerd:"
  timeout 90 $sudo_cmd du -shx /var/lib/docker /var/lib/containerd 2>/dev/null | sort -h | sed 's/^/[disk] /' || true
  # Внутри: слои образов (containerd), writable-слои контейнеров и тома (второй каталог).
  # `-x` обязателен: /var/lib/docker/rootfs/overlayfs/<id> — те же слои ещё раз.
  timeout 90 $sudo_cmd du -shx \
    /var/lib/containerd/io.containerd.content.v1.content \
    /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs \
    /var/lib/docker/volumes /var/lib/docker/containers 2>/dev/null \
    | sort -h | sed 's/^/[disk] /' || true
  # Песочницы: путь берётся из .env, иначе на ВМ с другим SANDBOX_DIR отчёт показывал бы пустой
  # каталог вместо настоящего. Проекты уезжают в бакет по простою, но у открытых есть node_modules.
  sandbox_dir=$(grep -m1 '^SANDBOX_DIR=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
  sandbox_dir=${sandbox_dir:-/var/lib/webnestdev/sandboxes}
  if [ -d "$sandbox_dir" ]; then
    log "песочницы $sandbox_dir: $(timeout 60 du -sh "$sandbox_dir" 2>/dev/null | cut -f1 || echo неизвестно), каталогов проектов $(find "$sandbox_dir" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')"
    timeout 60 du -sh "$sandbox_dir"/*/ 2>/dev/null | sort -h | tail -5 | sed 's/^/[disk] /' || true
  else
    log "каталога песочниц нет: $sandbox_dir"
  fi
  log "журнал системы: $(journalctl --disk-usage 2>/dev/null || echo неизвестно)"
  timeout 60 $sudo_cmd du -shx /var/log /var/cache /usr /home /opt 2>/dev/null | sort -h | sed 's/^/[disk] /' || true
}

#
# Снять контейнеры, которые держат слои образов и не делают ничего полезного.
#
# `docker rmi` не удаляет образ, на который ссылается хоть один контейнер — а контейнер команды
# агента (`wnd-cmd-…`) переживает процесс, который его запустил: после перезапуска сервера или
# падения ВМ он остаётся в состоянии `created` (запуск не доехал до старта) или `exited`.
# Снаружи это выглядит как «в docker images три наших версии вместо двух» и «можно освободить
# 2.5 ГБ, но место не меняется». Задания (`wnd-job-…`) помечены меткой и снимаются здесь же:
# свои сироты сервер убирает на старте, но если он не поднялся — образ держат они.
# Предпросмотры не трогаются никогда: выключенный контейнер предпросмотра хранит логи причины
# падения и переиспользуется сервером, а у него своя уборка по простою.
#
reap_stuck_containers(){
  local ids removed=0 id
  command -v docker >/dev/null 2>&1 || return 0
  docker info >/dev/null 2>&1 || { log "уборка контейнеров: Docker не отвечает, пропускаю"; return 0; }
  # Два отдельных вызова: одинаковые ключи `--filter` в docker складываются по И, и
  # `--filter status=created --filter status=dead` не нашёл бы ничего ни в одном из состояний.
  ids=$(docker ps -aq --filter "status=created" 2>/dev/null | tr '\n' ' ' || true)
  ids="$ids $(docker ps -aq --filter "status=dead" 2>/dev/null | tr '\n' ' ' || true)"
  ids="$ids $(docker ps -aq --filter "status=exited" --filter "label=webnestdev.job=1" 2>/dev/null | tr '\n' ' ' || true)"
  ids=$(printf '%s\n' "$ids" | tr ' ' '\n' | sed '/^$/d' | sort -u | tr '\n' ' ')
  if [ -z "$ids" ]; then
    log "зависших контейнеров нет"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: снял бы зависшие контейнеры: $(printf '%s' "$ids" | sed 's/ $//')"
    return 0
  fi
  for id in $ids; do
    if docker rm -f "$id" >/dev/null 2>&1; then removed=$((removed + 1)); fi
  done
  log "сняты зависшие контейнеры: $removed (они держали слои образов)"
}

# Довести число версий до лимита по факту, а не по правилу.
#
# Классификация в `prune_images` — правило: «две последние на репозиторий, чужие репозитории
# целиком». Оно ошибается в трёх случаях: у образа два тега (в листинге две строки на один ID),
# строка репозитория не совпадает с активным (`latest` рядом с `sha-…`), и `docker rmi` не смог
# удалить образ, который в этот момент держал контейнер. Тогда «оставляю 2» остаётся обещанием,
# а на диске лежит 3 версии по 1.45 ГБ — именно это и показала выкатка 52edc54. Здесь считается
# фактический список после первой попытки, и каждый лишний образ либо удаляется, либо в лог
# попадает имя контейнера, который его держит.
enforce_image_limit(){
  local keep="$1" protect_id="${2:-}" extra id repo holders
  # Защищённый образ здесь НЕ исключается из счёта: он один из `keep` версий (обычно самая новая),
  # а не сверх них. С исключением лимит молча становился `keep+1`, и на диске лежали три версии
  # при «оставляю 2» — именно это показала выкатка 34c638f.
  extra=$(docker images --format '{{.ID}}\t{{.Repository}}\t{{.CreatedAt}}' 2>/dev/null \
    | awk -F'\t' -v pattern="$IMAGE_REPO_PATTERN" '
        index($2, pattern) == 0 { next }
        seen[$1]++ { next }
        { print $3 "\t" $1 "\t" $2 }
      ' \
    | sort -r \
    | awk -F'\t' -v keep="$keep" '{ if (++count[$3] > keep) print $2 "\t" $3 }' || true)
  if [ -z "$extra" ]; then
    log "сверх лимита $keep версий нет"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: удалил бы сверх лимита: $(printf '%s' "$extra" | cut -f1 | tr '\n' ' ')"
    return 0
  fi
  while IFS=$'\t' read -r id repo; do
    [ -n "$id" ] || continue
    # Работающий образ не удаляется даже сверх лимита: на нём стоит сервис.
    if [ -n "$protect_id" ] && [ "$id" = "$protect_id" ]; then
      log "образ $id — им поднимается сервис, не удаляю"
      continue
    fi
    if [ -n "$(docker ps -q --filter "ancestor=$id" 2>/dev/null | head -1)" ]; then
      log "образ $id работает — оставляю сверх лимита"
      continue
    fi
    if docker rmi "$id" >/dev/null 2>&1; then
      log "удалён лишний образ $id ($repo)"
    else
      holders=$(docker ps -a --filter "ancestor=$id" --format '{{.Names}} ({{.State}})' 2>/dev/null | tr '\n' ' ' || true)
      log "образ $id удалить не удалось: держат контейнеры ${holders:-неизвестно}"
    fi
  done <<< "$extra"
}

prune_images(){
  local keep="$KEEP_IMAGES"
  case "$keep" in ''|*[!0-9]*) keep=1;; esac
  local before after doomed active protected="" protected_id="" left
  before=$(docker system df --format '{{.Size}}' 2>/dev/null | tr '\n' ' ' || true)
  # Сначала освободить образы от контейнеров, и только потом удалять: иначе `rmi` отвечает
  # «образ используется» и лишняя версия остаётся до следующего прохода.
  reap_stuck_containers
  # Репозитории, которые сейчас действительно работают. Образы из остальных (схема выкатки,
  # которой больше нет: сборка на ВМ, ручной `webnestdev:production`) не нужны ни для запуска,
  # ни для откката, но проходили мимо правила «2 последних»: в своём репозитории такой образ
  # один, счёт не доходил до лимита — и 2 ГБ лежали на диске неделями.
  active=$(docker ps --format '{{.Image}}' 2>/dev/null | sed 's/[:@].*//' | sort -u || true)
  # Образ, которым сервис должен подняться после уборки, защищён, даже если его контейнер сейчас
  # не работает: MODE=repair чинит именно такой хост, и удалить версию перед её же подъёмом
  # значило бы пойти за ней в GHCR — а там её может не быть (локальная сборка) или не быть места.
  if [ -n "${PRUNE_PROTECT_IMAGE:-}" ]; then
    protected=$(docker inspect --format '{{index .RepoTags 0}}' "$PRUNE_PROTECT_IMAGE" 2>/dev/null | sed 's/[:@].*//' || true)
    # ID берётся тем же форматом, что и в списке ниже ({{.ID}}): полный sha из inspect
    # с коротким ID из списка не совпал бы, и защита молча не сработала бы.
    protected_id=$(docker images --format '{{.ID}}' "$PRUNE_PROTECT_IMAGE" 2>/dev/null | head -1 || true)
    if [ -n "$protected" ]; then
      active=$(printf '%s\n%s\n' "$active" "$protected" | sed '/^$/d' | sort -u)
      log "образ ${PRUNE_PROTECT_IMAGE} не удаляется: им поднимется сервис"
    fi
  fi
  # Один образ может быть с двумя тегами (latest и sha-…): в листинге это две строки с одним
  # ID, и без дедупликации он съел бы два места из «двух последних».
  # `|| true` — как и у строки выше: уборка вызывается и из ветки отказа выкатки, а падать там
  # она не должна. Без docker (или с ним не отвечающим) список просто оказывается пустым, и
  # выкатка продолжает свою работу и показывает свою причину.
  doomed=$(docker images --format '{{.ID}}\t{{.Repository}}\t{{.CreatedAt}}' 2>/dev/null \
    | awk -F'\t' -v pattern="$IMAGE_REPO_PATTERN" '
        index($2, pattern) == 0 { next }
        seen[$1]++ { next }
        { print $3 "\t" $1 "\t" $2 }
      ' \
    | sort -r \
    | awk -F'\t' -v keep="$keep" -v active="$active" '
        {
          inuse = 0
          total = split(active, repos, "\n")
          for (i = 1; i <= total; i++) if (repos[i] == $3) inuse = 1
          if (!inuse) { print $2; next }
          count[$3]++
          if (count[$3] > keep) print $2
        }' || true)
  log "чищу старые образы: оставляю $keep последних для репозиториев со «$IMAGE_REPO_PATTERN»"
  if [ -z "$doomed" ]; then
    log "лишних образов нет"
  elif [ "$DRY_RUN" = "1" ]; then
    log "dry-run: удалил бы образы: $(printf '%s' "$doomed" | tr '\n' ' ')"
  else
    while read -r id; do
      [ -n "$id" ] || continue
      # Версия, которой поднимается сервис, не удаляется никогда: MODE=repair чинит именно такой
      # хост, и удалить её перед её же подъёмом значило бы пойти за ней в GHCR.
      if [ -n "$protected_id" ] && [ "$id" = "$protected_id" ]; then
        log "образ $id — им поднимается сервис, не удаляю"
        continue
      fi
      # Занятый образ удалить нельзя — это нормально: он работает прямо сейчас.
      if docker rmi "$id" >/dev/null 2>&1; then
        log "удалён старый образ $id"
      else
        log "образ $id занят или уже удалён — оставляю"
      fi
    done <<< "$doomed"
    local dangling
    dangling=$(docker image prune -f 2>&1 | tail -1) || true
    log "dangling-слои: ${dangling:-нет}"
    # Кеш сборки — самая крупная строка в docker system df и самый безопасный для удаления
    # ресурс: он только ускоряет сборки, а на этой ВМ сборок нет вовсе (выкатка идёт готовым
    # образом), поэтому по умолчанию чистим всё. Фильтр until=168h на молодой ВМ не находит
    # ничего: кеш всегда свежее недели — это и было причиной, почему 15 ГБ оставались.
    local cache
    case "$PRUNE_BUILD_CACHE" in
      all)
        log "чищу весь кеш сборки"
        cache=$(docker builder prune -af 2>&1 | tail -2) || true
        log "кеш сборки: ${cache:-пусто}"
        ;;
      1)
        log "чищу кеш сборки старше недели"
        cache=$(docker builder prune -f --filter until=168h 2>&1 | tail -2) || true
        log "кеш сборки: ${cache:-нечего удалять}"
        ;;
      *) log "кеш сборки не трогаю (PRUNE_BUILD_CACHE=0)" ;;
    esac
  fi
  enforce_image_limit "$keep" "$protected_id"
  after=$(docker system df --format '{{.Size}}' 2>/dev/null | tr '\n' ' ' || true)
  log "docker system df: было [$before], стало [$after]"
  # Сколько наших версий реально осталось после доведения до лимита. Строка нужна даже когда всё
  # в порядке: она подтверждает в логе выкатки, что обещание «две версии» выполнено.
  left=$(docker images --format '{{.ID}}\t{{.Repository}}' 2>/dev/null \
    | awk -F'\t' -v pattern="$IMAGE_REPO_PATTERN" 'index($2, pattern) > 0 { print $1 }' \
    | sort -u | wc -l | tr -d ' ' || true)
  case "$left" in ''|*[!0-9]*) left=0;; esac
  if [ "$left" -gt "$keep" ]; then
    log "ВНИМАНИЕ: наших версий на диске $left при KEEP_IMAGES=$keep — причина в строке «держат контейнеры» выше; сторож сервера снимает такие контейнеры каждые SANDBOX_REAP_INTERVAL_MINUTES"
  else
    log "наших версий на диске: $left (KEEP_IMAGES=$keep)"
  fi
}

# «Логи выкатки» на ВМ — это json-логи контейнеров, а не файлы деплоя: скрипт ничего не пишет
# в файлы. В compose драйвер логирования не задан, поэтому docker пишет их без ограничения
# размера, и сервис, проживший неделю с агентом и песочницами, оставляет гигабайты в
# /var/lib/docker/containers — место кончается раньше, чем образы, а pull падает с «no space
# left on device». Файл обнуляется, а не удаляется: docker держит его открытым, и `rm`
# освободил бы место только после перезапуска контейнера, а truncate работает сразу и
# работающему сервису не мешает (новые строки дописываются с начала файла).
cleanup_logs(){
  local before after freed=0 size path id ids
  before=$(df -Pk / | awk 'NR==2{print $4}')
  ids=""
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    if [ -f "$COMPOSE_FILE" ]; then
      ids=$(docker compose "${COMPOSE_FILES[@]}" ps -q 2>/dev/null | tr '\n' ' ' || true)
    fi
    [ -n "$ids" ] || ids=$(docker ps -q 2>/dev/null | tr '\n' ' ' || true)
  else
    log "docker не отвечает — контейнерные логи не вижу, обнуляю только файлы /var/log"
  fi
  log "логи: контейнеров найдено $(printf '%s' "$ids" | wc -w | tr -d ' ')"
  for id in $ids; do
    path=$(docker inspect --format '{{.LogPath}}' "$id" 2>/dev/null) || continue
    [ -n "$path" ] && [ -f "$path" ] || continue
    size=$(stat -c %s "$path" 2>/dev/null || echo 0)
    if [ "$DRY_RUN" = "1" ]; then
      log "dry-run: обнулил бы $path (${size} байт)"
      continue
    fi
    if truncate -s 0 "$path" 2>/dev/null || sudo truncate -s 0 "$path" 2>/dev/null; then
      log "обнулён $path: ${size} байт"
      freed=$((freed + size))
    else
      log "не смог обнулить $path — оставляю"
    fi
  done
  # Свои файлы деплой не пишет, но на ВМ могли остаться логи прежних запусков (cron-уборка).
  for path in /var/log/webnestdev*.log; do
    [ -f "$path" ] || continue
    size=$(stat -c %s "$path" 2>/dev/null || echo 0)
    [ "$size" -gt 0 ] || continue
    if [ "$DRY_RUN" = "1" ]; then
      log "dry-run: обнулил бы $path (${size} байт)"
      continue
    fi
    if truncate -s 0 "$path" 2>/dev/null || sudo truncate -s 0 "$path" 2>/dev/null; then
      log "обнулён $path: ${size} байт"
      freed=$((freed + size))
    else
      log "не смог обнулить $path — оставляю"
    fi
  done
  after=$(df -Pk / | awk 'NR==2{print $4}')
  log "логи выкатки очищены: освобождено $((freed / 1024 / 1024)) МБ; свободно на / было $((before / 1024)) МБ, стало $((after / 1024)) МБ"
}

#
# MODE=disk: что именно занимает место на диске. Вопрос «на / занято 15 ГБ, где они» одним
# `df` не отвечается: на этой ВМ почти всё место — это Docker (слои образов с Chromium,
# записываемые слои контейнеров, json-логи без лимита размера, кеш сборки) и каталог песочниц,
# где каждый проект несёт свой node_modules. Отчёт печатает эти слои по отдельности, чтобы
# уборка (prune / cleanup) была решением, а не догадкой. Только чтение: ничего не удаляет,
# сервис не перезапускает.
#
disk_report(){
  local sandbox_dir total sudo_cmd=""
  # Каталоги Docker и containerd закрыты для обычного пользователя: без sudo `du` по ним
  # молча возвращает пустоту, отчёт выглядит полным, а самой крупной строки в нём нет.
  if sudo -n true 2>/dev/null; then sudo_cmd="sudo -n"; fi
  log "диск: считаю, что занимает место (только чтение, ничего не меняю)"
  df -h / 2>/dev/null | sed 's/^/[disk] /' || true
  [ -n "$sudo_cmd" ] || log "sudo без пароля недоступен — каталоги Docker могут быть не видны"

  log "каталоги верхнего уровня на / (по убыванию):"
  timeout 180 $sudo_cmd du -xsh /* 2>/dev/null | sort -h | tail -12 | sed 's/^/[disk] /' || true

  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    log "docker не отвечает — docker-часть отчёта пропущена"
  else
    log "docker system df (образы / контейнеры / тома / кеш сборки):"
    docker system df 2>&1 | sed 's/^/[disk] /' || true
    # -v показывает каждый том и каждый образ отдельно: именно здесь видно, что postgres-data
    # или webnestdev-data — это гигабайты, а не «docker вообще».
    log "docker system df -v (по томам и образам):"
    docker system df -v 2>&1 | head -60 | sed 's/^/[disk] /' || true
    # Слои образов лежат не обязательно в /var/lib/docker: на этой ВМ Docker работает через
    # containerd, и все 5 ГБ образов — в /var/lib/containerd. Один список без второго
    # показывал бы «105 МБ на образы» и уводил бы от настоящей причины.
    # `-x` обязателен: /var/lib/docker/rootfs/overlayfs/<id> — это смонтированные корни
    # работающих контейнеров, то есть те же слои образа ещё раз. Без -x один и тот же образ
    # считается дважды (105 МБ занимаемого превращаются в «2.2 ГБ»).
    # Итог и его состав считаются отдельными вызовами: `du` не считает путь дважды, поэтому
    # каталог, перечисленный после своих подкаталогов, показал бы только неучтённый остаток.
    log "каталоги демона (итого):"
    timeout 180 $sudo_cmd du -shx /var/lib/docker /var/lib/containerd 2>/dev/null \
      | sort -h | sed 's/^/[disk] /' || true
    log "внутри (слои образов и writable-слои контейнеров):"
    timeout 180 $sudo_cmd du -shx \
      /var/lib/containerd/io.containerd.content.v1.content \
      /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs \
      /var/lib/docker/volumes /var/lib/docker/containers 2>/dev/null \
      | sort -h | sed 's/^/[disk] /' || true
    log "образы на диске:"
    docker images --format '{{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedSince}}' 2>/dev/null \
      | head -20 | sed 's/^/[disk] /' || true
  fi

  # Путь песочниц читается из того же .env, что читает compose ($SANDBOX_DIR): считать по
  # догадке «/var/lib/webnestdev/sandboxes» значило бы показать пустой каталог на ВМ, где
  # каталог задан иначе.
  sandbox_dir=$(grep -m1 '^SANDBOX_DIR=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
  sandbox_dir=${sandbox_dir:-/var/lib/webnestdev/sandboxes}
  if [ -d "$sandbox_dir" ]; then
    total=$(timeout 180 du -sh "$sandbox_dir" 2>/dev/null | cut -f1 || true)
    log "песочницы $sandbox_dir: всего ${total:-неизвестно}, каталогов проектов $(find "$sandbox_dir" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')"
    log "крупнейшие проекты (каталог = id проекта):"
    timeout 180 du -sh "$sandbox_dir"/*/ 2>/dev/null | sort -h | tail -12 | sed 's/^/[disk] /' || true
  else
    log "каталога песочниц нет: $sandbox_dir"
  fi

  log "каталог развёртывания $APP_DIR:"
  timeout 120 du -shx "$APP_DIR" 2>/dev/null | sed 's/^/[disk] /' || true
  log "журнал системы: $(journalctl --disk-usage 2>/dev/null || echo 'неизвестно')"
  timeout 60 $sudo_cmd du -sh /var/log /var/cache /swapfile 2>/dev/null \
    | sort -h | sed 's/^/[disk] /' || true
  log "готово: отчёт ничего не менял"
}

#
# Значения секретов из .env вырезаются из любого текста, который уходит в лог Actions: строки
# ошибок провайдеров иногда цитируют запрос целиком (`Authorization: Bearer …`, `Api-Key …`), а
# лог выкатки читают и люди, и GitHub. Маскируются значения переменных, в имени которых есть
# KEY/TOKEN/SECRET/PASSWORD (короче 12 символов — не секреты: `1`, `true`), плюс общие шаблоны.
#
mask_secrets(){
  local line name value escaped args=()
  if [ -f "$ENV_FILE" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      line=$(printf '%s' "$line" | tr -d '\r')
      printf '%s' "$line" | grep -Eq '^[A-Z_][A-Z0-9_]*=' || continue
      name=${line%%=*}
      value=${line#*=}
      [ "${#value}" -ge 12 ] || continue
      printf '%s' "$name" | grep -Eqi 'KEY|TOKEN|SECRET|PASSWORD' || continue
      escaped=$(printf '%s' "$value" | sed 's/[][\.*^$|&/\\]/\\&/g')
      args+=(-e "s|$escaped|***|g")
    done < "$ENV_FILE"
  fi
  args+=(-e 's|\(Authorization:[[:space:]]*Bearer[[:space:]]*\)[^"[:space:]]*|\1***|Ig' -e 's|\(Api-Key[[:space:]][[:space:]]*\)[^"[:space:]]*|\1***|Ig' -e 's|\(token=\)[^"&[:space:]]*|\1***|Ig')
  sed "${args[@]}"
}

#
# MODE=logs: последние строки логов сервиса печатаются в лог выкатки, чтобы «сервер пишет
# [web] ключ есть или нет» и «SMS не уходит» читались из Actions, а не требовали захода на ВМ.
# Сервис не перезапускается и ничего не меняет: это чтение.
#
dump_container_logs(){
  local service=${1:-$SERVICE} tail_lines out
  tail_lines=${LOG_TAIL:-80}
  case "$tail_lines" in ''|*[!0-9]*) tail_lines=80 ;; esac
  [ "$tail_lines" -gt 0 ] || { log "логи контейнера не печатаю (LOG_TAIL=0)"; return 0; }
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    log "docker не отвечает — логи контейнера не прочитать"
    return 1
  fi
  out=$(docker compose "${COMPOSE_FILES[@]}" logs --no-color --tail "$tail_lines" "$service" 2>&1 || true)
  if [ -z "$out" ]; then
    log "логов нет: сервис $service ещё не запускался"
    return 0
  fi
  printf '%s\n' "$out" | mask_secrets | sed 's/^/[container] /'
  log "показаны последние $tail_lines строк логов $service"
}

# /api/ready проверяет и хранилище, и доступность Docker для песочниц: деплой считается
# успешным только тогда, когда сервис действительно готов обслуживать запросы.
wait_for_health(){
  local attempt body
  for attempt in $(seq 1 "$HEALTH_TRIES"); do
    if body=$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null); then
      log "сервис готов (попытка $attempt): $body"
      return 0
    fi
    sleep 2
  done
  log "сервис не поднялся за $((HEALTH_TRIES * 2)) с: $HEALTH_URL"
  # /api/health отвечает даже тогда, когда readiness не пройден, и показывает причину.
  local diagnostic="${HEALTH_URL%/*}/health"
  log "диагностика $diagnostic:"
  curl -sS --max-time 5 "$diagnostic" 2>&1 | head -c 500 || true
  printf '\n'
  # Почему сервис молчит, из /api/health не видно, если процесс не слушает вовсе: тогда
  # ответить просто некому, и единственный след — логи контейнера. Без этой строки отказ
  # выкатки выглядит как «не поднялся за 60 с» и требует SSH, которого на ВМ нет.
  if command -v docker >/dev/null 2>&1 && [ -f "$COMPOSE_FILE" ]; then
    log "состояние контейнеров:"
    docker compose "${COMPOSE_FILES[@]}" ps 2>&1 | sed 's/^/[deploy] /' | tail -8 || true
    log "логи $SERVICE (последние 80 строк):"
    # `--no-color` и `--tail`: строка и так уходит в лог Actions, а весь вывод не нужен.
    docker compose "${COMPOSE_FILES[@]}" logs --no-color --tail=80 "$SERVICE" 2>&1 \
      | sed 's/^/[deploy] /' | tail -80 || true
  fi
  return 1
}

#
# Образ запущенного контейнера. Если compose почему-то не пересоздал контейнер, он остаётся
# на прежнем образе, а /api/ready при этом отвечает «готов»: снаружи это выглядит как
# «выкатка прошла успешно, а сайт показывает старую версию».
#
running_image(){
  local cid
  cid=$(docker compose "${COMPOSE_FILES[@]}" ps -q "$SERVICE" 2>/dev/null | head -1 || true)
  [ -n "$cid" ] || return 0
  docker inspect --format '{{.Config.Image}}' "$cid" 2>/dev/null || true
}

# Сборка, которая работает прямо сейчас: /api/health отдаёт build — SHA коммита, зашитый
# в образ при сборке (см. server/Dockerfile).
live_build(){
  local body
  body=$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null) || return 0
  printf '%s' "$body" | sed -n 's/.*"build":"\([^"]*\)".*/\1/p'
}

# SHA из тега выкатываемого образа: `sha-1a2b3c…`.
image_sha(){ printf '%s' "$1" | sed -n 's/.*:sha-\([0-9a-fA-F]\{7,\}\)$/\1/p'; }

# Выкатка считается состоявшейся только тогда, когда контейнер работает на выкаченном образе,
# а сервис сообщает ту же сборку. Без этой проверки расхождение замечает только человек —
# и уже как «на сайте снова старая версия», без следов в логе выкатки.
verify_version(){
  local expected_sha="$1" actual_image live
  actual_image=$(running_image)
  if [ -n "$IMAGE_REF" ] && [ "$actual_image" != "$IMAGE_REF" ]; then
    log "ПРОВЕРКА ВЕРСИИ: контейнер работает на образе «${actual_image:-неизвестно}», а выкатывали $IMAGE_REF"
    return 1
  fi
  if [ "$VERIFY_VERSION" != "1" ] || [ -z "$expected_sha" ]; then
    log "ПРОВЕРКА ВЕРСИИ пропущена (VERIFY_VERSION=$VERIFY_VERSION, sha в теге: ${expected_sha:-нет})"
    return 0
  fi
  live=$(live_build)
  case "$live" in
    "$expected_sha"*) log "ПРОВЕРКА ВЕРСИИ: на сервере работает выкаченная сборка $live" ; return 0 ;;
    "") log "ПРОВЕРКА ВЕРСИИ: сервис не сообщил сборку — сверять нечем" ; return 0 ;;
    *) log "ПРОВЕРКА ВЕРСИИ: на сервере сборка $live, а выкатывали $expected_sha" ; return 1 ;;
  esac
}

# Неудачная выкатка не должна оставлять сервис на неподтверждённой версии: прежний образ ещё
# на диске (уборка идёт только после успеха), поэтому возврат к нему — это одна команда, а не
# повторная сборка. Именно этого не хватало: упавшая выкатка молча оставляла то, что было,
# и «старая версия на сайте» не была видна ни в одном логе.
rollback(){
  local previous="$1"
  [ -n "$previous" ] || { log "предыдущий образ неизвестен — откатываться не на что"; return 1; }
  log "возвращаю предыдущий образ $previous"
  export WEBNESTDEV_IMAGE="$previous"
  run docker compose "${COMPOSE_FILES[@]}" up -d --no-build "${COMPOSE_NO_DEPS[@]}" "$SERVICE"
  if wait_for_health; then
    # Откат — тоже рабочая версия: закрепляем её в .env, иначе после перезагрузки compose
    # поднимет то, что там записано (или локальный образ по умолчанию).
    pin_image "$previous"
    log "откат вернул рабочую версию: $previous"
    return 0
  fi
  log "откат не поднялся — смотрите docker compose logs $SERVICE на ВМ"
  return 1
}

#
# Образ, которым живёт сервис, записывается в .env развёртывания.
#
# compose описывает сервис как `image: ${WEBNESTDEV_IMAGE:-webnestdev:production}` с секцией
# `build:`. Выкатка подставляет WEBNESTDEV_IMAGE только в своём окружении, а в .env его не было —
# и после любой перезагрузки (restart-политика, `docker compose up` руками) compose брал локальный
# образ по умолчанию, собранный неизвестно когда. Именно так 17 октября ВМ поднялась на сборке
# четырёхдневной давности, хотя выкатка была успешной. Здесь значение закрепляется: перезапуск
# поднимает ровно ту версию, которую выкатили (или на которую откатились).
#
pin_image(){
  local image="$1" current
  [ -n "$image" ] || return 0
  [ -f "$ENV_FILE" ] || { log "образ ${image} не закреплён: ${ENV_FILE} нет"; return 0; }
  current=$(grep -m1 '^WEBNESTDEV_IMAGE=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
  if [ "$current" = "$image" ]; then
    log "WEBNESTDEV_IMAGE уже закреплён: $image"
    return 0
  fi
  cp "$ENV_FILE" "$ENV_FILE.bak" 2>/dev/null || true
  if grep -q '^WEBNESTDEV_IMAGE=' "$ENV_FILE"; then
    sed -i "s|^WEBNESTDEV_IMAGE=.*|WEBNESTDEV_IMAGE=$image|" "$ENV_FILE"
  else
    printf 'WEBNESTDEV_IMAGE=%s\n' "$image" >> "$ENV_FILE"
  fi
  log "WEBNESTDEV_IMAGE=$image (прежнее: ${current:-не было}) — после перезагрузки поднимется эта сборка"
}

#
# compose-файл на ВМ и файл в репозитории — два разных файла, и раньше они расходились молча:
# выкатка готового образа обновляла только образ. Из-за этого ВМ работала со старым compose без
# SANDBOX_DIR, сервер писал проекты в каталог по умолчанию, а контейнеры проектов монтировали
# путь на хосте — терминал песочницы показывал пустую папку при живых файлах агента.
# Файл проверяется `docker compose config` ДО подмены: если в .env нет нужной переменной,
# присланный compose не станет валидным, и подмена сломала бы выкатку, которую старый вытянет.
install_compose(){
  if [ "$SYNC_COMPOSE" != "1" ]; then
    log "compose не синхронизирую (SYNC_COMPOSE=0)"
    return 0
  fi
  local staged="$APP_DIR/.docker-compose.yml.synced"
  if [ -n "$COMPOSE_B64" ]; then
    if ! printf '%s' "$COMPOSE_B64" | base64 -d > "$staged" 2>/dev/null; then
      log "присланный compose не распаковался — оставляю файл на ВМ"
      rm -f "$staged"
      return 1
    fi
  elif [ -n "$COMPOSE_SRC" ] && [ -f "$COMPOSE_SRC" ]; then
    cp "$COMPOSE_SRC" "$staged"
  else
    log "compose не передан — оставляю файл на ВМ"
    return 0
  fi
  if ! (cd "$APP_DIR" && docker compose -f "$staged" config -q 2>&1 | sed 's/^/[deploy]   /'); then
    log "присланный compose не проходит проверку — оставляю текущий"
    rm -f "$staged"
    return 1
  fi
  if cmp -s "$staged" "$APP_DIR/$COMPOSE_FILE"; then
    log "$COMPOSE_FILE уже совпадает с репозиторием"
    rm -f "$staged"
    return 0
  fi
  log "обновляю $COMPOSE_FILE из репозитория (прежний — $COMPOSE_FILE.bak)"
  cp "$APP_DIR/$COMPOSE_FILE" "$APP_DIR/$COMPOSE_FILE.bak" 2>/dev/null || true
  mv "$staged" "$APP_DIR/$COMPOSE_FILE"
}

# Override раньше жил только на ВМ и после выкатки образа оставался старым: приватный порт
# owner-routing и WEBNESTDEV_API_ADDRESS не появлялись, хотя код уже был готов. Файл берём из
# репозитория (deploy/node1|node2) и проверяем вместе с base compose до подмены.
install_compose_override(){
  if [ "$SYNC_COMPOSE" != "1" ]; then
    log "override не синхронизирую (SYNC_COMPOSE=0)"
    return 0
  fi
  local src="${COMPOSE_OVERRIDE_SRC:-}"
  local staged="$APP_DIR/.docker-compose.override.yml.synced"
  if [ -n "${COMPOSE_OVERRIDE_B64:-}" ]; then
    if ! printf '%s' "$COMPOSE_OVERRIDE_B64" | base64 -d > "$staged" 2>/dev/null; then
      log "присланный override не распаковался — оставляю файл на ВМ"
      rm -f "$staged"
      return 1
    fi
  else
    if [ -z "$src" ]; then
      src="$(dirname "$COMPOSE_SRC")/deploy/node1/docker-compose.override.yml"
    fi
    [ -f "$src" ] || src="$APP_DIR/deploy/node1/docker-compose.override.yml"
    if [ ! -f "$src" ]; then
      log "override $src не найден — оставляю файл на ВМ"
      return 0
    fi
    cp "$src" "$staged"
  fi
  if ! (cd "$APP_DIR" && docker compose -f "$COMPOSE_FILE" -f "$staged" config -q 2>&1 | sed 's/^/[deploy]   /'); then
    log "присланный override не проходит проверку — оставляю текущий"
    rm -f "$staged"
    return 1
  fi
  if cmp -s "$staged" "$APP_DIR/$COMPOSE_OVERRIDE"; then
    log "$COMPOSE_OVERRIDE уже совпадает с репозиторием"
    rm -f "$staged"
    return 0
  fi
  log "обновляю $COMPOSE_OVERRIDE из репозитория (прежний — $COMPOSE_OVERRIDE.bak)"
  cp "$APP_DIR/$COMPOSE_OVERRIDE" "$APP_DIR/$COMPOSE_OVERRIDE.bak" 2>/dev/null || true
  mv "$staged" "$APP_DIR/$COMPOSE_OVERRIDE"
}

#
# Значение переменной окружения сервиса из уже разрешённого compose-файла: домен превью и адрес
# ACME живут в .env на ВМ, а выкатка его не читает.
#
compose_env_value(){
  # Пустое значение пропускаем: у сервера PREVIEW_PUBLIC_DOMAIN по умолчанию пустой, и первая
  # строка в выводе может оказаться именно его.
  docker compose "${COMPOSE_FILES[@]}" config 2>/dev/null | awk -v key="$1:" '
    $1 == key { v = $2; gsub(/"/, "", v); if (v != "") { print v; exit } }'
}

#
# Обновлённый wildcard-сертификат превью нужен обеим нодам: NLB распределяет запросы, и Caddy
# на node-2 тоже обслуживает `<проект>.preview.<домен>`. wildcard-cert.sh перечитывает только
# локальный Caddy, поэтому после выпуска/продления передаём сертификат и сниппет на node-2 (как
# install-host-cert.sh для origin-сертификата). Недоступная node-2 — не ошибка: сертификат
# доедет при следующей выкатке через node2-sync.sh.
#
sync_preview_wildcard_to_node2(){
  local cert_dir="$CERTS_HOST_DIR/preview" snippet="$APP_DIR/$PREVIEW_TLS_FILE"
  local key="${NODE2_SSH_KEY:-$HOME/.ssh/node2_key}"
  local host="${NODE2_HOST:-10.0.0.5}" user="${NODE2_USER:-ubuntu}" app_dir="${NODE2_APP_DIR:-/home/ubuntu/webnestdev/src}"
  [ -f "$cert_dir/fullchain.pem" ] && [ -f "$cert_dir/key.pem" ] || return 0
  [ -f "$snippet" ] && grep -q '/certs/preview/fullchain.pem' "$snippet" || return 0
  if [ ! -f "$key" ]; then
    log "wildcard: нет ключа node-2 ($key) — обновлённый сертификат превью остался на node-1"
    return 0
  fi
  local ssh_opts=(-i "$key" -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10)
  if ! ssh "${ssh_opts[@]}" "$user@$host" true </dev/null 2>/dev/null; then
    log "wildcard: node-2 недоступна — обновлённый сертификат превью доедет при следующей выкатке"
    return 0
  fi
  if ! tar -C "$APP_DIR" -czf - certs/preview/fullchain.pem certs/preview/key.pem |
      ssh "${ssh_opts[@]}" "$user@$host" \
        "mkdir -p '$app_dir/certs/preview' && chmod 700 '$app_dir/certs/preview' && tar -xzf - -C '$app_dir' && chmod 644 '$app_dir/certs/preview/fullchain.pem' && chmod 600 '$app_dir/certs/preview/key.pem'"; then
    log "wildcard: не удалось передать сертификат превью на node-2"
    return 0
  fi
  if ! ssh "${ssh_opts[@]}" "$user@$host" "cat > '$app_dir/$PREVIEW_TLS_FILE'" < "$snippet"; then
    log "wildcard: не удалось передать $PREVIEW_TLS_FILE на node-2"
    return 0
  fi
  ssh "${ssh_opts[@]}" "$user@$host" \
    "docker exec src-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || docker restart src-caddy-1 >/dev/null" \
    </dev/null 2>/dev/null || log "wildcard: node-2 не перечитала Caddy — проверьте Caddy вручную"
  log "wildcard: сертификат превью обновлён и на node-2"
}

#
# Wildcard-сертификат превью: `*.PREVIEW_PUBLIC_DOMAIN`.
#
# Ручного шага быть не может — на ВМ нет терминала, — поэтому выпуск делает выкатка, когда в
# GitHub secrets лежат учётные данные API регистратора. Скрипт идемпотентен: пока сертификату
# больше 30 дней, он только перечитывает Caddy; продление — cron, который ставит себе acme.sh.
# Ошибка выпуска не валит выкатку: без wildcard превью работает на сертификате на каждое имя —
# медленнее и с расходом лимита Let's Encrypt, но живо.
#
install_wildcard_cert(){
  if [ "$WILDCARD_CERT" = "0" ]; then
    log "wildcard не выпускаю (WILDCARD_CERT=0)"
    return 0
  fi
  # Каталог создаём до `compose up`: иначе Docker создаст его сам от root, и выкатка уже не сможет
  # туда писать (а сертификат кладёт именно она).
  mkdir -p "$CERTS_HOST_DIR" 2>/dev/null || log "не удалось создать $CERTS_HOST_DIR"
  if [ -z "$REGRU_API_USERNAME" ] || [ -z "$REGRU_API_PASSWORD" ]; then
    log "учётные данные API reg.ru не заданы — превью остаются на сертификате на каждое имя"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: выпуск wildcard-сертификата пропущен"
    return 0
  fi
  local script="$APP_DIR/.wildcard-cert.sh" domain site
  if [ -n "$WILDCARD_CERT_B64" ]; then
    if ! printf '%s' "$WILDCARD_CERT_B64" | base64 -d > "$script" 2>/dev/null; then
      log "wildcard-скрипт не распаковался — сертификат не выпускаю"
      rm -f "$script"
      return 0
    fi
  elif [ -n "$WILDCARD_CERT_SRC" ] && [ -f "$WILDCARD_CERT_SRC" ]; then
    cp "$WILDCARD_CERT_SRC" "$script"
  else
    log "wildcard-скрипт не передан — сертификат не выпускаю"
    return 0
  fi
  domain=$(compose_env_value PREVIEW_PUBLIC_DOMAIN)
  if [ -z "$domain" ]; then
    site=$(compose_env_value WEBNESTDEV_SITE_DOMAIN)
    if [ -n "$site" ] && [ "$site" != "localhost" ]; then domain="preview.$site"; fi
  fi
  if [ -z "$domain" ] || [ "$domain" = "off" ]; then
    log "публичный домен превью не задан — wildcard не нужен"
    rm -f "$script"
    return 0
  fi
  log "проверяю wildcard-сертификат для *.$domain"
  if APP_DIR="$APP_DIR" PREVIEW_PUBLIC_DOMAIN="$domain" CERTS_HOST_DIR="$CERTS_HOST_DIR" \
      REGRU_API_Username="$REGRU_API_USERNAME" REGRU_API_Password="$REGRU_API_PASSWORD" \
      ACME_EMAIL="$(compose_env_value ACME_EMAIL)" ACME_SH_INSTALL=1 \
      bash "$script" --issue; then
    # Скрипт выходит успешно и когда выпуск отложен паузой после неудачи — это не «сертификат
    # готов», поэтому смотрим на файлы, а не на код возврата.
    if [ -f "$CERTS_HOST_DIR/preview/fullchain.pem" ]; then
      log "wildcard в порядке: $CERTS_HOST_DIR/preview"
      sync_preview_wildcard_to_node2
    else
      log "выпуск отложен (пауза после неудачной попытки) — превью пока на сертификате на каждое имя"
    fi
  else
    log "wildcard не выпущен — превью работают на сертификате на каждое имя (выкатка продолжается)"
  fi
  rm -f "$script"
}

install_preview_tls(){
  if [ "$SYNC_COMPOSE" != "1" ]; then
    log "сниппет TLS не синхронизирую (SYNC_COMPOSE=0)"
    return 0
  fi
  local target="$APP_DIR/$PREVIEW_TLS_FILE" staged="$APP_DIR/.$PREVIEW_TLS_FILE.synced"
  if [ -d "$target" ]; then
    # Docker создал каталог на месте отсутствующего файла при первом подъёме Caddy.
    rmdir "$target" 2>/dev/null || { log "$target — каталог, а не файл: уберите его руками"; return 1; }
  fi
  # Выпущенный wildcard — это решение эксплуатации, а не версия файла в репозитории: если на ВМ
  # сниппет уже ссылается на сертификат, оставляем его, иначе каждая выкатка откатывала бы Caddy
  # на выдачу по одному имени и тратила лимит Let's Encrypt.
  if [ -f "$target" ] && grep -q '/certs/' "$target"; then
    log "$PREVIEW_TLS_FILE уже указывает на wildcard-сертификат — оставляю как есть"
    return 0
  fi
  if [ -n "$PREVIEW_TLS_B64" ]; then
    if ! printf '%s' "$PREVIEW_TLS_B64" | base64 -d > "$staged" 2>/dev/null; then
      log "присланный $PREVIEW_TLS_FILE не распаковался — оставляю файл на ВМ"
      rm -f "$staged"
      return 1
    fi
  elif [ -n "$PREVIEW_TLS_SRC" ] && [ -f "$PREVIEW_TLS_SRC" ]; then
    cp "$PREVIEW_TLS_SRC" "$staged"
  else
    # Не передан: либо оставляем то, что на ВМ, либо — на свежей машине — пишем on_demand,
    # иначе `import` в Caddyfile сошлётся на отсутствующий путь (Docker создал бы там каталог).
    if [ -f "$target" ]; then
      log "$PREVIEW_TLS_FILE не передан — оставляю файл на ВМ"
      return 0
    fi
    log "$PREVIEW_TLS_FILE не передан и на ВМ его нет — записываю on_demand по умолчанию"
    [ -d "$target" ] && rmdir "$target" 2>/dev/null || true
    printf 'tls {\n\ton_demand\n}\n' > "$staged"
  fi
  if cmp -s "$staged" "$target"; then
    rm -f "$staged"
    return 0
  fi
  # Запись поверх, а не `mv`: файл смонтирован в контейнер отдельным файлом (см. install_caddyfile).
  if ! cat "$staged" > "$target"; then
    log "не удалось записать $PREVIEW_TLS_FILE — на ВМ остаётся прежний файл"
    rm -f "$staged"
    return 1
  fi
  rm -f "$staged"
  log "обновил $PREVIEW_TLS_FILE из репозитория"
}

# Сниппет host-блока обязан существовать до запуска Caddy: Caddyfile подключает его через
# `import`, и на свежей ВМ без файла контейнер не поднимется. Wildcard-сертификат ставится
# отдельно; on_demand оставляет рабочими сайты, у которых сертификат уже выпущен.
ensure_host_tls_snippet(){
  local target="$APP_DIR/$HOST_TLS_FILE"
  [ -e "$target" ] && return 0
  printf 'tls {\n\ton_demand\n}\n' > "$target"
  log "$HOST_TLS_FILE отсутствовал — записал on_demand (wildcard ставится отдельно)"
}

# Каталог custom domains должен существовать до проверки Caddyfile: Caddy импортирует его
# через glob, а на свежей ВМ без файла проверка не видит ни одного site-блока. Пустой файл
# безопасен — Caddy принимает config без пользовательских доменов.
ensure_custom_domains_dir(){
  local dir="$CUSTOM_DOMAINS_CADDY_DIR" file="$CUSTOM_DOMAINS_CADDY_DIR/custom-domains.caddy"
  local modes="$CUSTOM_DOMAINS_CADDY_DIR/hosting-modes.map"
  local redirects="$CUSTOM_DOMAINS_CADDY_DIR/hosting-redirects.map"
  local panelmap="$CUSTOM_DOMAINS_CADDY_DIR/panel-api.map"
  if ! mkdir -p "$dir" 2>/dev/null; then
    if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      sudo -n mkdir -p "$dir"
    else
      log "не удалось создать $dir — Caddy не сможет прочитать custom domains"
      return 1
    fi
  fi
  if [ ! -f "$file" ]; then
    if ! printf '# Сгенерировано API; временный пустой файл до первого прохода.\n' > "$file" 2>/dev/null; then
      if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
        printf '# Сгенерировано API; временный пустой файл до первого прохода.\n' | sudo -n tee "$file" >/dev/null
      else
        log "не удалось создать $file"
        return 1
      fi
    fi
  fi
  # `map` импортируется Caddyfile; без файла Caddy не поднимется на свежей ВМ.
  # Старый файл с тремя колонками после добавления `hosting_slash` не подходит к новому
  # Caddyfile. Заменяем его безопасным default; API перезапишет актуальные маршруты.
  if [ ! -f "$modes" ] || ! grep -q 'hosting_slash' "$modes" 2>/dev/null; then
    if ! printf 'map {http.request.host} {hosting_mode} {hosting_canonical} {hosting_slash} {\n\tdefault "spa" "" "ignore"\n}\n' > "$modes" 2>/dev/null; then
      if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
        printf 'map {http.request.host} {hosting_mode} {hosting_canonical} {hosting_slash} {\n\tdefault "spa" "" "ignore"\n}\n' | sudo -n tee "$modes" >/dev/null
      else
        log "не удалось создать $modes"
        return 1
      fi
    fi
  fi
  # Caddyfile импортирует файл и внутри wildcard-блока. Пустой файл — нормальное состояние
  # до первой публикации с _redirects.
  if [ ! -f "$redirects" ]; then
    if ! printf '# Сгенерировано API; пользовательских редиректов пока нет.\n' > "$redirects" 2>/dev/null; then
      if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
        printf '# Сгенерировано API; пользовательских редиректов пока нет.\n' | sudo -n tee "$redirects" >/dev/null
      else
        log "не удалось создать $redirects"
        return 1
      fi
    fi
  fi
  # Маршрут API панели: Caddyfile импортирует map внутри site-блока панели. default "" —
  # выбор в админке ещё не сохранён, работает прежняя PANEL_API_VIA_NODE1; API перезапишет файл,
  # когда администратор выберет ноду. Без файла caddy validate отвергнет конфиг.
  if [ ! -f "$panelmap" ]; then
    local panelmap_content='# Маршрут API панели: выбор в админке ещё не сохранён — решает PANEL_API_VIA_NODE1 в Caddyfile.
# Таймер webnestdev-caddy-reload замечает изменение *.map и перечитывает Caddy (до ~30 с).
map {env.WEBNESTDEV_NODE_ID} {panel_api_upstream} {
\tdefault ""
}'
    if ! printf '%s\n' "$panelmap_content" > "$panelmap" 2>/dev/null; then
      if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
        printf '%s\n' "$panelmap_content" | sudo -n tee "$panelmap" >/dev/null
      else
        log "не удалось создать $panelmap"
        return 1
      fi
    fi
  fi
  # API работает от uid 1000: ему нужна запись в каталог для атомарного rename. Caddy читает
  # файл как root, поэтому группе достаточно чтения. Не понижаем права молча, если команда
  # не разрешена — выкатка продолжается, но первый проход API сообщит об ошибке в журнале.
  chmod 775 "$dir" 2>/dev/null || true
  chmod 664 "$file" "$modes" "$redirects" "$panelmap" 2>/dev/null || true
  # API пишет от uid 1000. Если каталог уже создан root'ом другим установщиком, вернуть
  # владельца; без этого ошибка записи выглядела бы как «Caddy не перечитывает домены».
  chown "${WEBNESTDEV_UID:-1000}:${WEBNESTDEV_GID:-1000}" "$dir" 2>/dev/null || \
    (command -v sudo >/dev/null 2>&1 && sudo -n chown "${WEBNESTDEV_UID:-1000}:${WEBNESTDEV_GID:-1000}" "$dir" 2>/dev/null) || true
  chmod 775 "$dir" 2>/dev/null || true
}

# Старый local-volume с сертификатами переносится в общий Gluster-каталог один раз. Без этого
# после перехода на bind-mount Caddy начал бы с пустого хранилища и заново запрашивал сертификаты
# на каждый preview/custom domain.
ensure_caddy_data_dir(){
  local dir="$CADDY_DATA_HOST_DIR"
  if ! mkdir -p "$dir" 2>/dev/null; then
    if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      sudo -n mkdir -p "$dir"
    else
      log "не удалось создать $dir — Caddy не сможет писать сертификаты"; return 1
    fi
  fi
  chmod 775 "$dir" 2>/dev/null || true
  if find "$dir" -mindepth 1 -maxdepth 1 ! -name lost+found -print -quit 2>/dev/null | grep -q .; then
    return 0
  fi
  if ! docker volume inspect "$CADDY_DATA_VOLUME" >/dev/null 2>&1; then
    log "старый том $CADDY_DATA_VOLUME не найден — Caddy начнёт с пустого хранилища"
    return 0
  fi
  log "переношу сертификаты из $CADDY_DATA_VOLUME в $dir (один раз)"
  # Копировать том под работающим Caddy нельзя: он может писать сертификат в это время.
  # После копирования Caddy поднимется ниже общей командой up; короткий перерыв — часть
  # однократной миграции.
  if [ "$DRY_RUN" != "1" ]; then
    docker compose "${COMPOSE_FILES[@]}" stop "$CADDY_SERVICE" >/dev/null 2>&1 || true
  fi
  local rc=0
  if ! docker run --rm --entrypoint sh \
      -v "$CADDY_DATA_VOLUME:/from:ro" -v "$dir:/to" "$CADDY_IMAGE" \
      -c 'cp -a /from/. /to/' </dev/null; then
    log "перенос сертификатов не удался — Caddy выпустит их заново; проверьте $dir"
    rc=1
  fi
  # Вернуть старый контейнер сразу, не дожидаясь общего up: если следующий шаг выкатки
  # упадёт, HTTPS не должен остаться выключенным из-за однократной миграции.
  if [ "$DRY_RUN" != "1" ]; then
    docker compose "${COMPOSE_FILES[@]}" start "$CADDY_SERVICE" >/dev/null 2>&1 || true
  fi
  return "$rc"
}

#
# Конфигурация фронта с сертификатами. Правится она вместе с остальными файлами развёртывания, но
# в отличие от compose ошибка здесь видна не сразу: Caddy просто не поднимется (или будет отдавать
# без TLS), а сервис за ним останется живым. Поэтому файл сначала проверяется (`caddy validate`),
# и только прошедший проверку подменяет тот, что лежит на ВМ; не прошедший остаётся без изменений
# и громко называет себя в логе.
#
install_caddyfile(){
  if [ "$SYNC_COMPOSE" != "1" ]; then
    log "Caddyfile не синхронизирую (SYNC_COMPOSE=0)"
    return 0
  fi
  local staged="$APP_DIR/.$CADDY_FILE.synced"
  if [ -n "$CADDY_B64" ]; then
    if ! printf '%s' "$CADDY_B64" | base64 -d > "$staged" 2>/dev/null; then
      log "присланный Caddyfile не распаковался — оставляю файл на ВМ"
      rm -f "$staged"
      return 1
    fi
  elif [ -n "$CADDY_SRC" ] && [ -f "$CADDY_SRC" ]; then
    cp "$CADDY_SRC" "$staged"
  else
    log "Caddyfile не передан — оставляю файл на ВМ"
    return 0
  fi
  if ! validate_caddyfile "$staged"; then
    log "ПРИСЛАННЫЙ CADDYFILE НЕ ПРИНЯТ: он не проходит проверку (выше её вывод) — на ВМ остаётся прежний $CADDY_FILE, HTTPS работает на нём"
    rm -f "$staged"
    return 1
  fi
  if cmp -s "$staged" "$APP_DIR/$CADDY_FILE"; then
    log "$CADDY_FILE уже совпадает с репозиторием"
    rm -f "$staged"
    return 0
  fi
  log "обновляю $CADDY_FILE из репозитория (прежний — $CADDY_FILE.bak)"
  cp "$APP_DIR/$CADDY_FILE" "$APP_DIR/$CADDY_FILE.bak" 2>/dev/null || true
  # Запись поверх файла, а не `mv`: Caddyfile смонтирован в контейнер отдельным файлом, и rename
  # создаёт новый inode — контейнер продолжил бы читать прежний файл и не увидел новых правил
  # (см. reload_caddy). Запись поверх сохраняет inode, поэтому смонтированный файл обновляется.
  if ! cat "$staged" > "$APP_DIR/$CADDY_FILE"; then
    log "не удалось записать $CADDY_FILE — на ВМ остаётся прежний файл"
    rm -f "$staged"
    return 1
  fi
  rm -f "$staged"
}

# Образ песочницы теперь полный (в slim нет git, а он нужен инструментам агента) и весит около
# гигабайта. Скачиваем его на выкатке, а не в первой команде агента: там образ тянется внутри
# `docker run` под таймаутом инструмента, и медленная загрузка выглядела бы как зависшая команда.
# Отказ не валит выкатку: следующая команда скачает образ сама, проверка просто скажет «image».
ensure_sandbox_image(){
  local image="${SANDBOX_IMAGE:-node:26-bookworm}"
  if [ "$DRY_RUN" = "1" ]; then log "dry-run: docker pull $image"; return 0; fi
  if docker image inspect "$image" >/dev/null 2>&1; then return 0; fi
  log "скачиваю образ песочницы $image (git и компилятор для npm install) — разовая загрузка, около гигабайта"
  # Тот же предел времени, что и у образа выкатки, и по той же причине: этот образ тоже весит
  # около гигабайта, и зависшее соединение без предела тянуло бы джобу до её таймаута — без
  # причины в логе. Отказ по-прежнему не валит выкатку (см. выше), но теперь у него есть причина.
  if ! timeout "${IMAGE_PULL_TIMEOUT:-1200}" docker pull "$image" </dev/null 2>&1; then
    log "образ $image не скачался — его скачает первая команда агента, либо проверьте доступ к реестру"
  fi
}

#
# SANDBOX_RUNTIME=runsc — это не только флаг сервера: Docker на ВМ должен знать runtime.
# Установка больше не требует терминала на ВМ. Если runtime отсутствует, deploy присылает
# install-runsc.sh в base64 и запускает его через `sudo -n`; при удачном reload Docker
# перезапуск не нужен, иначе скрипт перезапускает Docker и ждёт его (контейнеры с
# restart: unless-stopped поднимаются сами, затем compose поднимает новую версию).
#
# Ошибка установки останавливает выкатку до подмены версии: иначе сервер с SANDBOX_RUNTIME=runsc
# стартовал бы, а первая же команда падала с `unknown runtime`.
#
sandbox_runtime_value(){
  local value="${SANDBOX_RUNTIME:-}"
  if [ -z "$value" ] && [ -f "$ENV_FILE" ]; then
    value=$(grep -m1 '^SANDBOX_RUNTIME=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
  fi
  printf '%s' "${value:-runsc}" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]'
}

docker_has_runsc(){
  command -v docker >/dev/null 2>&1 || return 1
  docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q '"runsc"'
}

ensure_runsc(){
  local runtime script script_owned=0 rc=0
  if [ "$MODE" != "image" ]; then
    log "установка runsc пропущена: режим $MODE не меняет системный Docker"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: при SANDBOX_RUNTIME=runsc установил бы runtime в Docker"
    return 0
  fi
  runtime=$(sandbox_runtime_value)
  if [ "$runtime" != "runsc" ]; then
    log "SANDBOX_RUNTIME=$runtime запрещён в production: нужен runsc (gVisor)"
    return 1
  fi
  if docker_has_runsc; then
    log "SANDBOX_RUNTIME=runsc: Docker уже знает runtime runsc"
    return 0
  fi
  case "$(printf '%s' "$RUNSC_INSTALL" | tr '[:upper:]' '[:lower:]')" in
    auto|1) ;;
    0) log "SANDBOX_RUNTIME=runsc, но Docker не знает runsc, а RUNSC_INSTALL=0. Установка запрещена — выкатка остановлена до подмены версии"; return 1 ;;
    *) log "неизвестное RUNSC_INSTALL=$RUNSC_INSTALL (ожидается auto, 1 или 0)"; return 1 ;;
  esac
  if [ "$(id -u)" != "0" ]; then
    if ! command -v sudo >/dev/null 2>&1; then
      log "для установки runsc нужен root, но sudo не найден. Хост должен быть подготовлен администратором"; return 1
    fi
    if ! sudo -n true 2>/dev/null; then
      log "для автоматической установки runsc нужен sudo без пароля у пользователя выкатки ($(id -un)). Иначе подготовьте runsc на хосте и повторите с RUNSC_INSTALL=0"; return 1
    fi
  fi
  if [ -n "$RUNSC_SCRIPT_B64" ]; then
    if ! script=$(mktemp "${TMPDIR:-/tmp}/webnestdev-runsc.XXXXXX"); then
      log "не удалось создать временный файл для install-runsc.sh"; return 1
    fi
    if ! printf '%s' "$RUNSC_SCRIPT_B64" | base64 -d > "$script" 2>/dev/null; then
      log "install-runsc.sh не распаковался из base64"; rm -f "$script"; return 1
    fi
    chmod 700 "$script"
    script_owned=1
  elif [ -f "$APP_DIR/deploy/scripts/install-runsc.sh" ]; then
    script="$APP_DIR/deploy/scripts/install-runsc.sh"
  else
    log "install-runsc.sh не передан и не найден в $APP_DIR/deploy/scripts — установить runsc нечем"; return 1
  fi
  log "SANDBOX_RUNTIME=runsc: устанавливаю runsc (Docker перезапустится только если reload не хватит; контейнеры кратко остановятся)"
  if [ "$(id -u)" = "0" ]; then
    if [ -n "$RUNSC_VERSION" ] || [ -n "$RUNSC_SUMS_SHA256" ]; then
      RUNSC_VERSION="$RUNSC_VERSION" RUNSC_SUMS_SHA256="$RUNSC_SUMS_SHA256" RUNSC_RESTART_DOCKER=1 /bin/sh "$script" || rc=$?
    else
      RUNSC_RESTART_DOCKER=1 /bin/sh "$script" || rc=$?
    fi
  else
    if [ -n "$RUNSC_VERSION" ] || [ -n "$RUNSC_SUMS_SHA256" ]; then
      sudo -n env RUNSC_VERSION="$RUNSC_VERSION" RUNSC_SUMS_SHA256="$RUNSC_SUMS_SHA256" RUNSC_RESTART_DOCKER=1 /bin/sh "$script" || rc=$?
    else
      sudo -n env RUNSC_RESTART_DOCKER=1 /bin/sh "$script" || rc=$?
    fi
  fi
  if [ "$script_owned" = "1" ]; then
    rm -f "$script"
  fi
  if [ "$rc" -ne 0 ]; then
    log "установка runsc завершилась ошибкой (код $rc) — выкатка остановлена до подмены версии"; return 1
  fi
  if ! docker_has_runsc; then
    log "install-runsc.sh завершился, но Docker всё ещё не показывает runtime runsc"; return 1
  fi
  log "SANDBOX_RUNTIME=runsc: Docker знает gVisor"
  return 0
}

#
# Swap на первой ВМ.
#
# Пункт 2 чек-листа запуска («4 ГБ swap-файл, vm.swappiness=10») раньше делался только руками:
# cloud-образ swap не создаёт, а выкатка его не ставила, поэтому файл и sysctl жили на той ВМ,
# где их когда-то завёл оператор (здесь — 17.10.2026). Пересозданная ВМ осталась бы без страховки,
# и молча: проверка swap в `health/thresholds.ts` при отсутствии swap отвечает `ok: true`.
# У node-2 тот же шаг живёт в `node2-sync.sh` (`install_swap_node2`), потому что та машина через
# vm-deploy не проходит; здесь — для первой ноды.
#
# Swap — страховка, а не память: под давлением ядро вытесняет холодные страницы вместо OOM-killer'а,
# который на 3,8 ГБ выбрал бы жертву по всей машине, а не контейнер. Песочницы swap не получают:
# у `webnestdev-sandbox.slice` `MemorySwapMax=0`, и этот шаг его не меняет.
install_swap(){
  local mb="${SWAP_MB:-4096}"
  local file=/swapfile
  local sysctl_file=/etc/sysctl.d/99-webnestdev.conf
  local expected='vm.swappiness=10
vm.vfs_cache_pressure=50'
  local size_bytes free_mb total_kb swappiness

  case "$mb" in
    ""|*[!0-9]*) log "swap: неверный SWAP_MB=$mb"; return 1 ;;
  esac
  if [ "$mb" -lt 1024 ] || [ "$mb" -gt 16384 ]; then
    log "swap: SWAP_MB=$mb вне разумных пределов (1024..16384)"; return 1
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: swap на первой ВМ не настраиваю"
    return 0
  fi
  # Выкатка идёт от пользователя с `sudo -n`, но на ВМ без него и при запуске от root шаг
  # должен работать так же.
  as_root(){ if [ "$(id -u)" = "0" ]; then "$@"; else sudo -n "$@"; fi; }

  total_kb=$(awk '/^SwapTotal:/{print $2}' /proc/meminfo)
  case "${total_kb:-}" in ''|*[!0-9]*) total_kb=0 ;; esac

  # Файл другого размера не пересоздаю: это решение хоста, а не выкатки.
  if [ "$total_kb" -eq 0 ] && [ -f "$file" ]; then
    size_bytes=$(stat -c %s "$file")
    case "${size_bytes:-}" in
      ""|*[!0-9]*) log "swap: не удалось прочитать размер $file"; return 1 ;;
    esac
    if [ "$size_bytes" != "$((mb * 1024 * 1024))" ]; then
      log "swap: $file уже есть, но размер $((size_bytes / 1024 / 1024)) МБ вместо ${mb} МБ — не трогаю"
      return 1
    fi
  elif [ "$total_kb" -eq 0 ]; then
    free_mb=$(df -Pm / | awk 'NR==2{print $4}')
    case "${free_mb:-}" in
      ""|*[!0-9]*) log "swap: не удалось прочитать свободное место на /"; return 1 ;;
    esac
    if [ "$free_mb" -lt "$((mb + 2048))" ]; then
      log "swap: свободно ${free_mb} МБ — для ${mb} МБ swap нужен ещё запас 2 ГБ"; return 1
    fi
    log "создаю $file на ${mb} МБ"
    # fallocate на ext4 мгновенный; dd — запасной путь для ФС без его поддержки (4 ГБ через dd на
    # NBS шли 2 м 17 с и растянули бы каждую выкатку на свежей ВМ).
    as_root fallocate -l "${mb}M" "$file" ||
      as_root dd if=/dev/zero of="$file" bs=1M count="$mb" status=none || return 1
    as_root chmod 600 "$file" && as_root mkswap "$file" >/dev/null || return 1
  fi

  if [ "$total_kb" -gt 0 ] && ! grep -q "^$file" /proc/swaps; then
    log "swap уже есть ($((total_kb / 1024)) МБ), но не $file — не трогаю"
  elif [ "$total_kb" -gt 0 ]; then
    log "swap уже включён: $((total_kb / 1024)) МБ"
  else
    # Подпись могла остаться от прошлой попытки: сначала пробуем включить как есть.
    as_root chmod 600 "$file" &&
      { as_root swapon "$file" >/dev/null 2>&1 ||
        { as_root mkswap "$file" >/dev/null && as_root swapon "$file"; }; } || return 1
    log "swap включён: ${mb} МБ"
  fi

  # Запись в fstab — часть настройки: без неё swap живёт до перезагрузки, и пропуск вернётся.
  if ! grep -qE "^[[:space:]]*$file[[:space:]]" /etc/fstab; then
    log "добавляю $file в fstab"
    as_root cp /etc/fstab /etc/fstab.bak-webnestdev || return 1
    printf '%s none swap sw 0 0\n' "$file" | as_root tee -a /etc/fstab >/dev/null || return 1
  fi

  if [ "$(cat "$sysctl_file" 2>/dev/null || true)" != "$expected" ]; then
    log "ставлю $sysctl_file (vm.swappiness=10)"
    printf '%s\n' "$expected" | as_root tee "$sysctl_file" >/dev/null || return 1
    as_root sysctl -q vm.swappiness=10 vm.vfs_cache_pressure=50 || return 1
  fi

  swappiness=$(cat /proc/sys/vm/swappiness)
  [ "$swappiness" = "10" ] || { log "swap: vm.swappiness=$swappiness, ожидалось 10"; return 1; }
  grep -q "^$file" /proc/swaps || { log "swap: $file не активен после настройки"; return 1; }
  return 0
}

# Потолок памяти контейнеров песочницы на уровне ядра.
#
# Бюджет памяти (`SANDBOX_MEMORY_BUDGET_MB`) решает, сколько контейнеров запускать, но не мешает
# уже запущенному вырасти: замер идёт раз в пять секунд, и между замерами сборка занимает свой
# гигабайт. Если сумма потолков больше памяти хоста, OOM killer ядра выбирает жертву по всей
# машине — и ею может стать PostgreSQL. Slice ограничивает все контейнеры команд и заданий
# вместе: при упоре в MemoryMax ядро убивает процесс внутри slice, то есть контейнер.
#
# Юнит описывает slice, но не запускает его: cgroup создаёт Docker, когда в него попадает первый
# контейнер (сервер передаёт `--cgroup-parent` из SANDBOX_CGROUP_PARENT). Поэтому проверяется не
# `is-active`, а применённый потолок: после `daemon-reload` systemd знает значение из файла.
install_sandbox_slice(){
  local slice="webnestdev-sandbox.slice"
  local limit_mb="${SANDBOX_SLICE_MEMORY_MB:-2048}"
  case "$limit_mb" in
    ""|*[!0-9]*|0) log "slice: неверный SANDBOX_SLICE_MEMORY_MB=$limit_mb"; return 1 ;;
  esac
  if [ "$limit_mb" -lt 256 ] || [ "$limit_mb" -gt 16384 ]; then
    log "slice: SANDBOX_SLICE_MEMORY_MB=$limit_mb вне разумных пределов (256..16384)"; return 1
  fi
  local unit="[Unit]
Description=Memory ceiling for WebNestDev sandbox containers
Before=slices.target

[Slice]
MemoryAccounting=yes
MemoryMax=${limit_mb}M
MemorySwapMax=0
"
  if [ "$(id -u)" = "0" ]; then
    printf '%s' "$unit" > "/etc/systemd/system/$slice" || return 1
    systemctl daemon-reload || return 1
  else
    printf '%s' "$unit" | sudo -n tee "/etc/systemd/system/$slice" >/dev/null || return 1
    sudo -n systemctl daemon-reload || return 1
  fi
  local applied
  if [ "$(id -u)" = "0" ]; then
    applied=$(systemctl show -p MemoryMax --value "$slice" 2>/dev/null || true)
  else
    applied=$(sudo -n systemctl show -p MemoryMax --value "$slice" 2>/dev/null || true)
  fi
  if [ "$applied" != "$((limit_mb * 1024 * 1024))" ]; then
    log "slice: $slice не применил MemoryMax=${limit_mb}M (получено: ${applied:-пусто})"
    return 1
  fi
  return 0
}

#
# Предел размера логов Docker на хосте.
#
# Compose ограничивает только свои четыре сервиса (`x-logging` в docker-compose.yml), а песочницы
# и предпросмотры создаются через `docker run` и наследуют только дефолт демона. Без него json-file
# растёт до заполнения диска; `mode=cleanup` обнуляет уже написанное, но не останавливает рост.
#
# Файл дополняется, а не перезаписывается: там уже лежит `runtimes` от install-runsc.sh. При
# реальном изменении Docker перезапускается — SIGHUP эти опции не перечитывает (docs.docker.com,
# «Configuration reload behavior»), — и только тогда: повторная выкатка ничего не трогает.
# Драйвер остаётся json-file: `docker logs` и обнуление через .LogPath должны работать по-прежнему.
#
# Значения — заведомо меньше, чем у сервисов: песочниц десятки, а живут они минуты.
DOCKER_LOG_MAX_SIZE="${DOCKER_LOG_MAX_SIZE:-10m}"
DOCKER_LOG_MAX_FILES="${DOCKER_LOG_MAX_FILES:-2}"
DOCKER_DAEMON_CONFIG="${DOCKER_DAEMON_CONFIG:-/etc/docker/daemon.json}"
ensure_docker_log_limits(){
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: проверил бы $DOCKER_DAEMON_CONFIG (log-driver=json-file, max-size=$DOCKER_LOG_MAX_SIZE, max-file=$DOCKER_LOG_MAX_FILES)"
    return 0
  fi
  if ! command -v docker >/dev/null 2>&1; then
    log "логи Docker: docker не установлен — пропускаю"
    return 0
  fi
  local sudo_cmd=""
  if [ "$(id -u)" != "0" ]; then
    # Без sudo конфиг демона не записать; это не повод валить выкатку.
    if ! sudo -n true 2>/dev/null; then
      log "логи Docker: нет sudo — предел не ставлю"
      return 0
    fi
    sudo_cmd="sudo -n"
  fi
  local json status errfile
  errfile=$(mktemp)
  # Через sudo: daemon.json бывает 0600. JSON идёт в stdout, решение — в stderr. Временный
  # файл для проверки создаёт уже root: fs.protected_regular не даёт root открыть на запись
  # чужой файл в /tmp.
  json=$($sudo_cmd python3 - "$DOCKER_DAEMON_CONFIG" "$DOCKER_LOG_MAX_SIZE" "$DOCKER_LOG_MAX_FILES" 2>"$errfile" <<'PY'
import json, os, sys
path, size, files = sys.argv[1], sys.argv[2], sys.argv[3]
data = {}
if os.path.exists(path) and os.path.getsize(path) > 0:
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        print("invalid", file=sys.stderr)
        raise SystemExit(0)
if not isinstance(data, dict):
    print("invalid", file=sys.stderr)
    raise SystemExit(0)
opts = data.get("log-opts")
if not isinstance(opts, dict):
    opts = {}
if (data.get("log-driver") == "json-file"
        and str(opts.get("max-size")) == size
        and str(opts.get("max-file")) == str(files)):
    print("same", file=sys.stderr)
    raise SystemExit(0)
opts["max-size"] = size
opts["max-file"] = str(files)
data["log-driver"] = "json-file"
data["log-opts"] = opts
print("changed", file=sys.stderr)
print(json.dumps(data, indent=2, sort_keys=True))
PY
  )
  status=$(cat "$errfile" 2>/dev/null | tr -d '\r\n')
  rm -f "$errfile"
  case "$status" in
    same)
      log "логи Docker: предел уже стоит (max-size=$DOCKER_LOG_MAX_SIZE, max-file=$DOCKER_LOG_MAX_FILES)"
      return 0
      ;;
    changed) ;;
    *)
      # Битый или нечитаемый JSON не правим: иначе Docker не поднимется после перезапуска.
      log "логи Docker: $DOCKER_DAEMON_CONFIG не разобран как объект JSON — файл не трогаю"
      return 0
      ;;
  esac
  local tmp
  tmp=$($sudo_cmd mktemp) || { log "логи Docker: не смог создать временный файл"; return 0; }
  if ! printf '%s\n' "$json" | $sudo_cmd tee "$tmp" >/dev/null; then
    log "логи Docker: не смог записать временный файл"
    $sudo_cmd rm -f "$tmp"
    return 0
  fi
  # Новый файл проверяется до установки: dockerd --validate есть не во всех версиях, но если
  # флаг распознан и конфигурация отвергнута — не ставим её вовсе.
  if ! $sudo_cmd dockerd --validate --config-file "$tmp" >/dev/null 2>&1; then
    if $sudo_cmd dockerd --help 2>&1 | grep -q -- '--validate'; then
      log "логи Docker: dockerd отверг новую конфигурацию — файл не меняю"
      $sudo_cmd rm -f "$tmp"
      return 0
    fi
  fi
  if [ -f "$DOCKER_DAEMON_CONFIG" ]; then
    if ! $sudo_cmd cp -a "$DOCKER_DAEMON_CONFIG" "$DOCKER_DAEMON_CONFIG.bak.logs.$(date -u +%Y%m%dT%H%M%SZ)"; then
      log "логи Docker: не смог сделать копию $DOCKER_DAEMON_CONFIG — файл не меняю"
      $sudo_cmd rm -f "$tmp"
      return 0
    fi
  fi
  $sudo_cmd install -d -m 0755 "$(dirname "$DOCKER_DAEMON_CONFIG")" || { $sudo_cmd rm -f "$tmp"; return 0; }
  if ! $sudo_cmd install -m 0644 "$tmp" "$DOCKER_DAEMON_CONFIG"; then
    log "логи Docker: не смог записать $DOCKER_DAEMON_CONFIG"
    $sudo_cmd rm -f "$tmp"
    return 0
  fi
  $sudo_cmd rm -f "$tmp"
  log "логи Docker: предел записан (max-size=$DOCKER_LOG_MAX_SIZE, max-file=$DOCKER_LOG_MAX_FILES); перезапускаю Docker"
  # Новые значения действуют только для контейнеров, созданных после перезапуска: старые
  # продолжают писать в свои файлы, пока их не пересоздать (compose делает это при up).
  if [ "$(id -u)" = "0" ]; then
    systemctl restart docker || return 1
  else
    sudo -n systemctl restart docker || return 1
  fi
  local i
  for i in $(seq 1 30); do
    if docker info >/dev/null 2>&1; then
      log "логи Docker: демон поднялся, предел действует для новых контейнеров"
      return 0
    fi
    sleep 1
  done
  log "логи Docker: демон не поднялся за 30 с после перезапуска"
  return 1
}

validate_caddyfile(){
  local file="$1"
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: проверка Caddyfile пропущена"
    return 0
  fi
  if ! docker image inspect "$CADDY_IMAGE" >/dev/null 2>&1; then
    log "образ $CADDY_IMAGE ещё не скачан — скачиваю его только для проверки конфигурации"
    if ! docker pull "$CADDY_IMAGE" >/dev/null 2>&1 </dev/null; then
      log "образ $CADDY_IMAGE не скачался — проверку Caddyfile пропускаю"
      return 0
    fi
  fi
  # stdin из /dev/null: скрипт приходит по ssh на stdin, и команда, которая его читает, съедает
  # остаток файла (см. комментарий у verify_sandbox).
  # Caddyfile подключает сниппет TLS строкой `import`, поэтому проверка без него не проходит.
  # Если сниппета ещё нет (свежая ВМ), подкладываем временный on_demand: именно это состояние
  # и будет записано первым.
  local extra=() tmp="" host_tmp=""
  # Caddyfile импортирует custom domains из каталога; без mount проверка не увидит site-блоки.
  local custom_tmp=""
  if [ -d "$CUSTOM_DOMAINS_CADDY_DIR" ]; then
    extra+=(-v "$CUSTOM_DOMAINS_CADDY_DIR:/etc/caddy/custom:ro")
  else
    custom_tmp=$(mktemp -d)
    printf '# empty\n' > "$custom_tmp/custom-domains.caddy"
    printf 'map {http.request.host} {hosting_mode} {hosting_canonical} {hosting_slash} {\n\tdefault "spa" "" "ignore"\n}\n' > "$custom_tmp/hosting-modes.map"
    printf '# empty\n' > "$custom_tmp/hosting-redirects.map"
    printf 'map {env.WEBNESTDEV_NODE_ID} {panel_api_upstream} {\n\tdefault ""\n}\n' > "$custom_tmp/panel-api.map"
    extra+=(-v "$custom_tmp:/etc/caddy/custom:ro")
  fi
  if [ -f "$APP_DIR/$PREVIEW_TLS_FILE" ]; then
    extra+=(-v "$APP_DIR/$PREVIEW_TLS_FILE:/etc/caddy/preview-tls.caddy:ro")
  else
    tmp=$(mktemp)
    printf 'tls {\n\ton_demand\n}\n' > "$tmp"
    extra+=(-v "$tmp:/etc/caddy/preview-tls.caddy:ro")
  fi
  # Host-блок Caddyfile тоже подключает сниппет через `import`: без монтирования проверка
  # отвергает правильный конфиг. На свежей ВМ подкладываем on_demand, как и для preview.
  if [ -f "$APP_DIR/$HOST_TLS_FILE" ]; then
    extra+=(-v "$APP_DIR/$HOST_TLS_FILE:/etc/caddy/host-tls.caddy:ro")
  else
    host_tmp=$(mktemp)
    printf 'tls {\n\ton_demand\n}\n' > "$host_tmp"
    extra+=(-v "$host_tmp:/etc/caddy/host-tls.caddy:ro")
  fi
  # Сниппеты с wildcard ссылаются на файлы сертификата: без этого монтирования `caddy validate`
  # не смог бы их прочитать и отверг бы правильный конфиг.
  [ -d "$CERTS_HOST_DIR" ] && extra+=(-v "$CERTS_HOST_DIR:/certs:ro")
  local rc=0
  docker run --rm -v "$file:/etc/caddy/Caddyfile:ro" ${extra[@]+"${extra[@]}"} "$CADDY_IMAGE" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null 2>&1 | sed 's/^/[deploy]   /' || rc=$?
  rm -f "$tmp" "$host_tmp"
  rm -rf "$custom_tmp"
  return "$rc"
}

#
# Кого поднимать: сервер и, если файл сервисов его описывает, фронт с сертификатами. Список берётся
# из самого compose, поэтому на ВМ со старым файлом (без caddy) выкатка ведёт себя как раньше.
#
services_to_start(){
  # Брокер идёт до сервера: сервер проверяет его сокет на старте. Compose эту зависимость тоже
  # знает (depends_on), но перечисление явное — `up -d` с именами сервисов не поднимает остальных.
  local services=""
  if docker compose "${COMPOSE_FILES[@]}" config --services 2>/dev/null | grep -qx "$BROKER_SERVICE"; then
    services="$BROKER_SERVICE"
  fi
  services="${services:+$services }$SERVICE"
  if docker compose "${COMPOSE_FILES[@]}" config --services 2>/dev/null | grep -qx "$CADDY_SERVICE"; then
    services="$services $CADDY_SERVICE"
  fi
  printf '%s' "$services"
}

#
# Ротация логов хоста.
#
# Логи — единственное, что можно удалять по возрасту без риска для данных: это не проекты.
# journald без настроек занимает до 10% диска (на 19 ГБ node-2 — почти 2 ГБ). На 10.11.2026:
# /var/log/journal — 313 МБ. Сначала предел в конфиге (иначе журнал отрастёт снова), потом
# разовая уборка: после первого запуска новые записи уже не выходят за предел.
#
# Ошибка ротации не отменяет выкатку: место на диске — состояние хоста, а не собранной версии.
JOURNAL_MAX_MB="${JOURNAL_MAX_MB:-200}"
housekeeping(){
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: journald до ${JOURNAL_MAX_MB} МБ; ничего не меняю"
    return 0
  fi
  if ! sudo -n true 2>/dev/null; then
    log "ротация логов: нет sudo — пропускаю"
    return 0
  fi
  local conf=/etc/systemd/journald.conf
  local before
  before=$(sudo -n du -shx /var/log 2>/dev/null | cut -f1 || true)
  log "ротация логов: /var/log занимает ${before:-неизвестно}"
  # Предел ставится один раз; повторная выкатка видит активную строку и конфиг не трогает.
  if ! sudo -n grep -qE '^SystemMaxUse=' "$conf" 2>/dev/null; then
    if ! sudo -n sed -i "s/^#SystemMaxUse=.*/SystemMaxUse=${JOURNAL_MAX_MB}M/" "$conf" 2>/dev/null \
      || ! sudo -n grep -qE '^SystemMaxUse=' "$conf" 2>/dev/null; then
      printf '\n[Journal]\nSystemMaxUse=%sM\n' "$JOURNAL_MAX_MB" | sudo -n tee -a "$conf" >/dev/null 2>&1 || true
    fi
    sudo -n systemctl restart systemd-journald >/dev/null 2>&1 || \
      log "journald не перезапустился — новый предел применится при следующем старте"
  fi
  sudo -n journalctl --vacuum-size="${JOURNAL_MAX_MB}M" >/dev/null 2>&1 || true
  # Логи glusterd ротирует пакетный /etc/logrotate.d/glusterfs-common (daily, rotate 7,
  # copytruncate + HUP). Свой файл на тот же glob /var/log/glusterfs/*.log ломал logrotate
  # целиком: «duplicate log entry for /var/log/glusterfs/cli.log», и служба уходила в FAILURE
  # (02.12.2026). Он был не нужен: логи gluster на обеих нодах — единицы мегабайт.
  if [ -f /etc/logrotate.d/glusterfs ]; then
    sudo -n rm -f /etc/logrotate.d/glusterfs 2>/dev/null && \
      log "убрал дубликат /etc/logrotate.d/glusterfs (пакетный glusterfs-common ротирует те же логи)"
  fi
  local after
  after=$(sudo -n du -shx /var/log 2>/dev/null | cut -f1 || true)
  log "ротация логов завершена: /var/log было ${before:-?}, стало ${after:-?}; свободно на диске $(df -h / | awk 'NR==2{print $4}')"
}

#
# Legacy PostgreSQL из compose не должен работать рядом с системной базой.
#
# С override серверу база нужна не из контейнера, а с хоста (system PostgreSQL + HAProxy), но
# `depends_on` в базовом файле остаётся, и `docker compose up` тянул `postgres` за сервером при
# каждой выкатке. Контейнер с `restart: unless-stopped` поднимался снова и жил до ручной
# остановки, занимая том, память и порт. С `--no-deps` compose его больше не поднимает, а эта
# проверка гасит тот, что успел запуститься раньше (или был запущен руками).
stop_legacy_postgres(){
  if [ "${#COMPOSE_NO_DEPS[@]}" = "0" ]; then
    return 0
  fi
  if ! docker compose "${COMPOSE_FILES[@]}" config --services 2>/dev/null | grep -qx postgres; then
    return 0
  fi
  local cid running
  cid=$(docker compose "${COMPOSE_FILES[@]}" ps -q postgres 2>/dev/null | head -1 || true)
  [ -n "$cid" ] || return 0
  running=$(docker inspect --format '{{.State.Running}}' "$cid" 2>/dev/null || true)
  [ "$running" = "true" ] || return 0
  log "legacy postgres (${cid:0:12}) запущен, хотя с override сервер работает на системной базе — останавливаю"
  run docker compose "${COMPOSE_FILES[@]}" stop postgres >/dev/null || \
    log "legacy postgres не остановился — остановите вручную: docker compose stop postgres"
}

#
# Runner — отдельный контейнер вне compose, поэтому выкатка основного сервиса его не касалась:
# сервис работал на новой сборке, а задачи в песочницах исполнял прежний код. Пересоздание живёт
# в deploy/scripts/update-runner.sh (его же использует синхронизация node-2), а сюда скрипт
# приходит так же, как установщик runsc: содержимым в base64 или файлом на self-hosted runner.
#
# Ошибка обновления runner'а не откатывает уже поднятый сервис: API рабочий, а runner —
# отдельный процесс, и его состояние видно в логе выкатки.
# Все сервисы платформы должны работать на выкаченном образе.
#
# `up -d` пересоздаёт только те сервисы, чьё описание изменилось. На живом узле 01.12.2026 это
# оставило брокер на прежнем образе, когда сервер уже был новым: сервер начал передавать флаг,
# которого старый брокер не знает, и ни одна команда песочницы не запустилась при зелёной
# выкатке. Проверка ловит такую рассинхронизацию и лечит её пересозданием нужного сервиса.
ensure_services_on_image(){
  local expected="$1" repo name image skew=""
  [ -n "$expected" ] || return 0
  repo="${expected%%:*}"
  while read -r name image; do
    [ -n "$name" ] || continue
    # Сервисы на своих образах (Caddy) не наши: сверяется только образ платформы.
    case "$image" in
      "$repo"|"$repo":*|"$repo"@*) ;;
      *) continue ;;
    esac
    [ "$image" = "$expected" ] || skew="$skew $name"
  done < <(docker compose "${COMPOSE_FILES[@]}" ps --format '{{.Service}} {{.Image}}' 2>/dev/null || true)
  [ -n "$skew" ] || return 0
  log "сервисы не на выкаченном образе:$skew — пересоздаю"
  run docker compose "${COMPOSE_FILES[@]}" up -d --no-build --force-recreate $skew || {
    log "пересоздать не удалось:$skew"; return 1; }
  return 0
}

update_runner_version(){
  if [ -z "$IMAGE_REF" ]; then
    log "runner: версия выкатки неизвестна — не обновляю"
    return 0
  fi
  local script="" owned=0 rc=0
  if [ -n "$RUNNER_SCRIPT_B64" ]; then
    script=$(mktemp)
    if ! printf '%s' "$RUNNER_SCRIPT_B64" | base64 -d > "$script" 2>/dev/null; then
      log "runner: присланный скрипт не распаковался — оставляю runner на прежней сборке"
      rm -f "$script"
      return 0
    fi
    owned=1
  elif [ -n "$RUNNER_SCRIPT_SRC" ] && [ -f "$RUNNER_SCRIPT_SRC" ]; then
    script="$RUNNER_SCRIPT_SRC"
  else
    log "runner: скрипт обновления не передан — runner остаётся на прежней сборке"
    return 0
  fi
  # cgroup-родитель передаётся и runner'у: он создаёт контейнеры на этом же хосте, и они
  # должны попадать в тот же slice с MemoryMax. Slice к этому моменту уже установлен.
  IMAGE_REF="$IMAGE_REF" DRY_RUN="$DRY_RUN" SANDBOX_CGROUP_PARENT="${SANDBOX_CGROUP_PARENT:-webnestdev-sandbox.slice}" bash "$script" || rc=$?
  [ "$owned" = "1" ] && rm -f "$script"
  if [ "$rc" -ne 0 ]; then
    log "runner не обновился (код $rc) — сервис выкачен, но runner остался на прежней сборке"
  fi
  return 0
}

#
# `docker compose up -d` не перезапускает уже работающий Caddy, если изменился только
# смонтированный Caddyfile: конфиг контейнера не поменялся, поэтому compose считает его
# актуальным. Хуже того, bind-mount привязывает контейнер к inode файла: если на ВМ файл
# подменили через rename, контейнер продолжает читать прежний файл, а `caddy reload` отвечает
# «config is unchanged» — деплой писал новый matcher адресов сайтов, а Caddy работал со старым,
# и читаемый slug отдавал 404. Поэтому сначала сверяем файл внутри контейнера с файлом на ВМ
# и при расхождении пересоздаём контейнер, а если файл тот же — просим перечитать его без
# перерыва. Если admin API недоступен, пересоздаём контейнер: конфигурация важнее перерыва.
#
install_caddy_reload_timer(){
  local script="$APP_DIR/deploy/ha/install-caddy-reload.sh" tmp=""
  if [ -n "$CADDY_RELOAD_INSTALL_B64" ]; then
    tmp=$(mktemp -d)
    printf '%s' "$CADDY_RELOAD_INSTALL_B64" | base64 -d > "$tmp/install-caddy-reload.sh" || { rm -rf "$tmp"; log "не удалось распаковать установщик reload Caddy"; return 1; }
    printf '%s' "$CADDY_RELOAD_SCRIPT_B64" | base64 -d > "$tmp/caddy-reload.sh" || { rm -rf "$tmp"; log "не удалось распаковать caddy-reload.sh"; return 1; }
    printf '%s' "$CADDY_RELOAD_SERVICE_B64" | base64 -d > "$tmp/webnestdev-caddy-reload.service" || { rm -rf "$tmp"; log "не удалось распаковать unit Caddy"; return 1; }
    printf '%s' "$CADDY_RELOAD_TIMER_B64" | base64 -d > "$tmp/webnestdev-caddy-reload.timer" || { rm -rf "$tmp"; log "не удалось распаковать timer Caddy"; return 1; }
    chmod 755 "$tmp/install-caddy-reload.sh" "$tmp/caddy-reload.sh"
    script="$tmp/install-caddy-reload.sh"
  fi
  if [ ! -f "$script" ]; then
    log "install-caddy-reload.sh нет в $APP_DIR/deploy/ha — таймер reload не установлен (установите вручную)"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: установил бы webnestdev-caddy-reload.timer"
    if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
    return 0
  fi
  if [ "$(id -u)" = "0" ]; then
    APP_DIR="$APP_DIR" CUSTOM_DOMAINS_CADDY_DIR="$CUSTOM_DOMAINS_CADDY_DIR" CADDY_DATA_HOST_DIR="$CADDY_DATA_HOST_DIR" bash "$script" || \
      log "таймер reload Caddy не установлен — custom-домены будут обновляться только при выкатке"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo -n env APP_DIR="$APP_DIR" CUSTOM_DOMAINS_CADDY_DIR="$CUSTOM_DOMAINS_CADDY_DIR" CADDY_DATA_HOST_DIR="$CADDY_DATA_HOST_DIR" bash "$script" || \
      log "таймер reload Caddy не установлен — custom-домены будут обновляться только при выкатке"
  else
    log "нет sudo для установки таймера reload Caddy — установите $script вручную"
  fi
  if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
}

#
# Владелец проектных каталогов ставится каждой выкаткой. Раньше эта установка жила только в
# deploy/ha/install-storage-guard.sh, который запускают руками: на node-1 осталась версия от
# 10.11.2026 без `.secret-runtime*` и без корня workspaces. Таймер был активен, но не чинил ни
# рабочие каталоги, ни временные каталоги секретов — в API шли EPERM и EACCES. Установка
# идемпотентна, не перезапускает API и сама делает один прогон, поэтому drift больше не нужно
# замечать глазами по логам.
#
#
# deploy/ha приходит по-разному: staging-каталог выкатки ($CADDY_RELOAD_SRC), $APP_DIR
# (ручной запуск на ВМ) или каталог чекаута ($PWD — self-hosted runner). Обе установки ниже брали
# только $APP_DIR, а на node-1 это не git-чекаут и deploy/ha в нём нет — установка молча
# пропускалась, и таймер крутил версию от 10.11.2026 без блока `.secret-runtime*`.
#
ha_source_dir(){
  local candidate
  for candidate in "${CADDY_RELOAD_SRC:-}" "$APP_DIR/deploy/ha" "$PWD/deploy/ha"; do
    if [ -n "$candidate" ] && [ -d "$candidate" ]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

install_sandbox_ownership(){
  local dir
  dir=$(ha_source_dir) || { log "нет каталога deploy/ha — владелец каталогов не обновлён"; return 0; }
  local script="$dir/install-sandbox-ownership.sh"
  if [ ! -f "$script" ]; then
    log "install-sandbox-ownership.sh нет в $dir — владелец каталогов не обновлён"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: установил бы webnestdev-sandbox-ownership"
    return 0
  fi
  bash "$script" || log "не удалось установить webnestdev-sandbox-ownership — EPERM/EACCES вернутся"
}

#
# storage-guard тоже ставится каждой выкаткой. На node-1 лежал storage-ensure.sh без
# перемонтирования: он повторял mount, но не останавливал контейнеры, которые держат FUSE-моунт,
# поэтому мёртвый том было нечем снять. Разница видна только в аварии (после падения peer'а узел
# не повышался), поэтому drift и не замечали. Файлы берём тем же ha_source_dir, что и установщик
# владельца.
# Сервис здесь не запускается: он останавливает API ради перемонтирования, а выкатка не должна
# перезапускать только что поднятый сервис. Юнит подхватится при первом реальном сбое.
#
install_storage_guard(){
  local dir
  dir=$(ha_source_dir) || { log "storage-guard: нет каталога deploy/ha — оставляю версию на ВМ"; return 0; }
  local file rc=0
  for file in storage-ensure.sh webnestdev-storage.service webnestdev-storage.timer; do
    [ -f "$dir/$file" ] || { log "storage-guard: нет $dir/$file — оставляю версию на ВМ"; return 0; }
  done
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: установил бы webnestdev-storage.{service,timer}"
    return 0
  fi
  local root=()
  if [ "$(id -u)" != "0" ]; then root=(sudo -n); fi
  "${root[@]}" install -m 0755 "$dir/storage-ensure.sh" /usr/local/sbin/webnestdev-storage-ensure || rc=$?
  "${root[@]}" install -m 0644 "$dir/webnestdev-storage.service" /etc/systemd/system/webnestdev-storage.service || rc=$?
  "${root[@]}" install -m 0644 "$dir/webnestdev-storage.timer" /etc/systemd/system/webnestdev-storage.timer || rc=$?
  "${root[@]}" systemctl daemon-reload || rc=$?
  "${root[@]}" systemctl enable webnestdev-storage.service webnestdev-storage.timer >/dev/null 2>&1 || rc=$?
  "${root[@]}" systemctl start webnestdev-storage.timer || rc=$?
  if [ "$rc" -ne 0 ]; then
    log "storage-guard не установлен (код $rc) — перемонтирование не сработает в аварии"
  fi
}

reload_caddy(){
  if ! docker compose "${COMPOSE_FILES[@]}" config --services 2>/dev/null | grep -qx "$CADDY_SERVICE"; then
    return 0
  fi
  # `</dev/null` у каждого exec: `docker compose exec` подключает stdin, а при запуске
  # `ssh … bash -s` в stdin лежит сам скрипт — команда вычитывала его остаток, bash видел EOF и
  # выкатка заканчивалась на середине с кодом 0 (проверка здоровья, все verify и уборка образов
  # просто не выполнялись). Остальные exec в скрипте уже перенаправляют stdin по этой же причине.
  local host_sum container_sum
  host_sum=$(sha256sum "$APP_DIR/$CADDY_FILE" 2>/dev/null | cut -d' ' -f1 || true)
  container_sum=$(docker compose "${COMPOSE_FILES[@]}" exec -T "$CADDY_SERVICE" sha256sum "/etc/caddy/$CADDY_FILE" </dev/null 2>/dev/null | cut -d' ' -f1 || true)
  if [ -n "$host_sum" ] && [ "$host_sum" != "$container_sum" ]; then
    log "контейнер $CADDY_SERVICE читает другую версию $CADDY_FILE — пересоздаю его"
    run docker compose "${COMPOSE_FILES[@]}" up -d --no-build --force-recreate "${COMPOSE_NO_DEPS[@]}" "$CADDY_SERVICE" || \
      log "не удалось пересоздать $CADDY_SERVICE; проверьте docker compose logs $CADDY_SERVICE"
    return 0
  fi
  log "перечитываю Caddyfile в Caddy"
  if run timeout 30 docker compose "${COMPOSE_FILES[@]}" exec -T "$CADDY_SERVICE" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null; then
    return 0
  fi
  log "caddy reload не удался — пересоздаю контейнер $CADDY_SERVICE"
  run docker compose "${COMPOSE_FILES[@]}" up -d --no-build --force-recreate "${COMPOSE_NO_DEPS[@]}" "$CADDY_SERVICE" || \
    log "не удалось пересоздать $CADDY_SERVICE; проверьте docker compose logs $CADDY_SERVICE"
}


#
# Файлы уже созданных проектов лежат в именованном томе (там их писал сервер, когда песочницы
# жили внутри тома). Новый каталог песочниц — это каталог хоста, поэтому файлы переносятся один
# раз. Переносится только в пустой каталог: если на хосте уже что-то есть, решает оператор
# (`deploy/scripts/migrate-sandboxes.sh`), а не выкатка.
#
migrate_sandboxes(){
  local dir="${SANDBOX_DIR:-}"
  if [ -z "$dir" ] && [ -f "$APP_DIR/.env" ]; then
    # `|| true` — из-за pipefail пустой grep иначе уронил бы скрипт до самого переноса.
    dir=$(grep -m1 '^SANDBOX_DIR=' "$APP_DIR/.env" 2>/dev/null | cut -d= -f2- || true)
  fi
  dir="${dir:-/var/lib/webnestdev/sandboxes}"
  if [ "$MIGRATE_SANDBOXES" != "1" ]; then
    log "перенос файлов проектов отключён (MIGRATE_SANDBOXES=0), каталог $dir"
    return 0
  fi
  local project volume
  project="${COMPOSE_PROJECT_NAME:-$(basename "$APP_DIR")}"
  volume="${VOLUME:-${project}_webnestdev-data}"
  if ! docker volume inspect "$volume" >/dev/null 2>&1; then
    log "тома $volume нет — переносить нечего"
    return 0
  fi
  mkdir -p "$dir" 2>/dev/null || true
  local existing
  existing=$(find "$dir" -mindepth 1 -maxdepth 1 2>/dev/null | wc -l | tr -d ' ' || true)
  if [ "${existing:-0}" != "0" ]; then
    log "каталог $dir уже не пуст ($existing записей) — перенос не выполняю"
    return 0
  fi
  log "переношу файлы проектов из тома $volume в $dir"
  # Перенос не должен ронять выкатку: если копирование не удалось, каталог остаётся пустым и
  # следующая выкатка повторит попытку (условие — «каталог пуст»).
  if ! docker run --rm --network none -v "$volume:/from:ro" -v "$dir:/to" "${SANDBOX_IMAGE:-node:26-bookworm}" \
    sh -c 'if [ -d /from/sandboxes ]; then cp -a /from/sandboxes/. /to/ 2>/dev/null || true; echo "файлов: $(find /to -type f 2>/dev/null | wc -l)"; else echo "в томе нет каталога sandboxes"; fi'; then
    log "перенос файлов проектов не удался — повторю при следующей выкатке"
  fi
}

#
# Проверка песочницы после выкатки: маркер в каталоге песочниц читает контейнер. Без неё тот же
# самый дефект (сервер пишет в один каталог, контейнеры монтируют другой) замечает только агент —
# и сообщает об этом как о «пропавших файлах». Расхождение путей делает деплой неуспешным.
#
# Скрипт приходит на ВМ по stdin (`ssh … bash -s < vm-deploy.sh`), и это надо помнить про
# каждую команду внутри: та, что читает stdin, съедает остаток скрипта, а оболочка, дойдя до
# конца файла, завершается молча и с кодом 0. Именно так выглядела выкатка, в которой после
# «песочница видна контейнерам» не выполнялись ни проверка SMS, ни уборка старых образов —
# и всё это при зелёном статусе в Actions. Поэтому stdin у таких команд берётся из /dev/null.
verify_sandbox(){
  local output verdict git_verdict
  if [ "$MODE" = "source" ]; then
    # В режиме source сервер запущен systemd прямо на хосте: обе стороны — один и тот же путь.
    output=$(cd "$APP_DIR" && node server/dist/scripts/sandbox-selfcheck.js </dev/null 2>&1 || true)
  else
    output=$(run docker compose exec -T "$SERVICE" node server/dist/scripts/sandbox-selfcheck.js </dev/null 2>&1 || true)
  fi
  printf '%s\n' "$output" | sed 's/^/[deploy] /'
  # Отсутствие git в образе не мешает песочнице работать как каталогу, но инструменты
  # «Работа с Git» у агента без него не работают — это видно в логе отдельной громкой строкой.
  git_verdict=$(printf '%s\n' "$output" | grep -o 'SANDBOX-GIT=[a-z]*' | tail -1 | cut -d= -f2 || true)
  case "$git_verdict" in
    ok) log "git в образе песочницы есть" ;;
    missing) log "ПЕСОЧНИЦА БЕЗ GIT: «Работа с Git» у агента не заработает. Задайте SANDBOX_IMAGE с git (node:26-bookworm) и выкатите снова" ;;
    image) log "образ песочницы на ВМ отсутствует — наличие git не проверено (команды агента скачают его при первом запуске)" ;;
    "") ;;
    *) log "наличие git в образе песочницы не определилось ($git_verdict)" ;;
  esac
  verdict=$(printf '%s\n' "$output" | grep -o 'SANDBOX-MOUNT=[a-z]*' | tail -1 | cut -d= -f2 || true)
  case "$verdict" in
    ok) log "песочница видна контейнерам" ; return 0 ;;
    mismatch)
      log "ПЕСОЧНИЦА СЛОМАНА: сервер и контейнеры видят разные каталоги. Исправьте SANDBOX_DIR/WEBNESTDEV_SANDBOX_DIR и монтирование в $COMPOSE_FILE, затем выкатите снова"
      return 1
      ;;
    image) log "образ песочницы ещё не скачан на эту ВМ — команды агента скачают его при первом запуске" ; return 0 ;;
    docker) log "docker недоступен из контейнера сервера — проверка песочницы пропущена" ; return 0 ;;
    disk) log "каталог песочниц недоступен для записи — проверка песочницы пропущена" ; return 0 ;;
    *) log "проверка песочницы не ответила — пропускаю" ; return 0 ;;
  esac
}

#
# Проверка сети предпросмотра: сервер → контейнер предпросмотра. Это тот единственный шаг, который
# нельзя проверить на машине разработчика: контейнер стоит в сети Docker, и если сервер эту сеть не
# видит, приложение остаётся живым внутри, а панель показывает белый экран и «Прокси предпросмотра
# не сработал: fetch failed». Проверка поднимает пробу на той же сети и порту и печатает вердикт
# `PREVIEW-NETWORK=…`; она ничего не ломает, если предпросмотр на этой ВМ не работает: это состояние
# хоста (PREVIEW_NETWORK), а не собранной версии, поэтому выкатку не отменяет.
#
verify_preview(){
  local output verdict
  if [ "$PREVIEW_CHECK" != "1" ]; then
    log "проверка предпросмотра пропущена (PREVIEW_CHECK=0)"
    return 0
  fi
  if [ "$MODE" = "source" ]; then
    log "режим source: сервер запущен на хосте — контейнеры предпросмотра ему видны напрямую, проверку пропускаю"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: проверка предпросмотра пропущена"
    return 0
  fi
  # Приборка проб прошлых выкаток: прежняя версия preview-selfcheck выходила через process.exit()
  # внутри try, и `finally` с удалением не выполнялся — контейнер-проба жил дальше и занимал
  # память хоста. Убираются только контейнеры с меткой пробы, предпросмотры пользователей — нет.
  stale=$(docker ps -aq --filter "label=$PREVIEW_CHECK_LABEL" 2>/dev/null || true)
  if [ -n "$stale" ]; then
    printf '%s\n' "$stale" | xargs -r docker rm -f >/dev/null 2>&1 || true
    log "убраны контейнеры-пробы прошлых выкаток: $(printf '%s\n' "$stale" | grep -c .)"
  fi
  # Ограничение по времени: проба стартует контейнер и ждёт его ответа.
  # Бюджет с запасом: проверка внутри контейнера теперь печатает матрицу (exec, proc-net, node,
  # node-fetch) и имеет свой предел; вместе с запуском пробы это меньше 120 с в худшем случае,
  # но зависший `docker run` уже съедал 60 с — оставляем место на уборку.
  output=$(timeout 180 docker compose exec -T "$SERVICE" node server/dist/scripts/preview-selfcheck.js </dev/null 2>&1 || true)
  printf '%s\n' "$output" | sed 's/^/[deploy] /'
  verdict=$(printf '%s\n' "$output" | grep -o 'PREVIEW-NETWORK=[a-z-]*' | tail -1 | cut -d= -f2 || true)
  case "$verdict" in
    ok) log "предпросмотр: сервер доходит до контейнера предпросмотра" ; return 0 ;;
    ok-after-connect) log "предпросмотр: контейнер был в чужой сети — платформа подключит его к сети сервера сама" ; return 0 ;;
    no-docker) log "предпросмотр: docker недоступен из контейнера сервера" ; return 0 ;;
    image) log "предпросмотр: образ песочницы ещё не скачан на эту ВМ" ; return 0 ;;
    start-failed) log "предпросмотр: контейнер-проба не запустился (причина в строке выше, после «контейнер-проба не запустился»). Сеть предпросмотра здесь не при чём — проверьте `docker compose logs docker-broker` и `docker ps -a` на ВМ" ; return 0 ;;
    exec-broken) log "ПРЕДПРОСМОТР: контейнер жив, но docker exec через брокер не отвечает — это регрессия брокера, а не сеть. Задавать PREVIEW_NETWORK бессмысленно: посмотрите `docker compose logs docker-broker` (запросы upgrade и строки «hijack»)" ; return 0 ;;
    no-node) log "ПРЕДПРОСМОТР: docker exec работает, а node внутри контейнера не запускается — платформа не может спросить приложение. Проверьте образ песочницы (SANDBOX_IMAGE)" ; return 0 ;;
    app-silent) log "ПРЕДПРОСМОТР: exec и node работают, но приложение внутри контейнера не отвечает на петле — дев-сервер слушает не тот порт или не поднялся. Смотрите матрицу выше и логи предпросмотра" ; return 0 ;;
    unreachable) log "ПРЕДПРОСМОТР НЕДОСТУПЕН СЕРВЕРУ: контейнер предпросмотра стоит в сети, которую сервер не видит. Задайте PREVIEW_NETWORK в .env и выкатите снова (docs/PRODUCTION_DEPLOYMENT.md)" ; return 0 ;;
    *) log "проверка предпросмотра не ответила — пропускаю" ; return 0 ;;
  esac
}

#
# Docker внутри контейнера сервера: командная строка и сокет демона. Это та деталь, без которой не
# работает ни одна песочница и ни один предпросмотр: `spawn docker ENOENT` в логе сервера означает,
# что контейнер поднят без docker CLI, а «Cannot connect to the Docker daemon» — что в него не
# смонтирован /var/run/docker.sock. Снаружи и то и другое выглядит одинаково: «не поднимается
# предпросмотр», «агент не может выполнить команду». Проверка печатает вердикт в лог выкатки,
# чтобы причина читалась из Actions, а не искалась на ВМ; выкатку она не отменяет — это состояние
# хоста (монтирование сокета), а не собранной версии.
#
verify_docker(){
  local output verdict reason
  if [ "$DOCKER_CHECK" != "1" ]; then
    log "проверка Docker в контейнере пропущена (DOCKER_CHECK=0)"
    return 0
  fi
  if [ "$MODE" = "source" ]; then
    log "режим source: сервер запущен на хосте — docker берётся с самого хоста, проверку пропускаю"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: проверка Docker в контейнере пропущена"
    return 0
  fi
  # Формат "{{.Server.Version}}" отвечает демон, а не клиент: именно по нему видно, что сокет открыт.
  output=$(timeout 60 docker compose exec -T "$SERVICE" sh -c '
    echo "DOCKER-HOST=${DOCKER_HOST:-/var/run/docker.sock}"
    if ! command -v docker >/dev/null 2>&1; then echo "DOCKER-CHECK=no-cli"; exit 0; fi
    if version=$(docker version --format "{{.Server.Version}}" 2>&1); then echo "DOCKER-CHECK=ok $version"; exit 0; fi
    case "$version" in
      *"permission denied"*) echo "DOCKER-CHECK=no-socket permission denied" ;;
      *"Cannot connect"*|*"docker.sock"*) echo "DOCKER-CHECK=no-socket демон недоступен" ;;
      *) echo "DOCKER-CHECK=failed $version" ;;
    esac
  ' </dev/null 2>&1 || true)
  verdict=$(printf '%s\n' "$output" | grep -o 'DOCKER-CHECK=[a-z-]*' | tail -1 | cut -d= -f2 || true)
  reason=$(printf '%s\n' "$output" | grep -m1 'DOCKER-CHECK=' | cut -d' ' -f2- || true)
  docker_host=$(printf '%s\n' "$output" | grep -m1 '^DOCKER-HOST=' | cut -d= -f2- || true)
  case "$verdict" in
    ok) log "Docker доступен серверу (${docker_host:-адрес неизвестен}, версия демона: ${reason:-не сообщена})" ; return 0 ;;
    no-cli)
      log "В КОНТЕЙНЕРЕ СЕРВЕРА НЕТ КОМАНДЫ docker: агент и предпросмотр не запустят ни одного контейнера (spawn docker ENOENT в логе сервера). Проверьте установку docker.io в server/Dockerfile и выкатите снова"
      return 0
      ;;
    no-socket)
      log "КОНТЕЙНЕР СЕРВЕРА НЕ ДОХОДИТ ДО ДЕМОНА DOCKER (${reason:-нет причины}, адрес ${docker_host:-неизвестен}): прямой сокет серверу не монтируется, единственный путь — брокер. Проверьте том docker-broker в $COMPOSE_FILE и контейнер $BROKER_SERVICE (docker compose ps $BROKER_SERVICE, docker compose logs $BROKER_SERVICE)"
      return 0
      ;;
    failed) log "DOCKER НЕ РАБОТАЕТ ИЗ КОНТЕЙНЕРА СЕРВЕРА: ${reason:-причина не сообщена}" ; return 0 ;;
    *) log "проверка Docker в контейнере не ответила — пропускаю" ; return 0 ;;
  esac
}

#
# Процесс сервера после этапа 2.2 должен работать не от uid 0. Проверяется именно PID 1, а не
# пользователь `docker compose exec`: exec по умолчанию идёт от root и ничего не доказывает.
# Ошибка не отменяет выкатку (это диагностика безопасности), но печатается громко: иначе
# «entrypoint сбрасывает права» осталось бы обещанием, а не фактом.
#
verify_server_user(){
  local output uid
  if [ "$SERVER_USER_CHECK" != "1" ]; then
    log "проверка пользователя сервера пропущена (SERVER_USER_CHECK=0)"
    return 0
  fi
  if [ "$MODE" = "source" ] || [ "$DRY_RUN" = "1" ]; then
    log "проверка пользователя сервера пропущена (${MODE} режим)"
    return 0
  fi
  output=$(timeout 30 docker compose exec -T "$SERVICE" sh -c 'awk "/^Uid:/{print \$2; exit}" /proc/1/status' </dev/null 2>&1 || true)
  # Логи compose могут попасть в тот же поток: берём именно строку с числом, а не весь вывод.
  uid=$(printf '%s\n' "$output" | grep -E '^[0-9]+$' | tail -1 || true)
  case "$uid" in
    0) log "SERVER-USER=root: процесс сервера всё ещё работает от root — entrypoint не сбросил права. Проверьте docker compose logs $SERVICE и строку [entrypoint]" ; return 0 ;;
    ""|*[!0-9]*) log "SERVER-USER=unknown: не удалось прочитать /proc/1/status (${uid:-пусто})" ; return 0 ;;
    *) log "SERVER-USER=ok uid=$uid: сервер работает не от root" ; return 0 ;;
  esac
}

#
# SANDBOX_RUNTIME=runsc — это не только флаг сервера: Docker на ВМ должен знать runtime с таким
# именем. Иначе первый же контейнер команды падает с «unknown runtime», хотя конфигурация
# выглядит правильной. Проверка только читает docker info и ничего не запускает.
#
verify_sandbox_runtime(){
  local configured runtimes
  # В production проверку нельзя выключить: gVisor — условие запуска, а не рекомендация.
  if [ "$SANDBOX_RUNTIME_CHECK" != "1" ]; then
    log "SANDBOX_RUNTIME_CHECK=$SANDBOX_RUNTIME_CHECK запрещён в production: проверка gVisor обязательна"
    return 1
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: проверка SANDBOX_RUNTIME пропущена"
    return 0
  fi
  configured="${SANDBOX_RUNTIME:-}"
  if [ -z "$configured" ] && [ -f "$ENV_FILE" ]; then
    configured=$(grep -m1 '^SANDBOX_RUNTIME=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
  fi
  configured=$(printf '%s' "${configured:-runsc}" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
  case "$configured" in
    docker)
      log "SANDBOX-RUNTIME=docker запрещён в production: нужен runsc (gVisor)"
      return 1
      ;;
    runsc)
      runtimes=$(docker info --format '{{json .Runtimes}}' 2>/dev/null || true)
      if printf '%s' "$runtimes" | grep -q '"runsc"'; then
        log "SANDBOX-RUNTIME=runsc: Docker знает gVisor"
      else
        log "SANDBOX-RUNTIME=runsc, но Docker НЕ ЗНАЕТ runtime runsc: установите runsc и зарегистрируйте его (docs/PRODUCTION_DEPLOYMENT.md)"
        return 1
      fi
      ;;
    *)
      log "SANDBOX-RUNTIME=${configured}: неизвестное значение, сервер не стартует. Допустимо только runsc"
      return 1
      ;;
  esac
}

#
# Панель, которую получит браузер, — это выкаченная сборка? `/api/health` отвечает про сервер, но
# фронтенд едет в том же образе отдельным бандлом, и его номер зашит в сам бандл (ARG GIT_SHA →
# VITE_BUILD, см. server/Dockerfile и src/lib/app-build.ts — по этому же номеру открытая вкладка
# понимает, что устарела). Проверка читает документ, берёт из него адрес файла сборки и ищет номер
# в самом файле: это ответ на вопрос «то ли увидит браузер», а не «тот ли образ поднят».
#
# Расхождение печатается громко и не отменяет выкатку: спереди может стоять кэширующий прокси, а
# откат из-за этого был бы хуже самого расхождения (как и у проверок Docker и предпросмотра).
#
verify_panel(){
  local expected="$1" doc asset body
  if [ "$PANEL_CHECK" != "1" ]; then
    log "проверка панели пропущена (PANEL_CHECK=0)"
    return 0
  fi
  if [ -z "$expected" ]; then
    log "проверка панели пропущена: номер сборки неизвестен"
    return 0
  fi
  doc=$(curl -fsS --max-time 5 "http://127.0.0.1:8787/" 2>/dev/null || true)
  asset=$(printf '%s' "$doc" | grep -o '/assets/[^"<> ]*\.js' | head -1 || true)
  if [ -z "$asset" ]; then
    log "PANEL-BUILD=no-asset: в отданном документе нет файла сборки — панель не собрана или отдаётся не сервером"
    return 0
  fi
  body=$(curl -fsS --max-time 10 "http://127.0.0.1:8787$asset" 2>/dev/null || true)
  case "$body" in
    *"$expected"*)
      log "PANEL-BUILD=ok: документ и $asset принадлежат выкаченной сборке ${expected}"
      ;;
    *) log "PANEL-BUILD=mismatch: браузер получит НЕ выкаченную сборку (в $asset нет номера $expected). Проверьте, что фронтенд собирается в образе с ARG GIT_SHA и что перед 8787 нет кэширующего прокси" ;;
  esac
  return 0
}

#
# Каталог секретов: тот же путь и внутри контейнера, потому что он смонтирован в него как есть
# (см. docker-compose.yml и deploy/scripts/make-env-vm.sh). Переменная читается из окружения,
# потом из .env — иначе путь разошёлся бы с монтированием.
#
secrets_dir(){
  local dir="${WEBNESTDEV_SECRETS_DIR:-}"
  if [ -z "$dir" ] && [ -f "$ENV_FILE" ]; then
    dir=$(grep -m1 '^WEBNESTDEV_SECRETS_DIR=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
  fi
  printf '%s' "${dir:-/var/lib/webnestdev/secrets}"
}

#
# Запись в каталог, которым владеет root. Такой каталог получается сам собой: источник
# bind-mount создаёт docker, а не человек (см. docker-compose.yml), и выкатка от обычного
# пользователя в него не пишет.
#
# Права на docker у этого пользователя уже есть — иначе выкатка не подняла бы контейнеры, —
# поэтому файл записывает одноразовый контейнер того же образа: он работает от root. Так шаг
# не требует ни sudo (он может спрашивать пароль, а спросить его в workflow некому), ни захода
# на ВМ руками. Содержимое идёт потоком в stdin, поэтому в аргументах команды и в списке
# процессов секрета нет.
#
install_key_as_root(){
  local dir="$1" file="$2" src="${3:-$APP_KEY_FILE}" image out
  image="${IMAGE_REF:-}"
  [ -n "$image" ] || image="$(running_image 2>/dev/null || true)"
  [ -n "$image" ] || return 1
  # Путь внутри контейнера произвольный: наружу он не выходит, важен только каталог на хосте.
  if ! out=$(docker run --rm -i -v "$dir":/run/webnestdev-key --entrypoint sh "$image" \
      -c 'umask 077; cat > "$1"' sh "/run/webnestdev-key/$(basename "$file")" < "$src" 2>&1); then
    log "запись одноразовым контейнером не удалась: $(printf '%s' "$out" | tail -1)"
    return 1
  fi
  [ -s "$file" ] || return 1
  log "каталог $dir принадлежит root — ключ записан одноразовым контейнером (без sudo и без захода на ВМ)"
  return 0
}

set_env_value(){
  local name="$1" value="$2" file="$3" staged current
  [ -f "$file" ] || return 1
  current=$(grep -m1 "^${name}=" "$file" 2>/dev/null | cut -d= -f2- || true)
  [ "$current" = "$value" ] && return 0
  staged="$file.runner.new"
  cp "$file" "$staged"
  chmod 600 "$staged" 2>/dev/null || true
  grep -v "^${name}=" "$staged" > "$staged.tmp" || true
  printf '%s=%s\n' "$name" "$value" >> "$staged.tmp"
  chmod 600 "$staged.tmp" 2>/dev/null || true
  cp "$file" "$file.bak" 2>/dev/null || true
  mv "$staged.tmp" "$file"
  rm -f "$staged"
  chmod 600 "$file" 2>/dev/null || true
  return 2
}

#
# Токен runner — единственная граница между API и runner. Он уже лежит в окружении
# работающего контейнера; копировать его в GitHub или в репозиторий не нужно. Здесь он
# переносится в .env, чтобы API получил тот же bearer-токен после пересоздания контейнера.
# Значение не печатается: в лог попадают только имя контейнера и факт синхронизации.
#
sync_runner_token(){
  local runner="" token=""
  if [ ! -f "$ENV_FILE" ]; then
    log "$ENV_FILE нет — RUNNER_TOKEN не синхронизирую"
    return 0
  fi
  if [ -n "$RUNNER_CONTAINER" ]; then
    runner="$RUNNER_CONTAINER"
  else
    local candidate
    for candidate in node1-runner node2-runner; do
      if docker inspect "$candidate" >/dev/null 2>&1; then
        runner="$candidate"
        break
      fi
    done
  fi
  if [ -z "$runner" ]; then
    log "контейнер runner не найден — WEBNESTDEV_RUNNER_TOKEN не синхронизирую"
    return 0
  fi
  token=$(docker inspect "$runner" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null \
    | sed -n 's/^RUNNER_TOKEN=//p' | head -n1 || true)
  if [ -z "$token" ]; then
    log "у $runner нет RUNNER_TOKEN — WEBNESTDEV_RUNNER_TOKEN не синхронизирую"
    return 0
  fi
  if [ "${#token}" -lt 32 ]; then
    log "RUNNER_TOKEN у $runner короче 32 символов — не синхронизирую"
    return 0
  fi
  local name rc=0 result=0
  for name in WEBNESTDEV_RUNNER_TOKEN NODE1_RUNNER_TOKEN; do
    rc=0
    set_env_value "$name" "$token" "$ENV_FILE" || rc=$?
    [ "$rc" = "2" ] && result=2
    [ "$rc" = "1" ] && result=1
  done
  case "$result" in
    0) log "токены API и runner уже совпадают с RUNNER_TOKEN контейнера $runner" ;;
    2) log "WEBNESTDEV_RUNNER_TOKEN и NODE1_RUNNER_TOKEN синхронизированы с RUNNER_TOKEN контейнера $runner" ;;
    *) log "RUNNER_TOKEN не удалось записать в $ENV_FILE" ;;
  esac
}

#
# Ключ сервисного аккаунта Yandex Cloud: файлом, а не переменной. Ключ многострочный, поле
# секрета — нет, поэтому из GitHub он приезжает отдельным потоком (workflow кладёт его в
# APP_KEY_FILE), а здесь оказывается в каталоге секретов под именем yandex-sa-key.json.
# Без этого шага вход по SMS работал только у того, кто один раз зашёл на ВМ руками и положил
# файл сам: `YANDEX_SA_KEY_FILE=/app/yandex-sa-key.json` — это путь внутри образа, где ключа нет.
#
apply_platform_env(){
  local staged line name value current applied=0
  if [ -z "$PLATFORM_ENV_FILE" ] || [ ! -s "$PLATFORM_ENV_FILE" ]; then
    log "ключи платформы из выкатки не переданы — .env на ВМ не меняю"
    if [ -n "$PLATFORM_ENV_FILE" ]; then rm -f "$PLATFORM_ENV_FILE"; fi
    return 0
  fi
  if [ ! -f "$ENV_FILE" ]; then
    log "$ENV_FILE нет — ключи выкатки не применены"
    rm -f "$PLATFORM_ENV_FILE"
    return 0
  fi
  staged="$ENV_FILE.platform.new"
  cp "$ENV_FILE" "$staged"
  # Строки разбираются по одной: кривая строка (например секрет, вставленный с переносом)
  # пропускается с объяснением, а не ломает весь .env.
  while IFS= read -r line || [ -n "$line" ]; do
    line=$(printf '%s' "$line" | tr -d '\r')
    printf '%s' "$line" | grep -Eq '^[A-Z_][A-Z0-9_]*=.+$' || continue
    name=${line%%=*}
    value=${line#*=}
    current=$(grep -m1 "^${name}=" "$staged" 2>/dev/null | cut -d= -f2- || true)
    if [ "$current" = "$value" ]; then
      log "${name} уже совпадает — не меняю"
      continue
    fi
    grep -v "^${name}=" "$staged" > "$staged.tmp" || true
    printf '%s=%s\n' "$name" "$value" >> "$staged.tmp"
    mv "$staged.tmp" "$staged"
    applied=$((applied + 1))
    log "$name перезаписан из выкатки (прежнее значение: ${current:+было})"
  done < "$PLATFORM_ENV_FILE"
  if [ "$applied" = "0" ]; then
    log "в переданном наборе нечего менять"
    rm -f "$staged"
  else
    cp "$ENV_FILE" "$ENV_FILE.bak" 2>/dev/null || true
    mv "$staged" "$ENV_FILE"
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    log "ключей платформы применено из выкатки: $applied"
  fi
  rm -f "$PLATFORM_ENV_FILE"
}

install_app_secrets(){
  local dir file current
  dir=$(secrets_dir)
  file="$dir/yandex-sa-key.json"
  if [ -z "$APP_KEY_FILE" ]; then
    log "ключ Yandex Cloud не передан (секрет YANDEX_SA_KEY_JSON пуст) — оставляю то, что уже есть на ВМ"
    return 0
  fi
  if [ ! -s "$APP_KEY_FILE" ]; then
    log "переданный ключ пуст — оставляю прежний файл $file"
    return 0
  fi
  # Проверяется форма: обрезанный при передаче JSON выглядит как файл, и его запись заменила бы
  # рабочий ключ, который уже лежит на ВМ. Проверка дешёвая и без node — она выполняется и там,
  # где node есть только внутри контейнера.
  if ! grep -q '"private_key"\|"privateKey"' "$APP_KEY_FILE"; then
    log "переданный файл не похож на ключ сервисного аккаунта (нет поля private_key) — не устанавливаю"
    return 0
  fi
  mkdir -p "$dir" 2>/dev/null || true
  if [ -w "$dir" ]; then
    if ! install -m 600 "$APP_KEY_FILE" "$file" 2>/dev/null; then
      log "не удалось записать $file — ключ не установлен"
      return 0
    fi
  elif ! install_key_as_root "$dir" "$file"; then
    log "каталог $dir недоступен для записи, и ключ не удалось записать одноразовым контейнером. Выполните один раз: sudo mkdir -p $dir && sudo chown $USER $dir"
    return 0
  fi
  rm -f "$APP_KEY_FILE"
  log "ключ сервисного аккаунта Yandex Cloud установлен: $file (права 600)"
  # Путь внутри контейнера тот же (каталог смонтирован по одному пути), поэтому в .env остаётся
  # именно он. Переписывается только когда значение мешает: /app/… из образа ключа не видит.
  [ -f "$ENV_FILE" ] || return 0
  current=$(grep -m1 '^YANDEX_SA_KEY_FILE=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
  if [ "$current" = "$file" ]; then
    log "YANDEX_SA_KEY_FILE уже указывает на $file"
    return 0
  fi
  cp "$ENV_FILE" "$ENV_FILE.bak" 2>/dev/null || true
  if grep -q '^YANDEX_SA_KEY_FILE=' "$ENV_FILE"; then
    sed -i "s|^YANDEX_SA_KEY_FILE=.*|YANDEX_SA_KEY_FILE=$file|" "$ENV_FILE"
  else
    printf 'YANDEX_SA_KEY_FILE=%s\n' "$file" >> "$ENV_FILE"
  fi
  log "YANDEX_SA_KEY_FILE=$file (прежнее значение: ${current:-не было}; копия прежнего файла — рядом, с суффиксом .bak)"
  return 0
}

#
# Ключ отдельного сервисного аккаунта для облачных функций сайтов (Yandex Cloud Functions).
# Файл кладётся в каталог секретов как yandex-functions-sa-key.json, а в .env — путь к нему
# внутри контейнера (он совпадает с путём на хосте). Пустой секрет не стирает уже
# установленный файл; без ключа облачные функции просто не включаются.
#
install_functions_key_file(){
  local dir file current
  [ -z "$FUNCTIONS_KEY_FILE" ] && return 0
  dir=$(secrets_dir)
  file="$dir/yandex-functions-sa-key.json"
  if [ ! -s "$FUNCTIONS_KEY_FILE" ]; then
    log "переданный ключ облачных функций пуст — оставляю прежний файл $file"
    rm -f "$FUNCTIONS_KEY_FILE"
    return 0
  fi
  if ! grep -q '"private_key"\|"privateKey"' "$FUNCTIONS_KEY_FILE"; then
    log "переданный ключ облачных функций не похож на authorized key (нет private_key) — не устанавливаю"
    rm -f "$FUNCTIONS_KEY_FILE"
    return 0
  fi
  mkdir -p "$dir" 2>/dev/null || true
  if [ -w "$dir" ]; then
    if ! install -m 600 "$FUNCTIONS_KEY_FILE" "$file" 2>/dev/null; then
      log "не удалось записать $file — ключ облачных функций не установлен"
      rm -f "$FUNCTIONS_KEY_FILE"
      return 0
    fi
  elif ! install_key_as_root "$dir" "$file" "$FUNCTIONS_KEY_FILE"; then
    log "каталог $dir недоступен для записи, и ключ функций не удалось записать одноразовым контейнером"
    rm -f "$FUNCTIONS_KEY_FILE"
    return 0
  fi
  rm -f "$FUNCTIONS_KEY_FILE"
  log "ключ облачных функций установлен: $file (права 600)"
  [ -f "$ENV_FILE" ] || return 0
  current=$(grep -m1 '^YANDEX_FUNCTIONS_SA_KEY_FILE=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
  [ "$current" = "$file" ] && return 0
  cp "$ENV_FILE" "$ENV_FILE.bak" 2>/dev/null || true
  if grep -q '^YANDEX_FUNCTIONS_SA_KEY_FILE=' "$ENV_FILE"; then
    sed -i "s|^YANDEX_FUNCTIONS_SA_KEY_FILE=.*|YANDEX_FUNCTIONS_SA_KEY_FILE=$file|" "$ENV_FILE"
  else
    printf 'YANDEX_FUNCTIONS_SA_KEY_FILE=%s\n' "$file" >> "$ENV_FILE"
  fi
  log "YANDEX_FUNCTIONS_SA_KEY_FILE=$file"
  return 0
}

#
# Состояние входа по SMS после выкатки. Это ровно тот случай, ради которого проверка здесь:
# `YANDEX_SA_KEY_FILE=/app/yandex-sa-key.json` — путь **внутри образа**, файла там нет, и
# `/api/health` честно говорит «ключ», пока вход по номеру не работает. Скрипт печатает
# провайдера, способ аутентификации и путь, по которому ключ прочитан, не отправляя сообщений
# и не показывая секретов. Отказ проверки выкатку не ломает: это настройка, которую правят в
# .env, а не причина оставлять ВМ без новой версии.
#
#
# Дверь публичных предпросмотров отдельным процессом (пункт 6.1 плана). Проверяется её собственный
# health на 8789: в ответе видны лимиты и сколько соединений занято сейчас. Выкатку не отменяет:
# публичные адреса могут быть выключены (тогда двери нет), а старый образ держит дверь в API.
#
verify_preview_door(){
  if [ "$MODE" != "image" ] || [ "$DRY_RUN" = "1" ]; then
    return 0
  fi
  local out
  out=$(timeout 20 docker compose exec -T "$SERVICE" sh -c \
    'curl -s --max-time 3 http://127.0.0.1:${PREVIEW_DOOR_HEALTH_PORT:-8789}/__health' </dev/null 2>/dev/null || true)
  case "$out" in
    *'"service":"preview-door"'*) log "дверь предпросмотра: отдельный процесс, ${out}" ;;
    "") log "дверь предпросмотра: отдельного процесса нет — публичные адреса выключены или дверь работает внутри API" ;;
    *) log "дверь предпросмотра: неожиданный ответ health — ${out}" ;;
  esac
  return 0
}

#
# Фильтр исходящей сети для кода проекта (пункт 5.1 плана масштабирования).
#
# Прокси поднимается третьим процессом контейнера (EGRESS_MODE, docker-compose.yml), но один он
# ничего не запрещает: сокет мимо прокси ходит напрямую. Обход закрывают правила Docker на узле
# (deploy/scripts/egress-firewall.sh), и они нужны не только сейчас, но и после перезагрузки ВМ —
# поэтому скрипт кладётся на хост и включается systemd-юнитом.
#
# Порядок принципиален: сначала применить правила, потом проверить, что установка пакетов идёт, а
# посторонний домен — нет. Если проверка не прошла, правила снимаются: открытый выход хуже
# закрытого, но сломанная установка пакетов хуже обоих. Отказ не отменяет выкатку — это настройка
# хоста, а не собранной версии, и вердикт целиком печатается в лог Actions.
#
egress_firewall_script(){
  # Свежий коммит важнее чекаута на ВМ: в image-режиме он может быть старым (так же едет runsc).
  if [ -n "${EGRESS_FIREWALL_B64:-}" ]; then
    local file
    file=$(mktemp "${TMPDIR:-/tmp}/webnestdev-egress.XXXXXX") || return 1
    if ! printf '%s' "$EGRESS_FIREWALL_B64" | base64 -d > "$file" 2>/dev/null; then
      rm -f "$file"; return 1
    fi
    chmod 700 "$file"
    printf '%s' "$file"
    return 0
  fi
  if [ -f "$APP_DIR/deploy/scripts/egress-firewall.sh" ]; then
    printf '%s' "$APP_DIR/deploy/scripts/egress-firewall.sh"
  fi
}

egress_network(){
  local net
  net=$(compose_env_value PREVIEW_NETWORK 2>/dev/null || true)
  if [ -z "$net" ]; then
    net=$(docker network ls --format '{{.Name}}' 2>/dev/null | grep -E '(^|[-_])preview$' | grep -vE '(^|[-_])db$' | head -n 1 || true)
  fi
  printf '%s' "$net"
}

functions_network(){
  local net="${FUNCTIONS_DOCKER_NETWORK:-}"
  # Явная переменная окружения важнее файла: node2-sync передаёт одно имя и в compose, и в
  # правила. Иначе сервер и firewall на второй ноде могли взять разные значения из старых файлов.
  if [ -z "$net" ]; then
    net=$(compose_env_value FUNCTIONS_DOCKER_NETWORK 2>/dev/null || true)
  fi
  printf '%s' "${net:-$FUNCTIONS_NETWORK}"
}

# Сеть функций не описана сервисом compose, поэтому Docker не создаст её сам. Делаем это до
# запуска API: `docker run --network` иначе падал бы на каждом вызове функции.
ensure_functions_network(){
  local net preview api_net
  net=$(functions_network)
  preview=$(egress_network)
  if [ -z "$net" ]; then
    log "сеть функций не задана — вызовы функций не смогут стартовать"; return 1
  fi
  case "$net" in
    ""|*[!A-Za-z0-9_.-]*|[!A-Za-z0-9]*)
      log "сеть функций должна быть именем Docker-сети: $net"; return 1 ;;
    bridge|host|none|default)
      log "сеть функций не может быть встроенной сетью Docker: $net"; return 1 ;;
  esac
  if [ -n "$preview" ] && [ "$net" = "$preview" ]; then
    log "сеть функций не может совпадать с сетью предпросмотра: $net"; return 1
  fi
  if printf '%s' "$net" | grep -Eq '(^|[-_])preview$'; then
    log "сеть функций не может называться как сеть предпросмотра: $net"; return 1
  fi
  # Сеть API/базы: если имя совпало, функция окажется рядом с postgres и сервером. Проверяем по
  # фактическим сетям запущенного сервера, а не по догадке о префиксе compose-проекта.
  local server_nets
  server_nets=$(docker ps -q --filter "label=com.docker.compose.service=$SERVICE" 2>/dev/null | while read -r id; do
    docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}\n{{end}}' "$id" 2>/dev/null || true
  done)
  if [ -n "$server_nets" ] && printf '%s\n' "$server_nets" | grep -Fxq "$net"; then
    log "сеть функций не может быть сетью API/базы: $net"; return 1
  fi
  # Даже если сервер в этом режиме не контейнер, сеть `webnestdev` уже может существовать с
  # postgres и Caddy. Её compose-метка не зависит от префикса проекта.
  api_net=$(docker network ls --filter label=com.docker.compose.network=webnestdev --format '{{.Name}}' 2>/dev/null | head -n 1 || true)
  if [ -n "$api_net" ] && [ "$net" = "$api_net" ]; then
    log "сеть функций не может быть сетью API/базы: $net"; return 1
  fi
  if docker network inspect "$net" >/dev/null 2>&1; then
    # IPv6-сеть обошла бы IPv4-правила хоста: private IPv6 и metadata IPv6 внутри неё
    # оказались бы доступны функции. Штатная сеть создаётся без IPv6; чужую не принимаем.
    if [ "$(docker network inspect -f '{{.EnableIPv6}}' "$net" 2>/dev/null || true)" = "true" ]; then
      log "сеть функций $net включает IPv6 — правила хоста закрывают только IPv4"; return 1
    fi
    # macvlan/overlay/ipvlan не проходят через ожидаемые правила bridge-сети; для фильтра
    # нужен обычный bridge, который создаёт сама выкатка.
    if [ "$(docker network inspect -f '{{.Driver}}' "$net" 2>/dev/null || true)" != "bridge" ]; then
      log "сеть функций $net должна быть bridge, а не $(docker network inspect -f '{{.Driver}}' "$net" 2>/dev/null || true)"; return 1
    fi
    log "сеть функций уже есть: $net"
    return 0
  fi
  run docker network create --driver bridge --label webnestdev.functions=1 "$net" || {
    log "не удалось создать сеть функций $net"; return 1
  }
  log "создана сеть функций: $net"
}

install_egress_firewall_unit(){
  local script="$1" rc=0 preview functions proxy_port
  preview=$(egress_network)
  functions=$(functions_network)
  proxy_port=$(compose_env_value EGRESS_PROXY_PORT 2>/dev/null || true)
  proxy_port=${proxy_port:-3128}
  case "$functions" in
    ""|*[!A-Za-z0-9_.-]*|[!A-Za-z0-9]*)
      log "egress: неверное имя сети функций: $functions"; return 1 ;;
    bridge|host|none|default)
      log "egress: сеть функций не может быть встроенной: $functions"; return 1 ;;
  esac
  if printf '%s' "$functions" | grep -Eq '(^|[-_])preview$'; then
    log "egress: сеть функций не может быть сетью предпросмотра: $functions"; return 1
  fi
  if [ -n "$preview" ] && [ "$functions" = "$preview" ]; then
    log "egress: сеть функций не может совпадать с сетью предпросмотра: $functions"; return 1
  fi
  case "$preview" in
    *[!A-Za-z0-9_.-]*|[!A-Za-z0-9]*)
      log "egress: неверное имя сети предпросмотра: $preview"; return 1 ;;
  esac
  case "$proxy_port" in
    *[!0-9]*|0) log "egress: неверный порт прокси: $proxy_port"; return 1 ;;
  esac
  if [ "$(id -u)" = "0" ]; then
    install -m 0755 "$script" /usr/local/sbin/webnestdev-egress
  else
    sudo -n install -m 0755 "$script" /usr/local/sbin/webnestdev-egress || rc=$?
  fi
  if [ "$rc" -ne 0 ]; then
    log "egress: не удалось положить скрипт правил в /usr/local/sbin"; return 1
  fi
  # Имена сетей передаются юниту явно: после перезагрузки compose может быть ещё не поднят, и
  # скрипт не должен угадывать функции по суффиксу.
  local unit="[Unit]
Description=WebNestDev egress firewall for project containers
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=PREVIEW_NETWORK=${preview}
Environment=FUNCTIONS_DOCKER_NETWORK=${functions}
Environment=EGRESS_PROXY_PORT=${proxy_port}
ExecStart=/usr/local/sbin/webnestdev-egress apply
ExecStop=/usr/local/sbin/webnestdev-egress clear

[Install]
WantedBy=multi-user.target
"
  if [ "$(id -u)" = "0" ]; then
    printf '%s' "$unit" > /etc/systemd/system/webnestdev-egress.service || return 1
    systemctl daemon-reload || return 1
    # `enable --now` не перезапускает уже активный oneshot: старый набор правил остался бы
    # в ядре после установки нового скрипта. `restart` гарантированно выполняет clear+apply.
    systemctl enable webnestdev-egress.service || return 1
    systemctl restart webnestdev-egress.service || return 1
  else
    printf '%s' "$unit" | sudo -n tee /etc/systemd/system/webnestdev-egress.service >/dev/null || return 1
    sudo -n systemctl daemon-reload || return 1
    sudo -n systemctl enable webnestdev-egress.service || return 1
    sudo -n systemctl restart webnestdev-egress.service || return 1
  fi
  return 0
}

# Курл из контейнера сервера: короткий предел, пустой ответ — не ошибка скрипта, а вердикт.
egress_exec_code(){
  timeout 45 docker compose exec -T "$SERVICE" sh -c "$1" </dev/null 2>/dev/null || true
}

verify_egress(){
  local mode net image health allow deny direct viaproxy api
  mode=$(compose_env_value EGRESS_MODE 2>/dev/null || true)
  mode=${mode:-allowlist}
  health=$(egress_exec_code 'curl -s --max-time 3 http://127.0.0.1:${EGRESS_PROXY_HEALTH_PORT:-8790}/__health')
  case "$health" in
    *'"service":"egress-proxy"'*) log "egress: прокси жив, ${health}" ;;
    *) log "egress: прокси не отвечает на health (${health:-пусто}) — правила не применяю"; return 1 ;;
  esac
  # Собственный выход API: правила не должны задеть сам сервер, иначе отвалятся модель, S3 и GitHub.
  api=$(egress_exec_code 'curl -s -o /dev/null -w "%{http_code}" --noproxy "*" --max-time 20 https://registry.npmjs.org/')
  case "$api" in
    2*|3*) log "egress: сервер ходит наружу сам (registry.npmjs.org → $api)" ;;
    *) log "egress: СЕРВЕР ПОТЕРЯЛ ВЫХОД (registry.npmjs.org → ${api:-пусто}) — правила снимаю"; return 1 ;;
  esac
  # Установка через прокси: это ровно то, что делает npm install в контейнере проекта.
  allow=$(egress_exec_code 'curl -s -o /dev/null -w "%{http_code}" --max-time 30 -x http://127.0.0.1:${EGRESS_PROXY_PORT:-3128} https://registry.npmjs.org/')
  case "$allow" in
    2*|3*) log "egress: через прокси registry.npmjs.org отвечает ($allow) — установка пакетов работает" ;;
    *) log "egress: через прокси реестр не отвечает (${allow:-пусто}) — установка пакетов сломана, правила снимаю"; return 1 ;;
  esac
  # Посторонний домен: при allowlist обязан быть отказ (403 от прокси), при private-only — проход.
  deny=$(egress_exec_code 'curl -s -o /dev/null -w "%{http_code}" --max-time 15 -x http://127.0.0.1:${EGRESS_PROXY_PORT:-3128} http://example.com/')
  if [ "$mode" = "allowlist" ]; then
    case "$deny" in
      403) log "egress: посторонний домен отклонён прокси (example.com → 403)" ;;
      *) log "egress: allowlist не отклонил посторонний домен (example.com → ${deny:-пусто})" ;;
    esac
  else
    log "egress: режим $mode — посторонние публичные домены разрешены (example.com → ${deny:-пусто})"
  fi
  # Сеть предпросмотра: прокси должен быть виден из контейнера проекта по имени сервиса.
  net=$(egress_network)
  image=$(compose_env_value SANDBOX_IMAGE 2>/dev/null || true)
  image=${image:-node:26-bookworm}
  if [ -z "$net" ]; then
    log "egress: сеть предпросмотра не найдена — проверка из контейнера проекта пропущена"; return 0
  fi
  viaproxy=$(timeout 90 docker run --rm --network "$net" --pull=never "$image" sh -c 'curl -s -o /dev/null -w "%{http_code}" --max-time 30 -x http://webnestdev-server:${EGRESS_PROXY_PORT:-3128} https://registry.npmjs.org/' </dev/null 2>&1 || true)
  case "$viaproxy" in
    2*|3*) log "egress: контейнер проекта ставит пакеты через прокси ($viaproxy)" ;;
    *"manifest unknown"*|*"No such image"*|*"pull access"*)
      log "egress: образ $image не найден на хосте — проверка из контейнера проекта пропущена" ;;
    *) log "egress: КОНТЕЙНЕР ПРОЕКТА НЕ ДОХОДИТ ДО ПРОКСИ (${viaproxy:-пусто}) — установка пакетов сломана"; return 1 ;;
  esac
  # Обход: прямой сокет из того же контейнера, без прокси. Обязан не открыться.
  direct=$(timeout 90 docker run --rm --network "$net" --pull=never "$image" node -e 'const s=require("net").connect({host:"1.1.1.1",port:443});s.setTimeout(5000);s.on("connect",()=>{console.log("EGRESS=open");process.exit(0)});s.on("timeout",()=>{console.log("EGRESS=blocked");process.exit(0)});s.on("error",e=>{console.log("EGRESS=blocked:"+e.code);process.exit(0)})' </dev/null 2>&1 || true)
  case "$direct" in
    *EGRESS=open*) log "egress: ОБХОД ПРОКСИ ОТКРЫТ (1.1.1.1:443 соединяется напрямую) — правила не сработали"; return 2 ;;
    *EGRESS=blocked*) log "egress: обход закрыт (прямое соединение из контейнера проекта не открывается)" ;;
    *) log "egress: проверка обхода не дала ответа (${direct:-пусто}) — считаю неизвестной" ;;
  esac
  # Same-bridge трафик не виден DOCKER-USER без br_netfilter. Проверка публичного IP этого не
  # ловит, поэтому отдельно пробуем API по имени сервиса из той же preview-сети: старый
  # набор правил оставлял этот порт открытым.
  samebridge=$(timeout 90 docker run --rm --network "$net" --pull=never "$image" node -e 'const s=require("net").connect({host:"webnestdev-server",port:8787});s.setTimeout(3000);s.on("connect",()=>{console.log("SAME_BRIDGE=open");process.exit(0)});s.on("timeout",()=>{console.log("SAME_BRIDGE=blocked:timeout");process.exit(0)});s.on("error",e=>{console.log("SAME_BRIDGE=blocked:"+e.code);process.exit(0)})' </dev/null 2>&1 || true)
  case "$samebridge" in
    *SAME_BRIDGE=open*) log "egress: SAME-BRIDGE API ОТКРЫТ (preview достучался до webnestdev-server:8787) — правила не сработали"; return 2 ;;
    *SAME_BRIDGE=blocked*) log "egress: same-bridge API закрыт (preview не достучался до webnestdev-server:8787)" ;;
    *) log "egress: проверка same-bridge API не дала ответа (${samebridge:-пусто}) — считаю неизвестной"; return 2 ;;
  esac
  return 0
}

# Режимы: 0 — всё в порядке, 1 — прокси или установка сломаны, 2 — правила не закрывают обход.
apply_egress_firewall(){
  local mode enforce script rc=0 rules proxy_port
  # `egress` — тот же шаг для второй ноды: она обновляется своим скриптом (node2-sync.sh), и без
  # отдельного режима её правила ставились бы только вручную — то есть никогда.
  case "$MODE" in
    image|egress) ;;
    *)
      log "egress: правила Docker не применяю (режим $MODE, dry-run $DRY_RUN)"
      return 0
      ;;
  esac
  if [ "$DRY_RUN" = "1" ]; then
    log "egress: правила Docker не применяю (dry-run)"
    return 0
  fi
  # Сеть функций нужна и правилам, и контейнерам; создаём её идемпотентно перед установкой.
  # Делаем это после проверки dry-run, чтобы проверочный запуск ничего не менял на хосте.
  ensure_functions_network || log "egress: сеть функций не готова — вызовы функций могут не стартовать"
  mode=$(compose_env_value EGRESS_MODE 2>/dev/null || true)
  mode=${mode:-allowlist}
  enforce=$(compose_env_value EGRESS_ENFORCE 2>/dev/null || true)
  enforce=${enforce:-1}
  script=$(egress_firewall_script || true)
  if [ "$mode" = "off" ] || [ "$enforce" = "0" ]; then
    if [ -n "$script" ] && { [ "$(id -u)" = "0" ] || sudo -n true 2>/dev/null; }; then
      if [ "$(id -u)" = "0" ]; then sh "$script" clear >/dev/null 2>&1 || true; else sudo -n sh "$script" clear >/dev/null 2>&1 || true; fi
    fi
    log "egress: правила не применяются (EGRESS_MODE=$mode, EGRESS_ENFORCE=$enforce) — выход из сети предпросмотра открыт напрямую"
    return 0
  fi
  if [ -z "$script" ]; then
    log "egress: egress-firewall.sh не передан и не найден в $APP_DIR — правила не применены"; return 1
  fi
  if [ "$(id -u)" != "0" ] && ! sudo -n true 2>/dev/null; then
    log "egress: нет root и sudo -n недоступен — правила Docker не применены; подготовьте sudo без пароля для пользователя $(id -un)"
    return 1
  fi
  if ! install_egress_firewall_unit "$script"; then
    log "egress: юнит правил не установлен — правила не применены"; return 1
  fi
  proxy_port=$(compose_env_value EGRESS_PROXY_PORT 2>/dev/null || true)
  proxy_port=${proxy_port:-3128}
  if [ "$(id -u)" = "0" ]; then
    rules=$(iptables -S DOCKER-USER 2>/dev/null || true)
  else
    rules=$(sudo -n iptables -S DOCKER-USER 2>/dev/null || true)
  fi
  # Функциональная проверка прокси прошла бы и на старых правилах, которые разрешали всю
  # preview-подсеть. Явно проверяем, что в ядре именно новый набор: порт прокси и запрет
  # private-сети для функций. Иначе зелёная выкатка оставляла бы старую дыру.
  if ! printf '%s\n' "$rules" | grep -F -- "webnestdev-egress" | grep -F -- "--dport ${proxy_port}" >/dev/null ||
     ! printf '%s\n' "$rules" | grep -F -- "webnestdev-egress" | grep -F -- "-d 10.0.0.0/8" >/dev/null; then
    log "egress: новые правила не найдены в DOCKER-USER — старые правила не заменены"
    rc=2
  else
    log "egress: правила Docker применены (сеть предпросмотра $(egress_network))"
    verify_egress || rc=$?
  fi
  if [ "$rc" != "0" ]; then
    log "egress: проверка не прошла (код $rc) — снимаю правила и выключаю юнит, выкатка не принята"
    if [ "$(id -u)" = "0" ]; then
      systemctl disable --now webnestdev-egress.service >/dev/null 2>&1 || true
      sh "$script" clear >/dev/null 2>&1 || true
    else
      sudo -n systemctl disable --now webnestdev-egress.service >/dev/null 2>&1 || true
      sudo -n sh "$script" clear >/dev/null 2>&1 || true
    fi
    return "$rc"
  fi
  log "egress: фильтр исходящей сети проверен на живой системе"
  return 0
}

verify_sms(){
  local output verdict
  if [ "$SMS_CHECK" != "1" ]; then
    log "проверка SMS пропущена (SMS_CHECK=0)"
    return 0
  fi
  if [ "$MODE" = "source" ]; then
    log "режим source: переменные сервису задаёт systemd, поэтому проверку SMS пропускаю"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: проверка SMS пропущена"
    return 0
  fi
  # Ограничение по времени: проверка делает запрос в Yandex Cloud за свежим токеном, а выкатка
  # не должна ждать сеть.
  output=$(timeout 40 docker compose exec -T "$SERVICE" node server/dist/scripts/sms-check.js </dev/null 2>&1 || true)
  printf '%s\n' "$output" | sed 's/^/[deploy] /'
  verdict=$(printf '%s\n' "$output" | grep -o 'SMS-CHECK=[a-z-]*' | tail -1 | cut -d= -f2 || true)
  case "$verdict" in
    configured) log "SMS: провайдер настроен, ключ читается — отправка не проверялась (её проверяет --to <номер>)" ; return 0 ;;
    sent) log "SMS: сообщение ушло" ; return 0 ;;
    key-unreadable) log "SMS НЕ РАБОТАЕТ: ключ сервисного аккаунта не читается. Положите файл в каталог секретов ВМ (/var/lib/webnestdev/secrets) и укажите его в YANDEX_SA_KEY_FILE, либо вставьте ключ в YANDEX_SA_KEY (docs/PRODUCTION_DEPLOYMENT.md)" ; return 0 ;;
    test-mode) log "SMS: тестовый режим — код входа пишется в лог сервера, а не отправляется" ; return 0 ;;
    no-provider) log "SMS: провайдер не подключён" ; return 0 ;;
    *) log "состояние SMS не определилось — пропускаю" ; return 0 ;;
  esac
}

if [ ! -d "$APP_DIR" ]; then
  if [ "$MODE" = "prune" ] || [ "$MODE" = "disk" ] || [ "$MODE" = "housekeeping" ]; then
    log "каталог развёртывания не найден ($APP_DIR), но для этого режима он не нужен"
  else
    log "каталог развёртывания не найден: $APP_DIR"
    exit 2
  fi
fi

log "режим: $MODE$( [ "$DRY_RUN" = "1" ] && echo " (dry-run)" )"
case "$MODE" in
  prune|cleanup|disk) ;;
  # Правила egress читают режим из compose-конфига, поэтому нужен каталог с файлами.
  egress) cd "$APP_DIR" ;;
  token) log "режим token: синхронизирую RUNNER_TOKEN, сервис не перезапускаю"; cd "$APP_DIR" ;;
  pg-password) log "режим pg-password: записываю NODE2_PG_PASSWORD, сервис не перезапускаю"; cd "$APP_DIR" ;;
  repair) log "режим repair: чиню запущенный сервис, версию не меняю"; cd "$APP_DIR" ;;
  logs) log "режим logs: читаю логи контейнера в $APP_DIR"; cd "$APP_DIR" ;;
  *) log "деплой в $APP_DIR"; cd "$APP_DIR" ;;
esac
if [ -f "$COMPOSE_FILE" ]; then
  log "изменённые файлы в $APP_DIR: $(git status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
fi

case "$MODE" in
  image)
    if [ -z "$IMAGE_REF" ]; then
      log "для MODE=image нужен IMAGE_REF"
      exit 2
    fi
    if ! pull_image "$IMAGE_REF"; then
      # Уборка стоит после успешной выкатки (чтобы неудачный деплой оставлял образ для отката), но
      # из-за неё заполненный диск и был тупиком: слои образа (в нём Chromium — гигабайты) не
      # распаковываются с «no space left on device», pull падает, до уборки дело не доходит, и
      # каждая следующая выкатка падает так же — ВМ чинится только руками. Поэтому отказ на
      # скачивании лечится уборкой и повторной серией попыток; если и она не удалась, причина
      # почти наверняка другая, и сообщение о входе в GHCR остаётся.
      log "образ не скачался — убираю старые образы и кеш сборки, затем пробую ещё раз"
      prune_images
      if ! pull_image "$IMAGE_REF"; then
        log "образ не скачался и после уборки: все попытки исчерпаны. У приватного образа GHCR нужен однократный вход на этой ВМ:"
        log "  docker login ghcr.io -u <логин GitHub> -p <токен с правом read:packages>"
        exit 3
      fi
    fi
    # Compose берёт образ из WEBNESTDEV_IMAGE, а --no-build запрещает собирать на месте.
    export WEBNESTDEV_IMAGE="$IMAGE_REF"
    # Что работает до подмены — это то, куда можно вернуться, если новая версия не поднимется.
    PREVIOUS_IMAGE=$(running_image)
    [ -n "$PREVIOUS_IMAGE" ] && log "сейчас работает образ ${PREVIOUS_IMAGE}"
    # Сначала файл сервисов, потом перенос файлов проектов, и только потом запуск: контейнеры
    # поднимаются уже с правильным каталогом песочниц.
    install_compose || log "выкатываю на compose, который лежит на ВМ"
    install_compose_override || log "оставляю override, который лежит на ВМ"
    # Сниппет TLS — до Caddyfile: основной файл подключает его строкой `import`, и проверка
    # конфигурации без сниппета не пройдёт.
    install_preview_tls || log "оставляю сниппет TLS, который лежит на ВМ"
    ensure_host_tls_snippet || log "не удалось создать $HOST_TLS_FILE"
    # Сертификат — после сниппета: при успехе он сам переключает сниппет на wildcard, и
    # проверка Caddyfile ниже увидит итоговое состояние.
    install_wildcard_cert
    # Каталоги общего хранилища — до проверки Caddyfile и до подъёма контейнера.
    ensure_custom_domains_dir || log "custom domains: каталог конфигурации не готов"
    ensure_caddy_data_dir || log "caddy-data: общий каталог сертификатов не готов"
    # Конфигурация фронта — до запуска: Caddy читает её, поднимаясь вместе с сервисом.
    install_caddyfile || log "оставляю Caddyfile, который лежит на ВМ"
    # Ключи и .env — до запуска: compose читает .env при подъёме сервиса.
    apply_platform_env
    # Токен уже есть у локального runner; API должен получить то же значение.
    sync_runner_token
    # Установка gVisor — до подмены версии. Если SANDBOX_RUNTIME=runsc, а Docker не знает runtime,
    # deploy присылает установщик и запускает его через sudo -n. Ошибка здесь не должна оставить
    # новый сервер с неработающими контейнерами; старый стек при этом не переключается.
    ensure_runsc || { log "выкатка не принята: runtime runsc недоступен"; exit 3; }
    # Swap — страховка хоста — до `up -d`, как и slice: сервис стартует уже с включённым swap.
    install_swap || { log "выкатка не принята: swap не настроен"; exit 3; }
    # Общий cgroup-потолок песочниц — до `up -d`: сервер стартует с SANDBOX_CGROUP_PARENT, и без
    # slice ни одна команда не запустится. Ошибка здесь не должна переключать версию.
    install_sandbox_slice || { log "выкатка не принята: slice песочниц не установлен"; exit 3; }
    install_app_secrets
    install_functions_key_file
    migrate_sandboxes
    # Образ песочницы скачивается до запуска сервера: проверка монтирования на старте идёт с
    # `--pull=never`, и без образа /api/health показывал бы «image» до следующего перезапуска.
    ensure_sandbox_image
    ensure_functions_network || { log "выкатка не принята: сеть функций не создана"; exit 3; }
    # Предел логов Docker для песочниц и предпросмотров — до `up -d`: новые контейнеры должны
    # создаваться уже с ним. Перезапуск демона здесь же, поэтому делается только при изменении
    # конфигурации; старые контейнеры всё равно пересоздаются этой выкаткой.
    ensure_docker_log_limits || { log "выкатка не принята: Docker не поднялся после перезапуска"; exit 3; }
    run docker compose "${COMPOSE_FILES[@]}" up -d --no-build "${COMPOSE_NO_DEPS[@]}" $(services_to_start)
    ensure_services_on_image "$IMAGE_REF" || log "выкатка: сервис остался не на $IMAGE_REF — проверьте docker compose ps"
    stop_legacy_postgres
    reload_caddy
    install_caddy_reload_timer
    install_sandbox_ownership
    install_storage_guard
    # Runner переводится на новую сборку после проверки версии (ниже): упавшая выкатка не
    # должна оставить runner на образе, который сервис не принял.
    ;;
  source)
    log "обновляю репозиторий до origin/$GIT_BRANCH"
    run git fetch --prune origin
    run git checkout "$GIT_BRANCH"
    # Только fast-forward: локальные правки на ВМ не должны молча исчезнуть.
    run git pull --ff-only origin "$GIT_BRANCH"
    log "ставлю зависимости и собираю фронтенд с сервером"
    run npm ci
    run npm run build
    # В режиме source Caddyfile лежит в самом чекауте, но если фронт запускают иначе, файла может
    # и не быть: тогда проверяется и ставится тот, что пришёл вместе со скриптом.
    ensure_custom_domains_dir || log "custom domains: каталог конфигурации не готов"
    ensure_caddy_data_dir || log "caddy-data: общий каталог сертификатов не готов"
    install_caddyfile || true
    ensure_host_tls_snippet || log "не удалось создать $HOST_TLS_FILE"
    apply_platform_env
    install_app_secrets
    install_functions_key_file
    ensure_sandbox_image
    ensure_functions_network || { log "выкатка не принята: сеть функций не создана"; exit 3; }
    ensure_docker_log_limits || log "выкатка: предел логов Docker не применён"
    log "перезапускаю сервис systemd: $SYSTEMD_UNIT"
    run sudo systemctl restart "$SYSTEMD_UNIT"
    # Фронт с сертификатами — контейнер, а не systemd-юнит: в этом режиме его поднимает та же
    # команда, что и в image-режиме, и только если файл сервисов его описывает.
    if docker compose "${COMPOSE_FILES[@]}" config --services 2>/dev/null | grep -qx "$CADDY_SERVICE"; then
      run docker compose "${COMPOSE_FILES[@]}" up -d --no-build "${COMPOSE_NO_DEPS[@]}" "$CADDY_SERVICE"
      reload_caddy
      install_caddy_reload_timer
    install_sandbox_ownership
    install_storage_guard
    fi
    ;;
  repair)
    # Ремонт — не выкатка: ни образа, ни исходников здесь не появляется. Лечится хост, на котором
    # версия уже правильная, а сервис не отвечает (забитый диск, контейнер в цикле перезапусков,
    # разъехавшийся после ручных правок compose). Поэтому сначала уборка — она же освобождает
    # место для пересоздания, — и только потом подъём.
    #
    # Версия берётся из .env (WEBNESTDEV_IMAGE, его пишет pin_image), а не назначается: ремонт не
    # должен подменять сборку, иначе «починили» означало бы «выкатили неизвестно что».
    if [ -z "$IMAGE_REF" ]; then
      IMAGE_REF=$(grep -m1 '^WEBNESTDEV_IMAGE=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
    fi
    log "ремонт: версия остаётся ${IMAGE_REF:-той, что записана в compose}, пересоздаю контейнеры"
    PRUNE_PROTECT_IMAGE="$IMAGE_REF" prune_images
    unset PRUNE_PROTECT_IMAGE
    [ -n "$IMAGE_REF" ] && export WEBNESTDEV_IMAGE="$IMAGE_REF"
    ensure_custom_domains_dir || log "custom domains: каталог конфигурации не готов"
    ensure_caddy_data_dir || log "caddy-data: общий каталог сертификатов не готов"
    ensure_host_tls_snippet || log "не удалось создать $HOST_TLS_FILE"
    ensure_sandbox_image
    # --force-recreate, а не простой up: контейнер мог зависнуть в перезапусках, и тогда compose
    # счёл бы его «уже поднятым» и не тронул. Конфигурацию берём ту, что лежит на ВМ: ремонт не
    # приносит новых файлов.
    ensure_functions_network || log "ремонт: сеть функций не создана — вызовы функций могут не стартовать"
    # Swap и slice могли исчезнуть вместе с ручной правкой хоста: без swap OOM killer ядра
    # выбирает жертву по всей машине, без slice сервер с SANDBOX_CGROUP_PARENT не запустит ни
    # одной команды. Ремонт ставит и то, и другое заново.
    install_swap || { log "ремонт: swap не настроен"; exit 3; }
    install_sandbox_slice || { log "ремонт: slice песочниц не установлен"; exit 3; }
    ensure_docker_log_limits || log "ремонт: предел логов Docker не применён"
    run docker compose "${COMPOSE_FILES[@]}" up -d --no-build --force-recreate "${COMPOSE_NO_DEPS[@]}" $(services_to_start)
    stop_legacy_postgres
    update_runner_version
    install_caddy_reload_timer
    install_sandbox_ownership
    install_storage_guard
    ;;
  housekeeping)
    log "режим housekeeping: ротация логов, сервис не перезапускаю"
    housekeeping
    exit 0
    ;;
  egress)
    log "режим egress: правила фильтра исходящей сети, сервис не перезапускаю"
    apply_egress_firewall || { log "egress: правила не применены — выкатка не принята"; exit 6; }
    exit 0
    ;;
  logs)
    log "режим logs: показываю логи контейнера, сервис не перезапускаю"
    dump_container_logs || exit 1
    dump_container_logs docker-broker || true
    exit 0
    ;;
  cleanup)
    log "режим cleanup: обнуляю логи контейнеров, сервис не перезапускаю"
    cleanup_logs
    log "уборка логов завершена"
    exit 0
    ;;
  token)
    log "режим token: синхронизирую RUNNER_TOKEN, сервис не перезапускаю"
    sync_runner_token
    exit 0
    ;;
  pg-password)
    if [ -z "$PG_PASSWORD_FILE" ] || [ ! -s "$PG_PASSWORD_FILE" ]; then
      log "pg-password: PG_PASSWORD_FILE не задан или пуст — NODE2_PG_PASSWORD не записан"
      exit 2
    fi
    pg_password=$(tr -d '\r\n' < "$PG_PASSWORD_FILE")
    if [ -z "$pg_password" ]; then
      log "pg-password: значение пустое — NODE2_PG_PASSWORD не записан"
      exit 2
    fi
    if set_env_value NODE2_PG_PASSWORD "$pg_password" "$ENV_FILE"; then
      log "NODE2_PG_PASSWORD уже совпадает с значением из PG_PASSWORD_FILE"
    elif [ "$?" = "2" ]; then
      log "NODE2_PG_PASSWORD записан из PG_PASSWORD_FILE"
    else
      log "NODE2_PG_PASSWORD не удалось записать в $ENV_FILE"
      rm -f "$PG_PASSWORD_FILE"
      exit 1
    fi
    rm -f "$PG_PASSWORD_FILE"
    exit 0
    ;;
  cert)
    log "режим cert: только wildcard-сертификат превью, версию не меняю"
    # Сниппет — до выпуска: при успехе скрипт сертификата сам перепишет его на статический,
    # а если сертификата ещё нет, превью остаются на выдаче по одному имени.
    install_preview_tls || log "оставляю сниппет TLS, который лежит на ВМ"
    install_wildcard_cert
    reload_caddy
    exit 0
    ;;
  prune)
    log "режим prune: только уборка образов, сервис не трогаю"
    prune_images
    log "уборка завершена"
    exit 0
    ;;
  disk)
    log "режим disk: показываю, чем занят диск, сервис не трогаю"
    cd "$APP_DIR" 2>/dev/null || true
    disk_report
    exit 0
    ;;
  *)
    log "неизвестный MODE=$MODE (ожидается image, source, cert, token, pg-password, repair, logs, cleanup, prune, disk или housekeeping)"
    exit 2
    ;;
esac

# Сервис не поднялся: раньше это просто роняло скрипт, и на ВМ оставался (или висел
# перезапусками) новый образ. В режиме image есть куда вернуться — возвращаемся и говорим об этом.
if ! wait_for_health; then
  if [ "$MODE" = "image" ] && [ "$DRY_RUN" != "1" ]; then
    log "новая версия не поднялась — откатываюсь на предыдущую"
    rollback "$PREVIOUS_IMAGE" || true
  fi
  log "выкатка не принята: сервис не отвечает на $HEALTH_URL"
  exit 1
fi
# «Готов» ещё не значит «та версия»: контейнер мог остаться на прежнем образе, а сам сервис —
# на прежней сборке. Такая выкатка не считается успешной, иначе расхождение обнаруживается
# уже в браузере, как «на сайте снова старая версия».
if [ "$MODE" = "image" ] && [ "$DRY_RUN" != "1" ]; then
  if ! verify_version "$(image_sha "$IMAGE_REF")"; then
    log "выкатка не подтвердилась: новая версия не стала рабочей"
    rollback "$PREVIOUS_IMAGE" || true
    exit 5
  fi
  # Подтверждённая версия закрепляется в .env: перезагрузка ВМ не должна поднимать другой образ.
  pin_image "$IMAGE_REF"
  # Только теперь: сервис подтвердил сборку, значит runner можно переводить на неё же.
  update_runner_version
  housekeeping
fi
# В ремонте версия не меняется, откатываться не на что — но если после пересоздания сервис
# отвечает не закреплённой сборкой, это единственный след, и молчать о нём нельзя.
if [ "$MODE" = "repair" ] && [ "$DRY_RUN" != "1" ]; then
  verify_version "$(image_sha "$IMAGE_REF")" || log "ремонт: сервис поднялся, но не на закреплённой сборке — проверьте WEBNESTDEV_IMAGE в $ENV_FILE"
fi
# Docker внутри сервера — до проверки песочницы: она сама спрашивает контейнер, и без docker её
# «docker недоступен» не отличалось бы от «не смонтирован сокет» (см. verify_docker).
verify_docker
# Рантайм: если SANDBOX_RUNTIME=runsc, Docker должен знать это имя. Проверка не запускает
# контейнер и не отменяет выкатку: причина видна в логе до первого запроса агента.
if ! verify_sandbox_runtime; then
  log "выкатка не принята: gVisor не подтверждён"
  exit 3
fi
# Процесс сервера не root — второй критерий этапа 2.2; проверяется по PID 1, а не по exec.
verify_server_user
# Расхождение путей песочницы — не справка, а сломанная выкатка: агент пишет файлы, которых
# не видит терминал. Такой деплой не считается успешным.
if ! verify_sandbox; then
  log "выкатка не принята: песочница и контейнеры видят разные каталоги"
  exit 4
fi
# Панель, которую увидит браузер: тот же класс ошибки, что и белый экран предпросмотра, только
# про версию сборки («после выкатки показывается старое»). Вердикт печатается в лог выкатки.
verify_panel "$(image_sha "$IMAGE_REF")"
# Сеть предпросмотра: печатается в лог выкатки, потому что «предпросмотр запущен, а в панели
# белый экран» — это ровно про неё, и ответ на это должен быть в Actions, а не на ВМ (см. verify_preview).
verify_preview
# Дверь отдельным процессом (пункт 6.1): печатается её health с лимитами и занятыми соединениями.
verify_preview_door
# Фильтр исходящей сети (пункт 5.1): правила Docker, закрывающие обход прокси, и проверка на живой
# системе — установка пакетов через прокси, отказ постороннему домену, закрытый прямой сокет.
apply_egress_firewall || { log "egress: фильтр не применён — выкатка не принята"; exit 6; }
# Вход по номеру: печатается в лог выкатки, чтобы «SMS не приходят» читалось из Actions, а не
# выяснялось из .env на ВМ. Отказ здесь не отменяет выкатку (см. verify_sms).
verify_sms
# Логи контейнера после выкатки — в лог Actions, а не только на ВМ: строка `[web] … ключ есть` и
# ошибка старта сервера должны читаться там же, где вердикт выкатки. Хвост короткий, значения
# секретов вырезаются (mask_secrets). Отказ чтения выкатку не отменяет и не роняет.
if [ "$MODE" = "image" ] && [ "$DRY_RUN" != "1" ]; then
  dump_container_logs || true
  # Лог брокера рядом с сервером: отказ политики и ошибки пересылки видны только здесь, а без
  # них «предпросмотр не поднялся» снова требует захода на ВМ.
  dump_container_logs docker-broker || true
fi
log "деплой завершён, живая сборка: $(live_build)"
# Уборка после успешной выкатки, а не до неё: если сервис не поднялся, предыдущий образ
# остаётся на месте и можно сразу откатиться на него без сборки. Работающий образ защищён и
# здесь: иначе `DRY_RUN=1` обещал бы удалить версию, которую сам же только что поднял.
PRUNE_PROTECT_IMAGE="$IMAGE_REF" prune_images
# Состав диска — в лог выкатки: вопрос «почему Docker занимает 20 ГБ» должен читаться в Actions,
# а не выясняться заходом на ВМ, где интерактивного терминала нет.
if [ "$MODE" = "image" ] && [ "$DRY_RUN" != "1" ]; then
  log_docker_space
  # Полный разбор раздела — в том же логе, а не только по заходу на ВМ, где нет терминала.
  log_disk_breakdown
fi
