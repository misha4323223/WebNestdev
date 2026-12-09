#!/usr/bin/env bash
#
# Выкатка на третью ноду из первой.
#
# node-3 — обычная рабочая нода (API + Caddy + runner), но не вторая база и не HA-контроллер:
# базу она только читает через HAProxy node-1, Gluster монтирует как клиент. Поэтому здесь
# нет ничего про PostgreSQL, PKI и switchover — только то, без чего нода начнёт отдавать
# старую сборку после первой же выкатки.
#
# Запускается НА node-1 (как node2-sync.sh):
#   IMAGE_REF=ghcr.io/…:sha-… bash deploy/scripts/node3-sync.sh
#
# Переменные:
#   IMAGE_REF=ghcr.io/…        выкатываемый образ (обязателен)
#   APP_DIR=~/webnestdev/src   каталог развёртывания на этой ВМ
#   NODE3_HOST=10.0.0.6        приватный адрес третьей ноды
#   NODE3_USER=ubuntu
#   NODE3_SSH_KEY=~/.ssh/node3_key
#   NODE3_APP_DIR=/home/ubuntu/webnestdev/src
#   NODE3_ENV_FILES="runtime.env node3.env"
#   NODE3_SERVICES="webnestdev-server docker-broker caddy"
#   NODE3_RUNNER=node3-runner
#   NODE3_HEALTH_URL=http://127.0.0.1:8787/api/ready
#   NODE3_ALLOW_ABSENT=1       недоступная node-3 — пропуск с предупреждением, а не ошибка
#   WITNESS_SYNC=0             не трогать арбитр кворума на node-3
#   SANDBOX_SLICE_MEMORY_MB=2048  общий потолок контейнеров песочниц (webnestdev-sandbox.slice)
#   COMPOSE_SRC/CADDY_SRC/PREVIEW_TLS_SRC/OVERRIDE_SRC/HA_SRC
#                              брать файлы из чекаута сборки, а не из APP_DIR на node-1:
#                              тот может быть старше образа
#   DRY_RUN=1
set -euo pipefail

IMAGE_REF="${IMAGE_REF:-}"
APP_DIR="${APP_DIR:-$HOME/webnestdev/src}"
NODE3_HOST="${NODE3_HOST:-10.0.0.6}"
NODE3_USER="${NODE3_USER:-ubuntu}"
NODE3_SSH_KEY="${NODE3_SSH_KEY:-$HOME/.ssh/node3_key}"
NODE3_APP_DIR="${NODE3_APP_DIR:-/home/ubuntu/webnestdev/src}"
NODE3_ENV_FILES="${NODE3_ENV_FILES:-runtime.env node3.env}"
NODE3_SERVICES="${NODE3_SERVICES:-webnestdev-server docker-broker caddy}"
NODE3_RUNNER="${NODE3_RUNNER:-node3-runner}"
NODE3_HEALTH_URL="${NODE3_HEALTH_URL:-http://127.0.0.1:8787/api/ready}"
NODE3_ALLOW_ABSENT="${NODE3_ALLOW_ABSENT:-0}"
WITNESS_SYNC="${WITNESS_SYNC:-1}"
COMPOSE_SRC="${COMPOSE_SRC:-}"
CADDY_SRC="${CADDY_SRC:-}"
PREVIEW_TLS_SRC="${PREVIEW_TLS_SRC:-}"
OVERRIDE_SRC="${OVERRIDE_SRC:-}"
HA_SRC="${HA_SRC:-}"
DRY_RUN="${DRY_RUN:-0}"

log(){ printf '[node3] %s\n' "$*"; }
run(){ if [ "$DRY_RUN" = "1" ]; then log "dry-run: $*"; else "$@"; fi; }

[ -n "$IMAGE_REF" ] || { log "IMAGE_REF не задан"; exit 2; }
printf '%s' "$IMAGE_REF" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._/-]*:[A-Za-z0-9._-]+$' || {
  log "недопустимый тег образа: $IMAGE_REF"; exit 2; }
[ -f "$NODE3_SSH_KEY" ] || { log "нет ключа $NODE3_SSH_KEY"; exit 2; }

# Ключ node-3 закреплён в known_hosts заранее, как у основного деплоя: `accept-new`
# оставлял бы окно, в котором первый же контакт мог подменить хост и получить env-файлы.
# Если ключа нет или он изменился, ssh падает — это правильное поведение, а не пропуск.
ssh_opts=(-i "$NODE3_SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10
  -o ServerAliveInterval=30 -o ServerAliveCountMax=30)
# Вложенный ssh не должен читать stdin: скрипт может прийти по `ssh node-1 "bash -s" < …`.
ssh3(){ ssh "${ssh_opts[@]}" "$NODE3_USER@$NODE3_HOST" "$@" < /dev/null; }
ssh3_stdin(){ ssh "${ssh_opts[@]}" "$NODE3_USER@$NODE3_HOST" "$@"; }

# node-3 — ёмкость и арбитр, а не часть HA-контура базы: её выключение по стоимости не
# должно валить выкатку. Осознанное исключение — NODE3_ALLOW_ABSENT=1 в workflow.
if [ "$DRY_RUN" != "1" ]; then
  if ! ssh_error=$(ssh3 true 2>&1); then
    case "$ssh_error" in
      *"Host key verification failed"*|*"REMOTE HOST IDENTIFICATION HAS CHANGED"*)
        # Выключенная нода и подменённый ключ для NODE3_ALLOW_ABSENT выглядят одинаково.
        # Ключ — это отказ безопасности: пропускать его нельзя, иначе выкатка зелёная,
        # а секреты уже ушли не туда.
        log "ключ node-3 не совпадает с ~/.ssh/known_hosts — проверьте ключ и повторите выкатку"
        exit 1
        ;;
    esac
    if [ "$NODE3_ALLOW_ABSENT" = "1" ]; then
      log "node-3 ($NODE3_USER@$NODE3_HOST) недоступна (выключена?) — выкатку пропускаю"
      exit 0
    fi
    log "node-3 ($NODE3_USER@$NODE3_HOST) недоступна по SSH"; exit 1
  fi
fi
log "выкатываю $IMAGE_REF на node-3 ($NODE3_HOST)"

sync_file(){
  local name="$1" src="${2:-$APP_DIR/$1}" secret="${3:-0}"
  [ -f "$src" ] || { log "$name нет на этой ВМ — оставляю версию node-3"; return 0; }
  local local_sum remote_sum
  local_sum=$(sha256sum "$src" | cut -d' ' -f1)
  remote_sum=$(ssh3 "sha256sum '$NODE3_APP_DIR/$name' 2>/dev/null | cut -d' ' -f1" || true)
  if [ "$local_sum" = "$remote_sum" ]; then
    # Права чинятся и тогда, когда содержимое не менялось: файл мог приехать с 644.
    if [ "$secret" = "1" ]; then
      run ssh3 "chmod 600 '$NODE3_APP_DIR/$name' 2>/dev/null || true"
    fi
    return 0
  fi
  log "обновляю $name на node-3"
  if [ "$secret" = "1" ]; then
    # umask 077 — файл создаётся сразу с 600, а не открывается на время записи всем.
    run ssh3_stdin "umask 077; cat > '$NODE3_APP_DIR/$name'" < "$src"
    run ssh3 "chmod 600 '$NODE3_APP_DIR/$name'"
  else
    run ssh3_stdin "cat > '$NODE3_APP_DIR/$name'" < "$src"
  fi
}

# node-3, как и node-2, запускает compose с `--env-file runtime.env --env-file node3.env`.
# `.env` ей не нужен: это лишняя копия платформенных секретов на ещё одной ВМ. Если файл
# остался от первой настройки, удаляем его; compose от этого не меняется.
remove_unused_dotenv(){
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: удалил бы неиспользуемый .env на node-3"
    return 0
  fi
  # Если .env явно добавили в NODE3_ENV_FILES, его использует compose: не трогаем.
  case " $NODE3_ENV_FILES " in
    *" .env "*) log ".env указан в NODE3_ENV_FILES — оставляю его"; return 0 ;;
  esac
  if ssh3 "test -f '$NODE3_APP_DIR/.env'"; then
    log "удаляю неиспользуемый .env на node-3 (compose читает runtime.env и node3.env)"
    ssh3 "rm -f '$NODE3_APP_DIR/.env'" || { log "не удалось удалить .env на node-3"; exit 1; }
  fi
}

# node3.env создаётся на самой ноде и не приезжает из node-1, поэтому sync_file его не
# трогает. Права 600 нужны всем env-файлам: в них пароли базы, токены и ключи сервисов.
harden_env_files(){
  if [ "$DRY_RUN" = "1" ]; then return 0; fi
  local file
  for file in $NODE3_ENV_FILES; do
    ssh3 "test -f '$NODE3_APP_DIR/$file' && chmod 600 '$NODE3_APP_DIR/$file'" \
      || log "не удалось выставить 600 на $file"
  done
}

#
# Override третьей ноды выводится из override второй, а не живёт отдельной копией: две копии
# одного большого файла расходятся молча. Отличия ровно перечислены ниже и проверяются:
# адрес и id узла, куда ходить в базу и client-db (primary — node-1), и список соседей.
#
render_override(){
  local src="${OVERRIDE_SRC:-$APP_DIR/deploy/node2/docker-compose.override.yml}" out
  [ -f "$src" ] || src="$(dirname "$0")/../node2/docker-compose.override.yml"
  [ -f "$src" ] || { log "нет deploy/node2/docker-compose.override.yml — override node-3 не собран"; return 1; }
  out=$(mktemp)
  sed -e 's/10\.0\.0\.5/10.0.0.6/g' -e 's/node-2/node-3/g' "$src" > "$out"
  sed -i 's/host\.docker\.internal:10\.0\.0\.6/host.docker.internal:10.0.0.4/' "$out"
  sed -i "s|WEBNESTDEV_REMOTE_NODES: .*|WEBNESTDEV_REMOTE_NODES: '[{\"id\":\"node-1\",\"address\":\"10.0.0.4:8790\"},{\"id\":\"node-2\",\"address\":\"10.0.0.5:8790\"}]'|" "$out"
  sed -i 's|CLIENT_DB_PUBLIC_HOST: ${CLIENT_DB_PUBLIC_HOST:-10\.0\.0\.6}|CLIENT_DB_PUBLIC_HOST: ${CLIENT_DB_PUBLIC_HOST:-10.0.0.4}|' "$out"
  sed -i 's|CLIENT_DB_SSL: ${CLIENT_DB_SSL:-0}|CLIENT_DB_SSL: ${CLIENT_DB_SSL:-1}|' "$out"
  grep -q 'WEBNESTDEV_NODE_ID: node-3' "$out" || { log "override: id узла не node-3"; rm -f "$out"; return 1; }
  grep -q 'host.docker.internal:10.0.0.4' "$out" || { log "override: нет маршрута в базу node-1"; rm -f "$out"; return 1; }
  sync_file docker-compose.override.yml "$out"
  rm -f "$out"
}

#
# Арбитр кворума живёт в deploy/ha, а не в образе приложения, поэтому выкатка образа его не
# обновляет. Ставим тем же installer'ом, что и вручную: одна точка правды об установке.
#
sync_witness(){
  [ "$WITNESS_SYNC" = "1" ] || return 0
  local src="${HA_SRC:-$APP_DIR/deploy/ha}" file local_sum remote_sum
  for file in witness_server.py webnestdev-witness.service install-witness.sh; do
    [ -f "$src/$file" ] || { log "нет $src/$file — арбитр не обновлён"; return 0; }
  done
  local_sum=$(cat "$src/witness_server.py" "$src/webnestdev-witness.service" | sha256sum | cut -d' ' -f1)
  remote_sum=$(ssh3 "cat /opt/webnestdev-ha/witness_server.py /etc/systemd/system/webnestdev-witness.service 2>/dev/null | sha256sum | cut -d' ' -f1" || true)
  if [ "$local_sum" = "$remote_sum" ] && ssh3 "systemctl is-enabled webnestdev-witness.service >/dev/null 2>&1"; then
    return 0
  fi
  log "обновляю арбитр кворума на node-3"
  run ssh3 "rm -rf /tmp/webnestdev-witness && mkdir -p /tmp/webnestdev-witness"
  run ssh3_stdin "cat > /tmp/webnestdev-witness/witness_server.py" < "$src/witness_server.py"
  run ssh3_stdin "cat > /tmp/webnestdev-witness/webnestdev-witness.service" < "$src/webnestdev-witness.service"
  run ssh3_stdin "cat > /tmp/webnestdev-witness/install-witness.sh" < "$src/install-witness.sh"
  run ssh3 "sudo -n bash /tmp/webnestdev-witness/install-witness.sh" \
    || { log "арбитр на node-3 не установился — проверьте systemctl status webnestdev-witness"; exit 1; }
  run ssh3 "rm -rf /tmp/webnestdev-witness"
}

#
# Владелец проектных каталогов и временных каталогов секретов. node-3 запускает API, брокер и
# runner, то есть предпросмотр и команды проекта исполняются и на ней. Установка жила только в
# vm-deploy (node-1), поэтому на третьей ноде таймер мог отсутствовать или быть старым — и
# тогда именно здесь шли `EACCES` на `.secret-runtime*` и `EPERM` на node_modules, хотя нода
# принята выкаткой. Ставим тот же installer, что и на первых двух.
sync_sandbox_ownership(){
  local src="${HA_SRC:-$APP_DIR/deploy/ha}" file local_sum remote_sum
  for file in sandbox-ownership.sh webnestdev-sandbox-ownership.service webnestdev-sandbox-ownership.timer install-sandbox-ownership.sh; do
    [ -f "$src/$file" ] || { log "нет $src/$file — владелец каталогов на node-3 не обновлён"; return 0; }
  done
  local_sum=$(cat "$src/sandbox-ownership.sh" "$src/webnestdev-sandbox-ownership.service" "$src/webnestdev-sandbox-ownership.timer" | sha256sum | cut -d' ' -f1)
  remote_sum=$(ssh3 "cat /usr/local/sbin/webnestdev-sandbox-ownership /etc/systemd/system/webnestdev-sandbox-ownership.service /etc/systemd/system/webnestdev-sandbox-ownership.timer 2>/dev/null | sha256sum" | cut -d' ' -f1 || true)
  if [ "$local_sum" = "$remote_sum" ] && ssh3 "systemctl is-active --quiet webnestdev-sandbox-ownership.timer"; then
    return 0
  fi
  log "обновляю нормализатор владельца каталогов на node-3"
  run ssh3 "rm -rf /tmp/webnestdev-ownership && mkdir -p /tmp/webnestdev-ownership"
  for file in sandbox-ownership.sh webnestdev-sandbox-ownership.service webnestdev-sandbox-ownership.timer install-sandbox-ownership.sh; do
    run ssh3_stdin "cat > /tmp/webnestdev-ownership/$file" < "$src/$file"
  done
  run ssh3 "sudo -n bash /tmp/webnestdev-ownership/install-sandbox-ownership.sh" \
    || { log "владелец каталогов на node-3 не установился — проверьте systemctl status webnestdev-sandbox-ownership.timer"; exit 1; }
  run ssh3 "rm -rf /tmp/webnestdev-ownership"
}

#
# Перемонтирование общих Gluster-томов. Установка жила только в install-node1/node2/arm и в
# ручном запуске install-storage-guard.sh, поэтому на node-3 таймера могло не быть вовсе. Это
# опаснее, чем EACCES: брокер и API считают путь предпросмотра общим, а при отвалившемся FUSE
# тот же путь оказывается локальным каталогом. Предпросмотр тогда пишет на диск ноды, и его не
# видит ни одна другая нода. Ставим тот же installer, что и на первых двух.
#
# install-storage-guard.sh вызывает install-sandbox-ownership.sh из своего каталога ($SRC),
# поэтому кладём рядом файлы обоих установщиков, иначе второй шаг упадёт на отсутствии файла.
sync_storage_guard(){
  local src="${HA_SRC:-$APP_DIR/deploy/ha}" file local_sum remote_sum
  local files="storage-ensure.sh webnestdev-storage.service webnestdev-storage.timer install-storage-guard.sh sandbox-ownership.sh webnestdev-sandbox-ownership.service webnestdev-sandbox-ownership.timer install-sandbox-ownership.sh"
  for file in $files; do
    [ -f "$src/$file" ] || { log "нет $src/$file — storage-guard на node-3 не обновлён"; return 0; }
  done
  local_sum=$(cat "$src/storage-ensure.sh" "$src/webnestdev-storage.service" "$src/webnestdev-storage.timer" | sha256sum | cut -d' ' -f1)
  remote_sum=$(ssh3 "cat /usr/local/sbin/webnestdev-storage-ensure /etc/systemd/system/webnestdev-storage.service /etc/systemd/system/webnestdev-storage.timer 2>/dev/null | sha256sum" | cut -d' ' -f1 || true)
  if [ "$local_sum" = "$remote_sum" ] && ssh3 "systemctl is-active --quiet webnestdev-storage.timer"; then
    return 0
  fi
  log "обновляю storage-guard на node-3 (перемонтирование Gluster)"
  run ssh3 "rm -rf /tmp/webnestdev-storage && mkdir -p /tmp/webnestdev-storage"
  for file in $files; do
    run ssh3_stdin "cat > /tmp/webnestdev-storage/$file" < "$src/$file"
  done
  # API-контейнер называется одинаково на всех нодах, runner — свой у каждой.
  run ssh3 "sudo -n env RUNNER_CONTAINER='$NODE3_RUNNER' bash /tmp/webnestdev-storage/install-storage-guard.sh" \
    || { log "storage-guard на node-3 не установился — проверьте systemctl status webnestdev-storage.timer"; exit 1; }
  run ssh3 "rm -rf /tmp/webnestdev-storage"
}

#
# Общий потолок памяти контейнеров песочниц. Override node-3 (выведенный из override node-2)
# уже передаёт контейнерам SANDBOX_CGROUP_PARENT=webnestdev-sandbox.slice, но сам юнит ставит
# только vm-deploy (node-1) и node2-sync (node-2) — при выкатке на третью ноду его не было, и
# cgroup создавался без MemoryMax. Тогда при упоре в память ядро выбирает жертву по всей
# машине, вплоть до API и арбитра кворума. Ставим тот же юнит, что у первых двух.
install_sandbox_slice_node3(){
  local slice="webnestdev-sandbox.slice"
  local limit_mb="${SANDBOX_SLICE_MEMORY_MB:-2048}"
  case "$limit_mb" in
    ""|*[!0-9]*|0) log "slice: неверный SANDBOX_SLICE_MEMORY_MB=$limit_mb"; return 1 ;;
  esac
  if [ "$limit_mb" -lt 256 ] || [ "$limit_mb" -gt 16384 ]; then
    log "slice: SANDBOX_SLICE_MEMORY_MB=$limit_mb вне разумных пределов (256..16384)"; return 1
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: slice на node-3 (MemoryMax=${limit_mb}M, MemorySwapMax=0)"; return 0
  fi
  local applied
  applied=$(ssh3 "sudo -n systemctl show -p MemoryMax --value '$slice' 2>/dev/null" || true)
  if [ "$applied" = "$((limit_mb * 1024 * 1024))" ]; then
    log "slice на node-3 уже с MemoryMax=${limit_mb}M"
    return 0
  fi
  log "ставлю $slice на node-3 (MemoryMax=${limit_mb}M, MemorySwapMax=0)"
  printf '[Unit]\nDescription=Memory ceiling for WebNestDev sandbox containers\nBefore=slices.target\n\n[Slice]\nMemoryAccounting=yes\nMemoryMax=%sM\nMemorySwapMax=0\n' "$limit_mb" \
    | ssh3_stdin "sudo -n tee '/etc/systemd/system/$slice' >/dev/null" || return 1
  ssh3 "sudo -n systemctl daemon-reload" || return 1
  applied=$(ssh3 "sudo -n systemctl show -p MemoryMax --value '$slice' 2>/dev/null" || true)
  if [ "$applied" != "$((limit_mb * 1024 * 1024))" ]; then
    log "slice: $slice не применил MemoryMax=${limit_mb}M (получено: ${applied:-пусто})"; return 1
  fi
  return 0
}

sync_file docker-compose.yml "${COMPOSE_SRC:-$APP_DIR/docker-compose.yml}"
sync_file Caddyfile "${CADDY_SRC:-$APP_DIR/Caddyfile}"
sync_file preview-tls.caddy "${PREVIEW_TLS_SRC:-$APP_DIR/preview-tls.caddy}"
sync_file host-tls.caddy
sync_file runtime.env "$APP_DIR/runtime.env" 1
remove_unused_dotenv
render_override || exit 1
sync_witness

if ssh3 "test -f '$NODE3_APP_DIR/certs/host/fullchain.pem'"; then
  log "origin-сертификат на node-3 уже есть"
else
  log "переношу origin-сертификат (без него Caddy не поднимется)"
  ssh3 "mkdir -p '$NODE3_APP_DIR/certs/host'"
  for file in fullchain.pem key.pem; do
    [ -f "$APP_DIR/certs/host/$file" ] || { log "нет $APP_DIR/certs/host/$file"; exit 1; }
    run ssh3_stdin "cat > '$NODE3_APP_DIR/certs/host/$file'" < "$APP_DIR/certs/host/$file"
  done
  run ssh3 "chmod 600 '$NODE3_APP_DIR/certs/host/key.pem'"
fi

# Образ: у node-3 есть свой доступ к GHCR, поэтому тянем прямо там. Если реестр недоступен —
# передаём с node-1 (docker save), как это делает node2-sync.sh.
if [ "$DRY_RUN" != "1" ] && ssh3 "docker image inspect '$IMAGE_REF' >/dev/null 2>&1"; then
  log "образ уже есть на node-3"
elif [ "$DRY_RUN" != "1" ] && ssh3 "timeout 180 docker pull '$IMAGE_REF' >/dev/null 2>&1"; then
  log "образ получен на node-3 из реестра"
else
  log "передаю образ с node-1 (docker save | ssh | docker load)"
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: docker save $IMAGE_REF | gzip -1 | ssh node-3 docker load"
  else
    docker save "$IMAGE_REF" | gzip -1 | ssh3_stdin "gunzip | docker load"
  fi
fi

pin_image(){
  local file found=0
  for file in $NODE3_ENV_FILES; do
    if ssh3 "grep -q '^WEBNESTDEV_IMAGE=' '$NODE3_APP_DIR/$file'"; then
      found=1
      ssh3 "grep -qx 'WEBNESTDEV_IMAGE=$IMAGE_REF' '$NODE3_APP_DIR/$file'" && continue
      log "WEBNESTDEV_IMAGE в $file → $IMAGE_REF"
      run ssh3 "sed -i 's|^WEBNESTDEV_IMAGE=.*|WEBNESTDEV_IMAGE=$IMAGE_REF|' '$NODE3_APP_DIR/$file'"
    fi
  done
  if [ "$found" = "0" ]; then
    file=${NODE3_ENV_FILES%% *}
    log "WEBNESTDEV_IMAGE не найден — добавляю в $file"
    run ssh3 "printf 'WEBNESTDEV_IMAGE=%s\n' '$IMAGE_REF' >> '$NODE3_APP_DIR/$file'"
  fi
}
pin_image
harden_env_files
install_sandbox_slice_node3 || { log "slice песочниц на node-3 не установлен — выкатка не принята"; exit 1; }
sync_storage_guard
sync_sandbox_ownership

compose_cmd(){
  local args="" file
  for file in $NODE3_ENV_FILES; do args="$args --env-file '$NODE3_APP_DIR/$file'"; done
  printf '%s' "docker compose$args -f '$NODE3_APP_DIR/docker-compose.yml'"
  if ssh3 "test -f '$NODE3_APP_DIR/docker-compose.override.yml'"; then
    printf '%s' " -f '$NODE3_APP_DIR/docker-compose.override.yml'"
  fi
}

log "пересоздаю: $NODE3_SERVICES"
run ssh3 "cd '$NODE3_APP_DIR' && WEBNESTDEV_IMAGE='$IMAGE_REF' $(compose_cmd) up -d --no-build --no-deps $NODE3_SERVICES"

# Runner живёт вне compose: без этого шага API обновится, а команды в песочницах будет
# исполнять старый код — ровно тот дефект, из-за которого появился update-runner.sh.
if [ -f "$APP_DIR/deploy/scripts/update-runner.sh" ]; then
  log "обновляю runner на node-3"
  run ssh3_stdin "cat > /tmp/webnestdev-update-runner.sh" < "$APP_DIR/deploy/scripts/update-runner.sh"
  run ssh3 "sudo -n env IMAGE_REF='$IMAGE_REF' RUNNER_CONTAINER='$NODE3_RUNNER' SANDBOX_CGROUP_PARENT=webnestdev-sandbox.slice bash /tmp/webnestdev-update-runner.sh" \
    || { log "runner на node-3 не обновился — проверьте docker logs $NODE3_RUNNER"; exit 1; }
fi

if [ "$DRY_RUN" != "1" ]; then
  ssh3 "cd '$NODE3_APP_DIR' && $(compose_cmd) exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null || $(compose_cmd) restart caddy >/dev/null" \
    || log "Caddy на node-3 не перечитал конфигурацию"
  for i in $(seq 1 20); do
    code=$(ssh3 "curl -s -o /dev/null -w '%{http_code}' --max-time 5 '$NODE3_HEALTH_URL'" || true)
    [ "$code" = "200" ] && { log "node-3 готова: /api/ready=200"; exit 0; }
    sleep 3
  done
  log "node-3 не ответила 200 на /api/ready (последний код: ${code:-нет})"; exit 1
fi
