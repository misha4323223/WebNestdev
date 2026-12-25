#!/usr/bin/env bash
#
# Выкатка на вторую ноду из первой.
#
# GitHub Actions деплоит только node-1 (DEPLOY_HOST): у node-2 нет внешнего адреса, а GHCR
# отдаёт ей `unauthorized` — вход в реестр там не настроен. Из-за этого вторая нода
# отставала от первой до ручного вмешательства: после падения node-1 она поднимала старую
# сборку, то есть HA-контур существовал только на бумаге.
#
# Скрипт запускается НА node-1 (её присылает workflow) и делает то, что раньше делали руками:
#   1. передаёт образ по SSH (docker save → docker load) и закрепляет его в env-файлах node-2;
#   2. обновляет на node-2 docker-compose.yml и Caddyfile, если они разошлись с node-1;
#   3. пересоздаёт сервис и брокер с `--no-deps` (override использует системную базу, поэтому
#      legacy postgres не должен подниматься);
#   4. гасит legacy postgres, если он всё-таки запущен;
#   5. перечитывает Caddyfile, ставит нормализатор владельца каталогов и обновляет runner на
#      обеих нодах;
#   6. проверяет /api/ready на node-2 и сверяет сборку с выкаченным тегом.
#
# Переменные:
#   IMAGE_REF=ghcr.io/…        выкатываемый образ (обязателен)
#   APP_DIR=~/webnestdev/src   каталог развёртывания на этой ВМ (источник файлов по умолчанию)
#   COMPOSE_SRC=<путь>         актуальный docker-compose.yml из выкатки
#   CADDY_SRC=<путь>           актуальный Caddyfile из выкатки
#   PREVIEW_TLS_SRC=<путь>     актуальный preview-tls.caddy из выкатки
#   CADDY_RELOAD_SRC=<каталог> deploy/ha из выкатки (скрипт и systemd-units)
#   HA_CODE_SRC=<каталог>      deploy/ha из выкатки для runtime-файлов (по умолчанию CADDY_RELOAD_SRC)
#   HA_CODE_DST=/opt/webnestdev-ha  куда установить HA-код на обеих нодах
#   NODE2_HOST=10.0.0.5        приватный адрес второй ноды
#   NODE2_USER=ubuntu
#   NODE2_SSH_KEY=~/.ssh/node2_key
#   NODE2_APP_DIR=/home/ubuntu/webnestdev/src
#   NODE2_ENV_FILES="runtime.env node2.env"  env-файлы compose на node-2
#   NODE2_SERVICES="webnestdev-server docker-broker caddy"
#   NODE2_HEALTH_URL=http://127.0.0.1:8787/api/ready
#   SYNC_NODE2=1|0|auto        1 — обязательна (по умолчанию); 0 — пропустить; auto — пропустить,
#                              если node-2 недоступна
#   RUNNER_SCRIPT_B64=…        содержимое deploy/scripts/update-runner.sh в base64
#   RUNNER_SCRIPT_SRC=<путь>   тот же скрипт файлом
#   FUNCTIONS_KEY_FILE=<путь>  временный файл с JSON-ключом сервисного аккаунта функций
#                              (создаёт выкатка; содержимое уходит на node-2 через stdin)
#   DEPLOY_SCRIPT_SRC=<путь>   deploy/scripts/vm-deploy.sh файлом: его MODE=prune убирает
#                              старые образы на node-2 по тому же правилу, что и на node-1
#   KEEP_IMAGES=2              сколько версий образа оставлять на node-2
#   NODE2_SWAP_MB=4096         размер swap-файла на node-2 (1024..16384)
#   SANDBOX_SLICE_MEMORY_MB=14336  потолок песочниц на node-2 (2 vCPU / 16 ГБ)
#   DRY_RUN=1
set -euo pipefail

IMAGE_REF="${IMAGE_REF:-}"
APP_DIR="${APP_DIR:-$HOME/webnestdev/src}"
NODE2_HOST="${NODE2_HOST:-10.0.0.5}"
NODE2_USER="${NODE2_USER:-ubuntu}"
NODE2_SSH_KEY="${NODE2_SSH_KEY:-$HOME/.ssh/node2_key}"
NODE2_APP_DIR="${NODE2_APP_DIR:-/home/ubuntu/webnestdev/src}"
NODE2_ENV_FILES="${NODE2_ENV_FILES:-runtime.env node2.env}"
NODE2_SERVICES="${NODE2_SERVICES:-webnestdev-server docker-broker caddy}"
NODE2_HEALTH_URL="${NODE2_HEALTH_URL:-http://127.0.0.1:8787/api/ready}"
NODE2_HEALTH_TRIES="${NODE2_HEALTH_TRIES:-30}"
SYNC_NODE2="${SYNC_NODE2:-1}"
# 1 — скрипт запущен с runner'а GitHub, а не с node-1 (первая нода выключена): локальные
# шаги для node-1 (HA-код, runner, pg TLS) пропускаются, выкатывается только node-2.
REMOTE_SYNC_ONLY="${REMOTE_SYNC_ONLY:-0}"
CUSTOM_DOMAINS_ENABLED="${CUSTOM_DOMAINS_ENABLED:-}"
RUNNER_SCRIPT_B64="${RUNNER_SCRIPT_B64:-}"
RUNNER_SCRIPT_SRC="${RUNNER_SCRIPT_SRC:-}"
DEPLOY_SCRIPT_SRC="${DEPLOY_SCRIPT_SRC:-}"
# Файлы из workflow важнее чекаута на node-1: он может быть старше образа, и тогда на node-2
# уезжала старая версия Caddy. Пустые значения сохраняют прежнее поведение для ручного запуска.
COMPOSE_SRC="${COMPOSE_SRC:-$APP_DIR/docker-compose.yml}"
CADDY_SRC="${CADDY_SRC:-$APP_DIR/Caddyfile}"
PREVIEW_TLS_SRC="${PREVIEW_TLS_SRC:-$APP_DIR/preview-tls.caddy}"
CADDY_RELOAD_SRC="${CADDY_RELOAD_SRC:-$APP_DIR/deploy/ha}"
HA_CODE_SRC="${HA_CODE_SRC:-$CADDY_RELOAD_SRC}"
HA_CODE_DST="${HA_CODE_DST:-/opt/webnestdev-ha}"
EGRESS_SCRIPT_SRC="${EGRESS_SCRIPT_SRC:-$APP_DIR/deploy/scripts/egress-firewall.sh}"
# Workflow передаёт актуальный скрипт из своего чекаута: APP_DIR на node-1 может быть старым,
# и тогда node-2 получала firewall без новых правил. B64 важнее файла.
EGRESS_FIREWALL_B64="${EGRESS_FIREWALL_B64:-}"
FUNCTIONS_NETWORK="${FUNCTIONS_DOCKER_NETWORK:-webnestdev-functions}"
CUSTOM_DOMAINS_CADDY_DIR="${CUSTOM_DOMAINS_CADDY_DIR:-/var/lib/webnestdev/data/caddy-custom}"
CADDY_DATA_HOST_DIR="${CADDY_DATA_HOST_DIR:-/var/lib/webnestdev/data/caddy-data}"
KEEP_IMAGES="${KEEP_IMAGES:-2}"
NODE2_SWAP_MB="${NODE2_SWAP_MB:-4096}"
IMAGE_REPO_PATTERN="${IMAGE_REPO_PATTERN:-webnestdev}"
DRY_RUN="${DRY_RUN:-0}"
FUNCTIONS_KEY_FILE="${FUNCTIONS_KEY_FILE:-}"

log(){ printf '[node2] %s\n' "$*"; }
run(){ if [ "$DRY_RUN" = "1" ]; then log "dry-run: $*"; else "$@"; fi; }

# Отдельная сеть функций не должна быть встроенной или сетью предпросмотра: иначе чужой код
# получит доступ к чужим preview, а не только к публичному интернету.
case "$FUNCTIONS_NETWORK" in
  ""|*[!A-Za-z0-9_.-]*|[!A-Za-z0-9]*)
    log "FUNCTIONS_DOCKER_NETWORK должен быть именем Docker-сети: $FUNCTIONS_NETWORK"; exit 1 ;;
  bridge|host|none|default)
    log "FUNCTIONS_DOCKER_NETWORK не может быть встроенной сетью: $FUNCTIONS_NETWORK"; exit 1 ;;
esac
if printf '%s' "$FUNCTIONS_NETWORK" | grep -Eq '(^|[-_])preview$'; then
  log "FUNCTIONS_DOCKER_NETWORK не может быть сетью предпросмотра: $FUNCTIONS_NETWORK"; exit 1
fi

# По умолчанию вторая нода обязательна: иначе выкатка зеленеет, а HA-контур
# остаётся на старой сборке. Для осознанного одиночного режима задайте SYNC_NODE2=0.
skip_or_fail(){
  if [ "$SYNC_NODE2" = "1" ]; then
    log "$1"
    exit 1
  fi
  log "$1 — пропускаю (SYNC_NODE2=$SYNC_NODE2)"
  exit 0
}

#
# Runtime-файлы HA. Список един для install-node*.sh и этой синхронизации:
# если файл забыли добавить в манифест, выкатка не должна считать узел готовым.
#
HA_FILES=()
load_ha_files(){
  local file
  [ -f "$HA_CODE_SRC/runtime-files.txt" ] || {
    log "нет $HA_CODE_SRC/runtime-files.txt — HA-код не синхронизирован"
    return 1
  }
  while IFS= read -r file; do
    case "$file" in ''|'#'*) continue ;; esac
    case "$file" in *[!A-Za-z0-9._-]*) log "недопустимое имя HA-файла: $file"; return 1 ;; esac
    [ -f "$HA_CODE_SRC/$file" ] || { log "нет $HA_CODE_SRC/$file"; return 1; }
    HA_FILES+=("$file")
  done < "$HA_CODE_SRC/runtime-files.txt"
  [ "${#HA_FILES[@]}" -gt 0 ] || { log "runtime-files.txt пуст"; return 1; }
}

ha_source_sha(){
  sha256sum "$HA_CODE_SRC/$1" | cut -d' ' -f1
}

install_ha_node1(){
  local file unit changed=0 active
  sudo -n install -d -m 755 "$HA_CODE_DST" || return 1
  for file in "${HA_FILES[@]}"; do
    if sudo -n cmp -s "$HA_CODE_SRC/$file" "$HA_CODE_DST/$file"; then
      continue
    fi
    sudo -n install -m 644 "$HA_CODE_SRC/$file" "$HA_CODE_DST/$file" || return 1
    changed=1
  done
  for unit in webnestdev-failover.service; do
    if ! sudo -n cmp -s "$HA_CODE_SRC/$unit" "/etc/systemd/system/$unit"; then
      sudo -n install -m 644 "$HA_CODE_SRC/$unit" "/etc/systemd/system/$unit" || return 1
      changed=1
    fi
  done
  active=$(sudo -n systemctl is-active webnestdev-failover.service 2>/dev/null || true)
  [ "$active" = "active" ] || changed=1
  if [ "$changed" = "1" ]; then
    sudo -n systemctl daemon-reload || return 1
    sudo -n systemctl restart webnestdev-failover.service || return 1
  fi
  sudo -n systemctl is-active --quiet webnestdev-failover.service || return 1
  for file in "${HA_FILES[@]}"; do
    [ "$(ha_source_sha "$file")" = "$(sudo -n sha256sum "$HA_CODE_DST/$file" | cut -d' ' -f1)" ] || {
      log "HA-файл $file на node-1 не совпал после установки"
      return 1
    }
  done
  [ "$(ha_source_sha webnestdev-failover.service)" = "$(sudo -n sha256sum /etc/systemd/system/webnestdev-failover.service | cut -d' ' -f1)" ] || {
    log "unit webnestdev-failover.service на node-1 не совпал после установки"
    return 1
  }
  log "HA-код node-1: ${#HA_FILES[@]} файлов, SHA подтверждён"
}

install_ha_node2(){
  local file unit remote_tmp changed=0 remote_sum active
  ssh2 "sudo -n install -d -m 755 '$HA_CODE_DST'" || return 1
  for file in "${HA_FILES[@]}"; do
    remote_sum=$(ssh2 "sudo -n sha256sum '$HA_CODE_DST/$file' 2>/dev/null | cut -d' ' -f1" || true)
    if [ "$(ha_source_sha "$file")" = "$remote_sum" ]; then
      continue
    fi
    remote_tmp="/tmp/.webnestdev-ha-$file.$$"
    ssh2_stdin "umask 077; cat > '$remote_tmp' && sudo -n install -m 644 '$remote_tmp' '$HA_CODE_DST/$file' && rm -f '$remote_tmp'" < "$HA_CODE_SRC/$file" || return 1
    changed=1
  done
  for unit in webnestdev-failover-node2.service; do
    remote_sum=$(ssh2 "sudo -n sha256sum '/etc/systemd/system/$unit' 2>/dev/null | cut -d' ' -f1" || true)
    if [ "$(ha_source_sha "$unit")" = "$remote_sum" ]; then
      continue
    fi
    remote_tmp="/tmp/.webnestdev-ha-$unit.$$"
    ssh2_stdin "umask 077; cat > '$remote_tmp' && sudo -n install -m 644 '$remote_tmp' '/etc/systemd/system/$unit' && rm -f '$remote_tmp'" < "$HA_CODE_SRC/$unit" || return 1
    changed=1
  done
  active=$(ssh2 "sudo -n systemctl is-active webnestdev-failover-node2.service 2>/dev/null" || true)
  [ "$active" = "active" ] || changed=1
  if [ "$changed" = "1" ]; then
    ssh2 "sudo -n systemctl daemon-reload && sudo -n systemctl restart webnestdev-failover-node2.service" || return 1
  fi
  ssh2 "sudo -n systemctl is-active --quiet webnestdev-failover-node2.service" || return 1
  for file in "${HA_FILES[@]}"; do
    remote_sum=$(ssh2 "sudo -n sha256sum '$HA_CODE_DST/$file' 2>/dev/null | cut -d' ' -f1" || true)
    [ "$(ha_source_sha "$file")" = "$remote_sum" ] || {
      log "HA-файл $file на node-2 не совпал после установки"
      return 1
    }
  done
  remote_sum=$(ssh2 "sudo -n sha256sum /etc/systemd/system/webnestdev-failover-node2.service 2>/dev/null | cut -d' ' -f1" || true)
  [ "$(ha_source_sha webnestdev-failover-node2.service)" = "$remote_sum" ] || {
    log "unit webnestdev-failover-node2.service на node-2 не совпал после установки"
    return 1
  }
  log "HA-код node-2: ${#HA_FILES[@]} файлов, SHA подтверждён"
}

#
# PostgreSQL TLS. При PKI у каждой ноды свой лист: node-1 и node-2 нельзя
# копировать одним и тем же server.crt. Берём сертификат node-2 и общий CA из
# /etc/webnestdev-ha/pg-pki, передаём на node-2; ключ node-2 не подменяется
# ключом node-1. pg_tls.sh apply только раскладывает уже готовую пару.
#
sync_pg_tls(){
  local dir=/etc/webnestdev-ha/pg-tls
  local pki=/etc/webnestdev-ha/pg-pki
  local src="$pki/nodes/node-2"
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: передал бы TLS-сертификат node-2 из $src на node-2"
    return 0
  fi
  if ! sudo -n test -s "$src/server.crt" || ! sudo -n test -s "$src/server.key" || ! sudo -n test -s "$pki/ca.crt"; then
    log "pg TLS: нет $src/server.crt или $pki/ca.crt — TLS на node-2 не включаю"
    return 0
  fi
  log "передаю сертификат node-2 и CA на node-2"
  ssh2 "sudo -n install -d -m 700 -o root -g root '$dir' '$pki'" || return 1
  sudo -n tar -C "$src" -czf - server.crt server.key |
    ssh2_stdin "sudo -n tar -xzf - -C '$dir' && sudo -n chown root:root '$dir/server.crt' '$dir/server.key' && sudo -n chmod 600 '$dir/server.key' && sudo -n chmod 644 '$dir/server.crt'" || return 1
  sudo -n install -m 644 -o root -g root "$pki/ca.crt" "$dir/ca.crt" || return 1
  sudo -n tar -C "$pki" -czf - ca.crt |
    ssh2_stdin "sudo -n tar -xzf - -C '$pki' && sudo -n chown root:root '$pki/ca.crt' && sudo -n chmod 644 '$pki/ca.crt'" || return 1
  sudo -n tar -C "$dir" -czf - ca.crt |
    ssh2_stdin "sudo -n tar -xzf - -C '$dir' && sudo -n chown root:root '$dir/ca.crt' && sudo -n chmod 644 '$dir/ca.crt'" || return 1
  ssh2 "sudo -n install -d -m 700 -o postgres -g postgres /etc/postgresql/${PG_VERSION:-17}/${PG_CLUSTER:-main}/tls" || return 1
  ssh2 "sudo -n env PG_VERSION='${PG_VERSION:-17}' PG_CLUSTER='${PG_CLUSTER:-main}' LOCAL_PG_PORT='${LOCAL_PG_PORT:-5433}' bash '$HA_CODE_DST/pg_tls.sh' apply" || return 1
  log "PostgreSQL TLS на node-2 применён"
}

load_ha_files || exit 1
if [ "$REMOTE_SYNC_ONLY" = "1" ]; then
  log "REMOTE_SYNC_ONLY=1 — HA-код node-1 не трогаю"
elif [ "$DRY_RUN" = "1" ]; then
  log "dry-run: HA-код node-1 и node-2 не устанавливаю"
else
  install_ha_node1 || { log "HA-код node-1 не установлен"; exit 1; }
fi

[ "$SYNC_NODE2" = "0" ] && { log "SYNC_NODE2=0 — вторую ноду не трогаю"; exit 0; }
[ -n "$IMAGE_REF" ] || skip_or_fail "IMAGE_REF не задан"
printf '%s' "$IMAGE_REF" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._/-]*:[A-Za-z0-9._-]+$' || {
  log "недопустимый тег образа: $IMAGE_REF"
  exit 2
}
[ -f "$NODE2_SSH_KEY" ] || skip_or_fail "нет ключа $NODE2_SSH_KEY"

# Ключ node-2 закреплён в known_hosts заранее, как у основного деплоя: `accept-new`
# доверял бы первому контакту и мог отдать env-файлы подменённому хосту.
ssh_opts=(-i "$NODE2_SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10
  -o ServerAliveInterval=30 -o ServerAliveCountMax=30)
# Этот скрипт сам приходит по SSH на stdin (`ssh node-1 "bash -s" < node2-sync.sh`), а вложенный
# ssh по умолчанию читает stdin — он съедал остаток скрипта, и синхронизация молча обрывалась на
# середине с кодом 0 (та же ловушка описана в vm-deploy.sh). Поэтому stdin у вложенного ssh
# закрыт везде, где данные не передаются, а для передачи есть отдельная функция.
ssh2(){ ssh "${ssh_opts[@]}" "$NODE2_USER@$NODE2_HOST" "$@" < /dev/null; }
ssh2_stdin(){ ssh "${ssh_opts[@]}" "$NODE2_USER@$NODE2_HOST" "$@"; }

if [ "$DRY_RUN" != "1" ]; then
  if ! ssh_error=$(ssh2 true 2>&1); then
    case "$ssh_error" in
      *"Host key verification failed"*|*"REMOTE HOST IDENTIFICATION HAS CHANGED"*)
        # Подменённый ключ нельзя пропускать даже при SYNC_NODE2=auto: это не выключенная
        # нода, а отказ безопасности.
        log "ключ node-2 не совпадает с ~/.ssh/known_hosts — проверьте ключ и повторите выкатку"
        exit 1
        ;;
    esac
    skip_or_fail "node-2 ($NODE2_USER@$NODE2_HOST) недоступна по SSH"
  fi
fi
log "выкатываю $IMAGE_REF на node-2 ($NODE2_HOST)"

# Runner на этой ВМ: локальный контейнер никуда не переезжает, ему нужен только новый образ.
runner_script=""
runner_owned=0
if [ -n "$RUNNER_SCRIPT_B64" ]; then
  runner_script=$(mktemp)
  if printf '%s' "$RUNNER_SCRIPT_B64" | base64 -d > "$runner_script" 2>/dev/null; then
    runner_owned=1
  else
    log "скрипт обновления runner'а не распаковался — runner не трогаю"
    rm -f "$runner_script"
    runner_script=""
  fi
elif [ -n "$RUNNER_SCRIPT_SRC" ] && [ -f "$RUNNER_SCRIPT_SRC" ]; then
  runner_script="$RUNNER_SCRIPT_SRC"
fi

if [ -n "$runner_script" ] && [ "$DRY_RUN" != "1" ] && [ "$REMOTE_SYNC_ONLY" != "1" ]; then
  # node-1 к этому моменту уже выкачена vm-deploy, и slice песочниц установлен: runner должен
  # попадать в тот же cgroup-потолок, иначе его контейнеры идут мимо MemoryMax.
  IMAGE_REF="$IMAGE_REF" SANDBOX_CGROUP_PARENT="webnestdev-sandbox.slice" bash "$runner_script" || {
    log "runner на node-1 не обновился — выкатка не завершена"
    exit 1
  }
fi
[ "$REMOTE_SYNC_ONLY" = "1" ] && log "REMOTE_SYNC_ONLY=1 — runner node-1 не трогаю"

#
# Файлы конфигурации. compose и Caddyfile на node-2 раньше обновлялись только руками, поэтому
# новый сервис или новый адрес превью появлялись лишь на первой ноде. Копируются три файла:
# они одинаковы на обеих нодах, а override (системная база, свои пути) остаётся локальным.
#
sync_file(){
  local name="$1" src="${2:-$APP_DIR/$1}"
  [ -f "$src" ] || { log "$name на этой ВМ нет — оставляю версию node-2"; return 0; }
  local local_sum remote_sum
  local_sum=$(sha256sum "$src" | cut -d' ' -f1)
  remote_sum=$(ssh2 "sha256sum '$NODE2_APP_DIR/$name' 2>/dev/null | cut -d' ' -f1" || true)
  if [ "$local_sum" = "$remote_sum" ]; then
    log "$name на node-2 уже совпадает"
    return 0
  fi
  log "обновляю $name на node-2"
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: scp $src → $NODE2_APP_DIR/$name"
    return 0
  fi
  ssh2_stdin "cat > '$NODE2_APP_DIR/$name'" < "$src"
}

sync_file docker-compose.yml "$COMPOSE_SRC"
# Override тоже должен приезжать из репозитория: без него на node-2 нет приватного порта и
# WEBNESTDEV_API_ADDRESS, и owner-routing после выкатки остаётся нерабочим.
NODE2_OVERRIDE_SRC="${NODE2_OVERRIDE_SRC:-$(dirname "$COMPOSE_SRC")/deploy/node2/docker-compose.override.yml}"
if [ ! -f "$NODE2_OVERRIDE_SRC" ]; then
  NODE2_OVERRIDE_SRC="$APP_DIR/deploy/node2/docker-compose.override.yml"
fi
# Wildcard-сертификат превью живёт на node-1: его выпускает/продлевает wildcard-cert.sh и кладёт
# в $APP_DIR/certs/preview, а сниппет переключает на статические файлы. На node-2 раньше ехала
# версия сниппета из репозитория (on_demand): после каждой выкатки вторая нода снова выдавала
# сертификат на каждое имя, и первое открытие превью через NLB падало с TLS-ошибкой. Поэтому
# при наличии wildcard на node-1 передаём и сертификат, и его сниппет; уже настроенный на
# node-2 wildcard обратно в on_demand не откатываем.
sync_preview_tls(){
  local cert_dir="$APP_DIR/certs/preview"
  local snippet="$APP_DIR/preview-tls.caddy"
  if [ -f "$cert_dir/fullchain.pem" ] && [ -f "$cert_dir/key.pem" ] &&
     [ -f "$snippet" ] && grep -q '/certs/preview/fullchain.pem' "$snippet"; then
    log "передаю wildcard-сертификат превью и сниппет на node-2"
    if [ "$DRY_RUN" = "1" ]; then
      log "dry-run: certs/preview + preview-tls.caddy → node-2"
      return 0
    fi
    if ! ssh2 "mkdir -p '$NODE2_APP_DIR/certs/preview' && chmod 700 '$NODE2_APP_DIR/certs/preview'"; then
      log "не удалось подготовить certs/preview на node-2"
      return 1
    fi
    if ! ssh2_stdin "cat > '$NODE2_APP_DIR/certs/preview/fullchain.pem'" < "$cert_dir/fullchain.pem" ||
       ! ssh2_stdin "umask 077; cat > '$NODE2_APP_DIR/certs/preview/key.pem'" < "$cert_dir/key.pem"; then
      log "не удалось передать wildcard-сертификат превью на node-2"
      return 1
    fi
    ssh2 "chmod 644 '$NODE2_APP_DIR/certs/preview/fullchain.pem' && chmod 600 '$NODE2_APP_DIR/certs/preview/key.pem'" || true
    sync_file preview-tls.caddy "$snippet"
    return 0
  fi
  if ssh2 "grep -q '/certs/preview/fullchain.pem' '$NODE2_APP_DIR/preview-tls.caddy' 2>/dev/null"; then
    log "на node-2 уже wildcard-сниппет превью — не откатываю на on_demand"
    return 0
  fi
  sync_file preview-tls.caddy "$PREVIEW_TLS_SRC"
}

sync_file docker-compose.override.yml "$NODE2_OVERRIDE_SRC"
sync_file Caddyfile "$CADDY_SRC"
sync_preview_tls
sync_file host-tls.caddy
# Origin-сертификат нужен обеим нодам: CDN ходит на NLB и может попасть в любую.
if [ "$DRY_RUN" != "1" ]; then
  ssh2 "mkdir -p '$NODE2_APP_DIR/certs/host'" || log "не удалось создать certs/host на node-2"
fi
sync_file certs/host/fullchain.pem
sync_file certs/host/key.pem
if [ "$DRY_RUN" != "1" ]; then
  ssh2 "chmod 600 '$NODE2_APP_DIR/certs/host/key.pem' 2>/dev/null || true"
  # Caddyfile импортирует этот каталог; на свежей node-2 пустой каталог не пройдёт validate.
  # Актуальный файл API на общей Gluster-точке не перезаписываем; старый map
  # без `hosting_slash` заменяем безопасным default до первого прохода API.
  ssh2 "mkdir -p '$CUSTOM_DOMAINS_CADDY_DIR' '$CADDY_DATA_HOST_DIR' && { if [ ! -f '$CUSTOM_DOMAINS_CADDY_DIR/custom-domains.caddy' ]; then printf '# Сгенерировано API.\n' > '$CUSTOM_DOMAINS_CADDY_DIR/custom-domains.caddy'; fi; if [ ! -f '$CUSTOM_DOMAINS_CADDY_DIR/hosting-modes.map' ] || ! grep -q 'hosting_slash' '$CUSTOM_DOMAINS_CADDY_DIR/hosting-modes.map' 2>/dev/null; then printf 'map {http.request.host} {hosting_mode} {hosting_canonical} {hosting_slash} {\n\tdefault \"spa\" \"\" \"ignore\"\n}\n' > '$CUSTOM_DOMAINS_CADDY_DIR/hosting-modes.map'; fi; if [ ! -f '$CUSTOM_DOMAINS_CADDY_DIR/hosting-redirects.map' ]; then printf '# Сгенерировано API.\n' > '$CUSTOM_DOMAINS_CADDY_DIR/hosting-redirects.map'; fi; if [ ! -f '$CUSTOM_DOMAINS_CADDY_DIR/panel-api.map' ]; then printf 'map {env.WEBNESTDEV_NODE_ID} {panel_api_upstream} {\n\tdefault \"\"\n}\n' > '$CUSTOM_DOMAINS_CADDY_DIR/panel-api.map'; fi; }" || \
    log "не удалось подготовить каталоги custom/caddy-data на node-2"
fi

# Образ. Если он уже есть на node-2 (например, повторный запуск после сбоя на середине),
# повторно не гоняем гигабайты: docker save отдаёт весь образ целиком.
if [ "$DRY_RUN" != "1" ] && ssh2 "docker image inspect '$IMAGE_REF' >/dev/null 2>&1"; then
  log "образ уже есть на node-2"
else
  log "передаю образ на node-2 (docker save | ssh | docker load)"
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: docker save $IMAGE_REF | gzip -1 | ssh … docker load"
  else
    docker save "$IMAGE_REF" | gzip -1 | ssh2_stdin "gunzip | docker load"
  fi
fi

# Версия закрепляется в env-файлах node-2: после перезагрузки compose должен поднять ту же
# сборку, а не то, что осталось в файле с прошлой ручной выкатки.
pin_image(){
  local files="$*" file found=0
  for file in $files; do
    local path="$NODE2_APP_DIR/$file"
    if ssh2 "grep -q '^WEBNESTDEV_IMAGE=' '$path' 2>/dev/null"; then
      found=1
      if ssh2 "grep -qx 'WEBNESTDEV_IMAGE=$IMAGE_REF' '$path'"; then
        log "WEBNESTDEV_IMAGE в $file уже $IMAGE_REF"
        continue
      fi
      log "WEBNESTDEV_IMAGE в $file → $IMAGE_REF"
      run ssh2 "sed -i 's|^WEBNESTDEV_IMAGE=.*|WEBNESTDEV_IMAGE=$IMAGE_REF|' '$path'"
    fi
  done
  if [ "$found" = "0" ]; then
    file=${NODE2_ENV_FILES%% *}
    log "WEBNESTDEV_IMAGE не найден в env-файлах — добавляю в $file"
    run ssh2 "printf 'WEBNESTDEV_IMAGE=%s\n' '$IMAGE_REF' >> '$NODE2_APP_DIR/$file'"
  fi
}
pin_image $NODE2_ENV_FILES

# Флаг custom domains не секрет, но без него API на node-2 останется с дефолтом 0 и после
# переключения трафика не будет отдавать маршруты. Не перезаписываем чужие значения пустым.
pin_platform_flag(){
  local name="$1" value="$2" file found=0
  [ -n "$value" ] || return 0
  case "$value" in *[!A-Za-z0-9_.:-]*) log "$name: недопустимое значение — не меняю"; return 0 ;; esac
  for file in $NODE2_ENV_FILES; do
    if ssh2 "grep -q '^$name=' '$NODE2_APP_DIR/$file' 2>/dev/null"; then
      found=1
      if ssh2 "grep -qx '$name=$value' '$NODE2_APP_DIR/$file'"; then
        log "$name в $file уже $value"
        continue
      fi
      log "$name в $file → $value"
      run ssh2 "sed -i 's|^$name=.*|$name=$value|' '$NODE2_APP_DIR/$file'"
    fi
  done
  if [ "$found" = "0" ]; then
    file=${NODE2_ENV_FILES%% *}
    log "$name не найден в env-файлах node-2 — добавляю в $file"
    run ssh2 "printf '%s=%s\\n' '$name' '$value' >> '$NODE2_APP_DIR/$file'"
  fi
}
pin_platform_flag CUSTOM_DOMAINS_ENABLED "$CUSTOM_DOMAINS_ENABLED"

# env-файлы node-2 — такие же секреты, как на node-1: пароли базы, токены, ключи.
# `sed -i` в pin_image/pin_platform_flag может пересоздать файл с umask хоста, поэтому
# права выставляются после всех правок и перед пересозданием контейнеров.
harden_env_files(){
  if [ "$DRY_RUN" = "1" ]; then return 0; fi
  local file
  for file in $NODE2_ENV_FILES; do
    ssh2 "test -f '$NODE2_APP_DIR/$file' && chmod 600 '$NODE2_APP_DIR/$file'" \
      || log "не удалось выставить 600 на $file"
  done
}
harden_env_files

# Этап 4 обязан быть одинаковым на обеих нодах. node-2 не проходит через vm-deploy, а её
# runtime.env — файл на ноде, а не в git: без этих строк флаги жили ручной правкой и могли
# исчезнуть при переустановке. Значение можно переопределить окружением выкатки.
pin_platform_flag AGENT_MODEL_ROUTER "${AGENT_MODEL_ROUTER:-1}"
pin_platform_flag AGENT_MULTI_WRITER "${AGENT_MULTI_WRITER:-1}"
# Потолок токенов на запуск: выше реального расхода длинной задачи, иначе работа обрывается
# на середине. Выключить можно значением 0.
pin_platform_flag AGENT_RUN_TOKEN_BUDGET "${AGENT_RUN_TOKEN_BUDGET:-8000000}"

# Ключи автопроверки сайтов приходят из GitHub в .env node-1 (apply_platform_env), а node-2
# читает свой runtime.env. Переносим только непустые значения и только через stdin: в
# аргументах ssh секрета нет, в лог пишется лишь имя ключа. Пустое значение не стирает
# уже настроенное на ноде.
sync_autocheck_env(){
  local name value file_list first_file
  [ "$DRY_RUN" = "1" ] && return 0
  [ -f "$APP_DIR/.env" ] || return 0
  file_list="$NODE2_ENV_FILES"
  first_file="${NODE2_ENV_FILES%% *}"
  for name in URLHAUS_AUTH_KEY WEB_RISK_API_KEY HOSTING_ABUSE_CHECK HOSTING_ABUSE_AI; do
    value=$(grep -m1 "^${name}=" "$APP_DIR/.env" 2>/dev/null | cut -d= -f2- | tr -d '\r' || true)
    [ -n "$value" ] || continue
    if printf '%s\n' "$value" | ssh2_stdin "umask 077; IFS= read -r value || true; found=0; for file in $file_list; do target='$NODE2_APP_DIR/'\$file; if [ -f \"\$target\" ] && grep -q '^${name}=' \"\$target\" 2>/dev/null; then found=1; current=\$(grep -m1 '^${name}=' \"\$target\" | cut -d= -f2- || true); [ \"\$current\" = \"\$value\" ] && continue; tmp=\"\$target.new.\$\$\"; grep -v '^${name}=' \"\$target\" > \"\$tmp\" || true; printf '%s=%s\n' '${name}' \"\$value\" >> \"\$tmp\"; chmod 600 \"\$tmp\"; mv \"\$tmp\" \"\$target\"; fi; done; if [ \"\$found\" = \"0\" ]; then target='$NODE2_APP_DIR/$first_file'; printf '%s=%s\n' '${name}' \"\$value\" >> \"\$target\"; chmod 600 \"\$target\"; fi"; then
      log "$name синхронизирован на node-2"
    else
      log "$name не удалось синхронизировать на node-2"
    fi
  done
}
sync_autocheck_env

# Облачные функции сайтов: флаги приходят из GitHub в .env node-1 (apply_platform_env), а
# node-2 читает свой runtime.env. Переносим только непустые значения: пустое значение не
# стирает настроенное, как и на node-1. YANDEX_FUNCTIONS_SA_KEY_FILE берётся оттуда же —
# файл ключа кладётся по тому же пути, что и на node-1.
FUNCTIONS_ENV_NAMES="YANDEX_FUNCTIONS_ENABLED YANDEX_FUNCTIONS_FOLDER_ID YANDEX_FUNCTIONS_BUCKET YANDEX_FUNCTIONS_PREFIX YANDEX_FUNCTIONS_SITE_SLUGS YANDEX_FUNCTIONS_FALLBACK_LOCAL YANDEX_FUNCTIONS_SA_KEY_FILE"
FUNCTIONS_KEY_TARGET="/var/lib/webnestdev/secrets/yandex-functions-sa-key.json"

# Значение передаётся только через stdin; в лог пишется лишь имя переменной.
sync_functions_env(){
  local name value file_list first_file
  [ "$DRY_RUN" = "1" ] && return 0
  [ -f "$APP_DIR/.env" ] || return 0
  file_list="$NODE2_ENV_FILES"
  first_file="${NODE2_ENV_FILES%% *}"
  for name in $FUNCTIONS_ENV_NAMES; do
    value=$(grep -m1 "^${name}=" "$APP_DIR/.env" 2>/dev/null | cut -d= -f2- | tr -d '\r' || true)
    [ -n "$value" ] || continue
    if printf '%s\n' "$value" | ssh2_stdin "umask 077; IFS= read -r value || true; found=0; for file in $file_list; do target='$NODE2_APP_DIR/'\$file; if [ -f \"\$target\" ] && grep -q '^${name}=' \"\$target\" 2>/dev/null; then found=1; current=\$(grep -m1 '^${name}=' \"\$target\" | cut -d= -f2- || true); [ \"\$current\" = \"\$value\" ] && continue; tmp=\"\$target.new.\$\$\"; grep -v '^${name}=' \"\$target\" > \"\$tmp\" || true; printf '%s=%s\\n' '${name}' \"\$value\" >> \"\$tmp\"; chmod 600 \"\$tmp\"; mv \"\$tmp\" \"\$target\"; fi; done; if [ \"\$found\" = \"0\" ]; then target='$NODE2_APP_DIR/$first_file'; printf '%s=%s\\n' '${name}' \"\$value\" >> \"\$target\"; chmod 600 \"\$target\"; fi"; then
      log "$name синхронизирован на node-2"
    else
      log "$name не удалось синхронизировать на node-2"
    fi
  done
}
sync_functions_env

# Ключ сервисного аккаунта функций: из временного файла выкатки (stdin) в каталог секретов
# node-2. Каталог принадлежит root — запись через sudo -n install. Пустой или неподходящий
# файл не стирает прежний ключ.
sync_functions_key(){
  [ -n "$FUNCTIONS_KEY_FILE" ] || return 0
  if [ ! -s "$FUNCTIONS_KEY_FILE" ]; then
    log "переданный ключ облачных функций пуст — оставляю прежний файл на node-2"
    return 0
  fi
  if ! grep -q '"private_key"\|"privateKey"' "$FUNCTIONS_KEY_FILE"; then
    log "переданный ключ облачных функций не похож на authorized key — не устанавливаю на node-2"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: ключ облачных функций → $NODE2_USER@$NODE2_HOST:$FUNCTIONS_KEY_TARGET"
    return 0
  fi
  if ssh2_stdin "umask 077; tmp=\$(mktemp); cat > \"\$tmp\"; sudo -n install -d -m 700 -o root -g root /var/lib/webnestdev/secrets >/dev/null 2>&1 || true; if sudo -n install -m 600 -o root -g root \"\$tmp\" '$FUNCTIONS_KEY_TARGET'; then rm -f \"\$tmp\"; else rm -f \"\$tmp\"; exit 1; fi" < "$FUNCTIONS_KEY_FILE"; then
    log "ключ облачных функций установлен на node-2: $FUNCTIONS_KEY_TARGET"
  else
    log "ключ облачных функций на node-2 установить не удалось"
  fi
}
sync_functions_key

# Публичный CA клиентской БД нужен облачной функции: сервер читает его из secrets и кладёт
# в конверт вызова. Копия с node-1, чтобы node-2 не зависела от ручной настройки.
sync_client_db_ca(){
  local src="${CLIENT_DB_CA_SRC:-/var/lib/webnestdev/secrets/pg-ca.crt}"
  [ -s "$src" ] || return 0
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: pg-ca.crt → $NODE2_USER@$NODE2_HOST:$FUNCTIONS_KEY_TARGET"
    return 0
  fi
  if ssh2_stdin "umask 077; tmp=\$(mktemp); cat > \"\$tmp\"; if sudo -n install -m 644 -o root -g root \"\$tmp\" /var/lib/webnestdev/secrets/pg-ca.crt; then rm -f \"\$tmp\"; else rm -f \"\$tmp\"; exit 1; fi" < "$src"; then
    log "CA клиентской БД синхронизирован на node-2"
  else
    log "CA клиентской БД на node-2 синхронизировать не удалось"
  fi
}
sync_client_db_ca

# pin_platform_flag тоже пишет env-файлы; повторить chmod после последней правки.
harden_env_files

#
# Пересоздание сервиса. `--env-file` передаётся по одному на файл: именно так контейнеры node-2
# и были созданы, и compose должен видеть те же переменные. `--no-deps` не даёт compose поднять
# `postgres` из базового файла — с override база системная.
compose_cmd(){
  local args="" file
  for file in $NODE2_ENV_FILES; do
    args="$args --env-file '$NODE2_APP_DIR/$file'"
  done
  printf '%s' "docker compose$args -f '$NODE2_APP_DIR/docker-compose.yml'"
  if ssh2 "test -f '$NODE2_APP_DIR/docker-compose.override.yml'"; then
    printf '%s' " -f '$NODE2_APP_DIR/docker-compose.override.yml'"
  fi
}

# Slice с MemoryMax=<бюджет>M, MemorySwapMax=0. node-2 не проходит через vm-deploy, поэтому
# шаг повторяется здесь: с measured бюджет мягкий, и без общего потолка ядро выбирало бы жертву
# по всей машине вместо контейнера песочницы. У node-2 2 vCPU / 16 ГБ: 14 ГБ песочницам,
# ~2 ГБ остаются системным контейнерам (ОС, API, PostgreSQL standby, Caddy).
# node-1 остаётся основной.
install_sandbox_slice_node2(){
  local slice="webnestdev-sandbox.slice"
  local limit_mb="${SANDBOX_SLICE_MEMORY_MB:-14336}"
  case "$limit_mb" in
    ""|*[!0-9]*|0) log "slice: неверный SANDBOX_SLICE_MEMORY_MB=$limit_mb"; return 1 ;;
  esac
  if [ "$limit_mb" -lt 256 ] || [ "$limit_mb" -gt 16384 ]; then
    log "slice: SANDBOX_SLICE_MEMORY_MB=$limit_mb вне разумных пределов (256..16384)"; return 1
  fi
  local applied
  applied=$(ssh2 "sudo -n systemctl show -p MemoryMax --value '$slice' 2>/dev/null" || true)
  if [ "$applied" = "$((limit_mb * 1024 * 1024))" ]; then
    log "slice на node-2 уже с MemoryMax=${limit_mb}M"
    return 0
  fi
  log "ставлю $slice на node-2 (MemoryMax=${limit_mb}M, MemorySwapMax=0)"
  printf '[Unit]\nDescription=Memory ceiling for WebNestDev sandbox containers\nBefore=slices.target\n\n[Slice]\nMemoryAccounting=yes\nMemoryMax=%sM\nMemorySwapMax=0\n' "$limit_mb" \
    | ssh2_stdin "sudo -n tee '/etc/systemd/system/$slice' >/dev/null" || return 1
  ssh2 "sudo -n systemctl daemon-reload" || return 1
  applied=$(ssh2 "sudo -n systemctl show -p MemoryMax --value '$slice' 2>/dev/null" || true)
  if [ "$applied" != "$((limit_mb * 1024 * 1024))" ]; then
    log "slice: $slice не применил MemoryMax=${limit_mb}M (получено: ${applied:-пусто})"
    return 1
  fi
  return 0
}

#
# Swap на node-2. Пункт 2 чек-листа запуска (4 ГБ файл, `vm.swappiness=10`) был сделан руками
# только на node-1: cloud-образ swap не создаёт, а node-2 не проходит через vm-deploy, поэтому
# на ней его не было вообще — и молча, потому что проверка swap в `health/thresholds.ts` при
# отсутствии swap отвечает `ok: true` («не применимо»). Swap — страховка, а не память: под
# давлением ядро вытесняет холодные страницы вместо OOM-killer'а, который на 3,8 ГБ выбрал бы
# жертву по всей машине (API, PostgreSQL standby), а не контейнер. Песочницы swap не получают:
# у slice `MemorySwapMax=0`, и этот шаг его не меняет.
install_swap_node2(){
  local mb="$NODE2_SWAP_MB"
  local file=/swapfile
  local sysctl_file=/etc/sysctl.d/99-webnestdev.conf
  local expected="vm.swappiness=10
vm.vfs_cache_pressure=50"
  local size_bytes free_mb total_kb swappiness

  case "$mb" in
    ""|*[!0-9]*) log "swap: неверный NODE2_SWAP_MB=$mb"; return 1 ;;
  esac
  if [ "$mb" -lt 1024 ] || [ "$mb" -gt 16384 ]; then
    log "swap: NODE2_SWAP_MB=$mb вне разумных пределов (1024..16384)"; return 1
  fi

  total_kb=$(ssh2 "awk '/^SwapTotal:/{print \$2}' /proc/meminfo" || true)
  case "${total_kb:-}" in ''|*[!0-9]*) total_kb=0 ;; esac

  # Файл другого размера не пересоздаю: это решение хоста, а не выкатки.
  if [ "$total_kb" -eq 0 ] && ssh2 "test -f $file"; then
    size_bytes=$(ssh2 "stat -c %s $file" || true)
    case "${size_bytes:-}" in
      ""|*[!0-9]*) log "swap: не удалось прочитать размер $file"; return 1 ;;
    esac
    if [ "$size_bytes" != "$((mb * 1024 * 1024))" ]; then
      log "swap: $file уже есть, но размер $((size_bytes / 1024 / 1024)) МБ вместо ${mb} МБ — не трогаю"
      return 1
    fi
  elif [ "$total_kb" -eq 0 ]; then
    free_mb=$(ssh2 "df -Pm / | awk 'NR==2{print \$4}'" || true)
    case "${free_mb:-}" in
      ""|*[!0-9]*) log "swap: не удалось прочитать свободное место на node-2"; return 1 ;;
    esac
    if [ "$free_mb" -lt "$((mb + 2048))" ]; then
      log "swap: свободно ${free_mb} МБ — для ${mb} МБ swap нужен ещё запас 2 ГБ"; return 1
    fi
    log "создаю $file на ${mb} МБ на node-2"
    # fallocate на ext4 мгновенный (dd тех же 4 ГБ на NBS шёл 2 м 17 с и растянул бы каждую
    # выкатку на новой ноде); dd — запасной путь для ФС без поддержки fallocate.
    ssh2 "sudo -n fallocate -l ${mb}M $file || sudo -n dd if=/dev/zero of=$file bs=1M count=$mb status=none" || return 1
    ssh2 "sudo -n chmod 600 $file && sudo -n mkswap $file >/dev/null" || return 1
  fi

  if [ "$total_kb" -gt 0 ] && ! ssh2 "grep -q '^$file' /proc/swaps"; then
    log "swap на node-2 уже есть ($((total_kb / 1024)) МБ), но не $file — не трогаю"
    return 0
  fi
  if [ "$total_kb" -gt 0 ]; then
    log "swap на node-2 уже включён: $((total_kb / 1024)) МБ"
  else
    # Подпись могла остаться от прошлой попытки: сначала пробуем включить как есть.
    ssh2 "sudo -n chmod 600 $file && { sudo -n swapon $file >/dev/null 2>&1 || { sudo -n mkswap $file >/dev/null && sudo -n swapon $file; }; }" || return 1
    log "swap на node-2 включён: ${mb} МБ"
  fi

  # Запись в fstab — часть настройки: без неё swap живёт до перезагрузки, и пропуск вернётся.
  if ! ssh2 "grep -qE '^[[:space:]]*$file[[:space:]]' /etc/fstab"; then
    log "добавляю $file в fstab на node-2"
    ssh2 "sudo -n cp /etc/fstab /etc/fstab.bak-webnestdev" || return 1
    printf '%s none swap sw 0 0\n' "$file" | ssh2_stdin "sudo -n tee -a /etc/fstab >/dev/null" || return 1
  fi

  if [ "$(ssh2 "cat $sysctl_file 2>/dev/null" || true)" != "$expected" ]; then
    log "ставлю $sysctl_file на node-2 (vm.swappiness=10)"
    printf '%s\n' "$expected" | ssh2_stdin "sudo -n tee $sysctl_file >/dev/null" || return 1
    ssh2 "sudo -n sysctl -q vm.swappiness=10 vm.vfs_cache_pressure=50" || return 1
  fi

  swappiness=$(ssh2 "cat /proc/sys/vm/swappiness" || true)
  [ "$swappiness" = "10" ] || { log "swap: vm.swappiness=$swappiness, ожидалось 10"; return 1; }
  ssh2 "grep -q '^$file' /proc/swaps" || { log "swap: $file не активен после настройки"; return 1; }
  ssh2 "grep -qE '^[[:space:]]*$file[[:space:]]' /etc/fstab" || { log "swap: $file не записан в fstab"; return 1; }
  return 0
}

#
# Предел логов Docker на node-2. Тот же шаг, что делает vm-deploy на первой ноде: compose
# ограничивает только свои сервисы, а песочницы и предпросмотры создаются через `docker run`
# и наследуют лишь дефолт демона. node-2 не проходит через vm-deploy, поэтому шаг повторён
# здесь; применяется он только при реальном изменении, потому что перезапускает Docker.
DOCKER_LOG_MAX_SIZE="${DOCKER_LOG_MAX_SIZE:-10m}"
DOCKER_LOG_MAX_FILES="${DOCKER_LOG_MAX_FILES:-2}"
install_docker_log_limits_node2(){
  local current merged
  current=$(ssh2 "sudo -n cat /etc/docker/daemon.json 2>/dev/null" || true)
  merged=$(printf '%s\n' "${current:-{\}}" | python3 - "$DOCKER_LOG_MAX_SIZE" "$DOCKER_LOG_MAX_FILES" <<'PY'
import json, sys
size, files = sys.argv[1], sys.argv[2]
raw = sys.stdin.read().strip() or "{}"
try:
    data = json.loads(raw)
except ValueError:
    print("INVALID")
    raise SystemExit(0)
if not isinstance(data, dict):
    print("INVALID")
    raise SystemExit(0)
opts = data.get("log-opts")
if not isinstance(opts, dict):
    opts = {}
if (data.get("log-driver") == "json-file"
        and str(opts.get("max-size")) == size
        and str(opts.get("max-file")) == str(files)):
    print("SAME")
    raise SystemExit(0)
opts["max-size"] = size
opts["max-file"] = str(files)
data["log-driver"] = "json-file"
data["log-opts"] = opts
print("CHANGED")
print(json.dumps(data, indent=2, sort_keys=True))
PY
  ) || { log "логи Docker на node-2: daemon.json не прочитан — не трогаю"; return 0; }
  case "$merged" in
    SAME)
      log "логи Docker на node-2: предел уже стоит (max-size=$DOCKER_LOG_MAX_SIZE, max-file=$DOCKER_LOG_MAX_FILES)"
      return 0
      ;;
    INVALID)
      log "логи Docker на node-2: daemon.json не разобран как объект JSON — не трогаю"
      return 0
      ;;
  esac
  local json check=/tmp/webnestdev-daemon.json.check
  json=$(printf '%s\n' "$merged" | tail -n +2)
  if [ -z "$json" ]; then
    log "логи Docker на node-2: пустой результат слияния — не трогаю"
    return 0
  fi
  printf '%s\n' "$json" | ssh2_stdin "sudo -n tee $check >/dev/null" || {
    log "логи Docker на node-2: не смог записать проверочный файл"; return 0;
  }
  if ! ssh2 "sudo -n dockerd --validate --config-file $check" >/dev/null 2>&1; then
    if ssh2 "sudo -n dockerd --help 2>&1 | grep -q -- '--validate'"; then
      log "логи Docker на node-2: dockerd отверг конфигурацию — не меняю"
      ssh2 "sudo -n rm -f $check" || true
      return 0
    fi
  fi
  if ssh2 "sudo -n test -f /etc/docker/daemon.json"; then
    ssh2 "sudo -n cp -a /etc/docker/daemon.json /etc/docker/daemon.json.bak.logs.$(date -u +%Y%m%dT%H%M%SZ)" || {
      log "логи Docker на node-2: не смог сделать копию daemon.json — не меняю"
      ssh2 "sudo -n rm -f $check" || true
      return 0
    }
  fi
  printf '%s\n' "$json" | ssh2_stdin "sudo -n tee /etc/docker/daemon.json >/dev/null" || {
    log "логи Docker на node-2: не смог записать daemon.json"; return 0;
  }
  ssh2 "sudo -n rm -f $check" || true
  log "логи Docker на node-2: предел записан; перезапускаю Docker"
  ssh2 "sudo -n systemctl restart docker" || { log "логи Docker на node-2: Docker не перезапустился"; return 1; }
  local i
  for i in $(seq 1 30); do
    if ssh2 "docker info >/dev/null 2>&1"; then
      log "логи Docker на node-2: демон поднялся"
      return 0
    fi
    sleep 1
  done
  log "логи Docker на node-2: демон не поднялся за 30 с"
  return 1
}

# node-2 не проходит через vm-deploy, поэтому runtime песочницы здесь проверяется отдельно.
# 04.12.2026 на node-2 бинарь runsc был установлен, но не зарегистрирован в daemon.json: каждая
# песочница падала с «unknown or invalid runtime name: runsc», а /api/ready при этом отвечал ok —
# проверка монтирования считает это ошибкой docker, а не расхождением путей.
ensure_runsc_node2(){
  if ssh2 "docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q '\"runsc\"'"; then
    log "node-2: Docker знает runtime runsc"
    return 0
  fi
  if ! ssh2 "test -x /usr/local/bin/runsc"; then
    log "node-2: Docker не знает runsc, а /usr/local/bin/runsc нет — песочницы на node-2 не запустятся"
    return 1
  fi
  log "node-2: runsc установлен, но не зарегистрирован — регистрирую"
  run ssh2 "sudo -n /usr/local/bin/runsc install --runtime=runsc >/dev/null 2>&1" || return 1
  run ssh2 "sudo -n systemctl reload docker" || true
  if ssh2 "docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q '\"runsc\"'"; then
    log "node-2: Docker знает runtime runsc"
    return 0
  fi
  log "node-2: reload не подхватил runsc — перезапускаю Docker (контейнеры кратко остановятся)"
  run ssh2 "sudo -n systemctl restart docker" || return 1
  sleep 5
  if ssh2 "docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q '\"runsc\"'"; then
    log "node-2: Docker знает runtime runsc после перезапуска"
    return 0
  fi
  log "node-2: Docker так и не зарегистрировал runsc"
  return 1
}

# Swap и slice — до `up -d`: сервер стартует уже с SANDBOX_CGROUP_PARENT, и первая же команда
# должна попасть в ограниченный cgroup, а не в корневой.
if [ "$DRY_RUN" = "1" ]; then
  log "dry-run: swap и slice на node-2 не ставлю"
else
  install_swap_node2 || { log "swap на node-2 не настроен — выкатка не завершена"; exit 1; }
  install_sandbox_slice_node2 || { log "slice на node-2 не установлен — выкатка не завершена"; exit 1; }
  install_docker_log_limits_node2 || { log "предел логов Docker на node-2 не применён — выкатка не завершена"; exit 1; }
  ensure_runsc_node2 || { log "runsc на node-2 не зарегистрирован — выкатка не завершена"; exit 1; }
fi

log "пересоздаю на node-2: $NODE2_SERVICES (включая Caddy, чтобы обновился и образ)"
# Сеть функций не создаётся compose: без неё первый же вызов функции упал бы на `--network`.
run ssh2 "docker network inspect '$FUNCTIONS_NETWORK' >/dev/null 2>&1 || docker network create --driver bridge --label webnestdev.functions=1 '$FUNCTIONS_NETWORK'"
if [ "$DRY_RUN" != "1" ]; then
  if [ "$(ssh2 "docker network inspect -f '{{.EnableIPv6}}' '$FUNCTIONS_NETWORK' 2>/dev/null" || true)" = "true" ]; then
    log "сеть функций $FUNCTIONS_NETWORK включает IPv6 — правила хоста закрывают только IPv4"; exit 1
  fi
  if [ "$(ssh2 "docker network inspect -f '{{.Driver}}' '$FUNCTIONS_NETWORK' 2>/dev/null" || true)" != "bridge" ]; then
    log "сеть функций $FUNCTIONS_NETWORK должна быть bridge"; exit 1
  fi
fi
run ssh2 "cd '$NODE2_APP_DIR' && FUNCTIONS_DOCKER_NETWORK='$FUNCTIONS_NETWORK' WEBNESTDEV_IMAGE='$IMAGE_REF' $(compose_cmd) up -d --no-build --no-deps $NODE2_SERVICES"

# Legacy postgres на node-2: тот же дефект, что и на первой ноде, — после `up` он мог остаться
# в работе с прошлой ручной выкатки.
if [ "$DRY_RUN" != "1" ]; then
  legacy=$(ssh2 "cd '$NODE2_APP_DIR' && $(compose_cmd) ps -q postgres 2>/dev/null | head -1" || true)
  if [ -n "$legacy" ] && [ "$(ssh2 "docker inspect -f '{{.State.Running}}' '$legacy' 2>/dev/null" || true)" = "true" ]; then
    log "legacy postgres на node-2 работает — останавливаю"
    run ssh2 "cd '$NODE2_APP_DIR' && $(compose_cmd) stop postgres >/dev/null"
  fi
fi

# Caddy перед сервисом не пересоздаётся: его конфигурация могла измениться, а bind-mount держит
# старый inode. Перечитывание без перерыва, при отказе — перезапуск контейнера.
if ssh2 "test -f '$NODE2_APP_DIR/Caddyfile'"; then
  log "перечитываю Caddyfile на node-2"
  run ssh2 "cd '$NODE2_APP_DIR' && $(compose_cmd) exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null || $(compose_cmd) restart caddy >/dev/null" || \
    log "Caddy на node-2 не перечитал конфигурацию — проверьте docker compose logs caddy"
fi

# Таймер reload нужен и на второй ноде: иначе custom-домен, добавленный через API node-1,
# останется в общем файле, но Caddy node-2 не увидит его до следующей выкатки. Скрипты
# установщика берём из репозитория node-1, потому что на node-2 лежит только compose/образ.
install_caddy_reload_node2(){
  local src="$CADDY_RELOAD_SRC"
  local file
  for file in caddy-reload.sh webnestdev-caddy-reload.service webnestdev-caddy-reload.timer install-caddy-reload.sh; do
    [ -f "$src/$file" ] || { log "в $src нет $file — таймер reload на node-2 не установлен"; return 0; }
  done
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: установил бы webnestdev-caddy-reload.timer на node-2"
    return 0
  fi
  log "устанавливаю таймер reload Caddy на node-2"
  ssh2 "mkdir -p '$NODE2_APP_DIR/deploy/ha'" || return 0
  for file in caddy-reload.sh webnestdev-caddy-reload.service webnestdev-caddy-reload.timer install-caddy-reload.sh; do
    ssh2_stdin "cat > '$NODE2_APP_DIR/deploy/ha/$file'" < "$src/$file" || {
      log "не удалось передать $file на node-2 — таймер reload не установлен"
      return 0
    }
  done
  ssh2 "cd '$NODE2_APP_DIR/deploy/ha' && sudo -n env APP_DIR='$NODE2_APP_DIR' COMPOSE_ENV_FILES='$NODE2_ENV_FILES' CUSTOM_DOMAINS_CADDY_DIR='${CUSTOM_DOMAINS_CADDY_DIR:-/var/lib/webnestdev/data/caddy-custom}' CADDY_DATA_HOST_DIR='${CADDY_DATA_HOST_DIR:-/var/lib/webnestdev/data/caddy-data}' bash ./install-caddy-reload.sh" || \
    log "таймер reload на node-2 не установлен (нужен sudo -n) — установите deploy/ha/install-caddy-reload.sh вручную"
}

#
# Владелец проектных каталогов и временных каталогов секретов нужен каждой ноде: предпросмотр и
# команды проекта запускаются на той машине, которая приняла запрос. Установка жила только в
# vm-deploy.sh (node-1), поэтому на node-2 таймер мог оставаться старым или отсутствовать — и
# тогда на этой ноде шли `EACCES` на `.secret-runtime*` и `EPERM` на node_modules, хотя выкатка
# была зелёной. Установка идемпотентна, API не перезапускает и сразу делает один прогон.
# Скрипты берём из того же каталога deploy/ha, что и таймер reload Caddy.
install_sandbox_ownership_node2(){
  local src="$CADDY_RELOAD_SRC"
  local file
  for file in sandbox-ownership.sh webnestdev-sandbox-ownership.service webnestdev-sandbox-ownership.timer install-sandbox-ownership.sh; do
    [ -f "$src/$file" ] || { log "в $src нет $file — владелец каталогов на node-2 не обновлён"; return 0; }
  done
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: установил бы webnestdev-sandbox-ownership на node-2"
    return 0
  fi
  log "устанавливаю нормализатор владельца каталогов на node-2"
  ssh2 "mkdir -p '$NODE2_APP_DIR/deploy/ha'" || return 0
  for file in sandbox-ownership.sh webnestdev-sandbox-ownership.service webnestdev-sandbox-ownership.timer install-sandbox-ownership.sh; do
    ssh2_stdin "cat > '$NODE2_APP_DIR/deploy/ha/$file'" < "$src/$file" || {
      log "не удалось передать $file на node-2 — владелец каталогов не обновлён"
      return 0
    }
  done
  ssh2 "cd '$NODE2_APP_DIR/deploy/ha' && sudo -n bash ./install-sandbox-ownership.sh" || \
    log "владелец каталогов на node-2 не установлен (нужен sudo -n) — установите deploy/ha/install-sandbox-ownership.sh вручную"
}
install_sandbox_ownership_node2

# HA-код должен быть не только на node-1: иначе после падения первой ноды
# node-2 поднимет старый контроллер. Ошибка здесь — ошибка выкатки.
if [ "$DRY_RUN" = "1" ]; then
  log "dry-run: HA-код node-2 не устанавливаю"
else
  install_ha_node2 || { log "HA-код node-2 не установлен"; exit 1; }
  if [ "$REMOTE_SYNC_ONLY" = "1" ]; then
    log "REMOTE_SYNC_ONLY=1 — PostgreSQL TLS на node-2 не трогаю (ключи PKI есть только на node-1)"
  else
    sync_pg_tls || { log "PostgreSQL TLS на node-2 не применён"; exit 1; }
  fi
fi

# Runner на node-2: тот же шаг, что и на первой ноде, но скрипт выполняется на второй машине.
if [ -n "$runner_script" ] && [ "$DRY_RUN" != "1" ]; then
  log "обновляю runner на node-2"
  # Runner создаёт контейнеры на этой же машине: без родителя они шли бы мимо MemoryMax,
  # который к этому моменту уже применён (шаг slice выше).
  if ! ssh2_stdin "IMAGE_REF='$IMAGE_REF' SANDBOX_CGROUP_PARENT='webnestdev-sandbox.slice' bash -s" < "$runner_script"; then
    log "runner на node-2 не обновился — выкатка не завершена"
    exit 1
  fi
fi
[ "$runner_owned" = "1" ] && rm -f "$runner_script"

# Проверка: вторая нода должна отвечать и работать именно на выкаченной сборке. Только после
# этого выкатку можно считать состоявшейся — иначе при падении первой ноды поднимется старая.
expected=$(printf '%s' "$IMAGE_REF" | sed -n 's/.*:sha-\([0-9a-fA-F]\{7,\}\)$/\1/p')
if [ "$DRY_RUN" = "1" ]; then
  log "dry-run: проверка $NODE2_HEALTH_URL пропущена"
  exit 0
fi
build=""
for _ in $(seq 1 "$NODE2_HEALTH_TRIES"); do
  build=$(ssh2 "curl -fsS --max-time 5 '$NODE2_HEALTH_URL' 2>/dev/null" | sed -n 's/.*"build":"\([^"]*\)".*/\1/p' || true)
  [ -n "$build" ] && break
  sleep 2
done
if [ -z "$build" ]; then
  log "node-2 не ответила на $NODE2_HEALTH_URL — при падении первой ноды вторая поднимет неизвестное состояние"
  exit 1
fi
if [ -n "$expected" ] && [ "${build#"$expected"}" = "$build" ]; then
  log "node-2 работает на сборке $build, а выкатывали $expected"
  exit 1
fi

#
# Уборка на node-2: образы и логи.
#
# node-1 чистит образы сам внутри каждой выкатки (`KEEP_IMAGES`), а вторая нода до 10.11.2026
# обновлялась вручную и не чистилась ни разу: там лежали четыре образа сервера по 1.45 ГБ
# и 1.45 ГБ кеша сборки при диске 19 ГБ (с 18.12.2026 диск node-2 — 100 ГБ). Скрипт пересылается
# на node-2 один раз и запускается
# дважды — `prune` (образы) и `housekeeping` (логи), поэтому правило «текущая и предыдущая
# версия» остаётся тем же, что на первой ноде. Ошибка уборки не отменяет выкатку: сервис уже
# проверен, а место — состояние хоста.
if [ -n "$DEPLOY_SCRIPT_SRC" ] && [ -f "$DEPLOY_SCRIPT_SRC" ]; then
  if [ "$DRY_RUN" = "1" ]; then
    log "dry-run: уборку образов и логов на node-2 пропускаю"
  else
    remote_script="/tmp/.webnestdev-maintenance.$$.sh"
    ssh2_stdin "umask 077; cat > '$remote_script'" < "$DEPLOY_SCRIPT_SRC"
    log "убираю старые образы на node-2 (оставляю $KEEP_IMAGES версий)"
    ssh2 "MODE='prune' APP_DIR='$NODE2_APP_DIR' KEEP_IMAGES='$KEEP_IMAGES' IMAGE_REPO_PATTERN='$IMAGE_REPO_PATTERN' bash '$remote_script'" || \
      log "уборка образов на node-2 не удалась — место на диске не освободилось"
    log "чищу логи node-2 (journald и glusterfs)"
    ssh2 "MODE='housekeeping' APP_DIR='$NODE2_APP_DIR' bash '$remote_script'" || \
      log "ротация логов на node-2 не отработала"
    # Фильтр исходящей сети (5.1) на второй ноде: до этого правила ставились только на первой,
    # и превью, попавшее на node-2, могло ходить наружу мимо прокси. Скрипт тот же, решение о
    # включении — в EGRESS_MODE/EGRESS_ENFORCE на самой ноде.
    log "применяю правила egress на node-2"
    # Скрипт передаётся тем же способом, что и в первую ноду: в base64, а не чекаутом на node-2 —
    # там лежит только compose и образ, и старый скрипт правил тихо расходился бы с кодом.
    if [ -z "$EGRESS_FIREWALL_B64" ]; then
      if [ -f "$EGRESS_SCRIPT_SRC" ]; then
        EGRESS_FIREWALL_B64=$(base64 -w0 "$EGRESS_SCRIPT_SRC")
      else
        log "egress-firewall.sh не найден ($EGRESS_SCRIPT_SRC) — правила на node-2 не ставлю"; exit 6
      fi
    fi
    # У node-2 нет .env: без COMPOSE_ENV_FILES `docker compose config/exec` в MODE=egress
    # возвращает пустоту, проверка считает прокси мёртвым и снимает уже поставленные правила.
    node2_compose_envs=$(printf '%s' "$NODE2_ENV_FILES" | tr ' ' ',')
    ssh2 "MODE='egress' APP_DIR='$NODE2_APP_DIR' COMPOSE_ENV_FILES='$node2_compose_envs' FUNCTIONS_DOCKER_NETWORK='$FUNCTIONS_NETWORK' EGRESS_FIREWALL_B64='$EGRESS_FIREWALL_B64' bash '$remote_script'" || {
      log "правила egress на node-2 не применены — выкатка не принята"; exit 6
    }
    ssh2 "rm -f '$remote_script'" || true
  fi
else
  log "скрипт выкатки не передан — уборку на node-2 не делаю"
fi
log "node-2 готова: сборка $build отвечает на /api/ready"
