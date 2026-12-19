#!/usr/bin/env bash
#
# Резервная копия PostgreSQL: дамп, загрузка в S3-совместимое хранилище, проверка свежести
# и учебное восстановление в отдельную базу.
#
# Скрипт выполняется НА ВМ (в том числе через `ssh … "bash -s" < deploy/scripts/pg-backup.sh`).
# Поддерживаются оба варианта PostgreSQL:
#   * container — база в compose-сервисе `postgres` (прежняя схема);
#   * system    — системный кластер на хосте (текущая схема node-1, порт 5433).
# Клиент pg_dump/pg_restore должен быть той же мажорной версии, что сервер. Загрузку и проверку
# суммы делает `server/dist/scripts/postgres-backup.js` внутри контейнера сервера — там есть
# S3-клиент и ключи хранилища.
#
# Режимы:
#   MODE=backup        снять дамп, проверить целостность, загрузить, обновить latest.json
#   MODE=check         проверить, что последний бэкап не старше BACKUP_MAX_AGE_HOURS и его размер
#                      совпадает с манифестом (ничего не скачивает)
#   MODE=restore-drill скачать последний бэкап, восстановить в базу restore_check_<время>,
#                      проверить таблицы и удалить её (KEEP_RESTORE_DB=1 — оставить для разбора)
#   MODE=setup         поставить локальные systemd-таймеры (нужен root): ежедневный бэкап,
#                      ежедневная проверка свежести и учебное восстановление раз в месяц
#
# Локальные таймеры не зависят от GitHub Actions: их ставит `MODE=setup` на каждой ноде,
# а работают они только на текущей primary (на standby шаг пропускается).
#
# Переменные:
#   APP_DIR=~/webnestdev/src       каталог с docker-compose.yml и .env (при запуске не из
#                                  setup ищется также в /home/Misha/webnestdev/src и
#                                  /home/ubuntu/webnestdev/src)
#   COMPOSE_FILE=docker-compose.yml
#   SERVICE=webnestdev-server      сервис, внутри которого живёт S3-клиент
#   PG_SERVICE=postgres            сервис базы в container-режиме
#   PG_MODE=auto                   auto | container | system
#   PG_PORT=5433                   порт системного кластера
#   PG_DB=webnestdev               имя рабочей базы в system-режиме
#   BACKUP_MAX_AGE_HOURS=30        предел возраста для MODE=check
#   RESTORE_DB_PREFIX=restore_check
#   KEEP_RESTORE_DB=0              не удалять учебную базу после восстановления
#
# Код возврата: 0 — успех (в том числе «бэкап уже идёт»), 1 — ошибка, 2 — неверный MODE.
set -Eeuo pipefail
umask 077

MODE="${1:-${MODE:-backup}}"
if [ -z "${APP_DIR:-}" ]; then
  for dir in "$HOME/webnestdev/src" /home/Misha/webnestdev/src /home/ubuntu/webnestdev/src; do
    [ -d "$dir" ] && { APP_DIR="$dir"; break; }
  done
  APP_DIR="${APP_DIR:-$HOME/webnestdev/src}"
fi
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
# Обычно compose сам читает `.env`; на node-2 его нет, а общие значения лежат в двух
# явных файлах. Их можно передать снаружи, иначе скрипт найдёт их рядом с compose.
COMPOSE_ENV_FILES="${COMPOSE_ENV_FILES:-}"
SERVICE="${SERVICE:-webnestdev-server}"
PG_SERVICE="${PG_SERVICE:-postgres}"
PG_MODE="${PG_MODE:-auto}"        # auto | container | system
PG_PORT="${PG_PORT:-5433}"        # порт системного кластера на хосте
BACKUP_MAX_AGE_HOURS="${BACKUP_MAX_AGE_HOURS:-30}"
RESTORE_DB_PREFIX="${RESTORE_DB_PREFIX:-restore_check}"
KEEP_RESTORE_DB="${KEEP_RESTORE_DB:-0}"

TMP=""
SCRATCH=""
PG_DB=""
PG_USER=""
SELF=/usr/local/sbin/webnestdev-pg-backup
DB_IDENT='^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$'

log() { printf '[pg-backup] %s\n' "$*" >&2; }
fail() { log "ОШИБКА: $*"; exit 1; }

dc() {
  local args=(-f "$COMPOSE_FILE") file
  # На node-2 контейнеры подняты с override-файлом; без него compose может не найти сервис.
  if [ "$COMPOSE_FILE" = docker-compose.yml ] && [ -f docker-compose.override.yml ]; then
    args+=(-f docker-compose.override.yml)
  fi
  for file in ${COMPOSE_ENV_FILES:-}; do args+=(--env-file "$file"); done
  docker compose "${args[@]}" "$@"
}

dc_exec() { dc exec -T "$@"; }

# Общие операции с базой. В container-режиме они идут через compose-сервис postgres,
# в system-режиме — через локальный superuser postgres и отдельный порт кластера.
pg_psql() {
  if [ "$PG_MODE" = container ]; then
    dc_exec "$PG_SERVICE" psql -U "$PG_USER" "$@"
  else
    sudo -n -u postgres psql -p "$PG_PORT" -U postgres "$@"
  fi
}

pg_dump_db() {
  if [ "$PG_MODE" = container ]; then
    dc_exec "$PG_SERVICE" sh -lc \
      'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-privileges --lock-wait-timeout=30s' \
      < /dev/null
  else
    sudo -n -u postgres pg_dump -p "$PG_PORT" -U postgres -d "$PG_DB" \
      --format=custom --no-owner --no-privileges --lock-wait-timeout=30s
  fi
}

pg_restore_list() {
  if [ "$PG_MODE" = container ]; then
    dc_exec "$PG_SERVICE" pg_restore -l
  else
    sudo -n -u postgres pg_restore -p "$PG_PORT" -U postgres -l
  fi
}

pg_restore_db() {
  local db="$1"
  if [ "$PG_MODE" = container ]; then
    dc_exec "$PG_SERVICE" pg_restore -U "$PG_USER" -d "$db" --no-owner --no-privileges --exit-on-error
  else
    sudo -n -u postgres pg_restore -p "$PG_PORT" -U postgres -d "$db" \
      --no-owner --no-privileges --exit-on-error
  fi
}

cleanup() {
  if [ -n "${SCRATCH:-}" ] && [ "$KEEP_RESTORE_DB" != "1" ] && [ -n "${PG_USER:-}" ]; then
    pg_psql -d postgres -v ON_ERROR_STOP=1 \
      -c "DROP DATABASE IF EXISTS \"$SCRATCH\" WITH (FORCE)" < /dev/null >/dev/null 2>&1 || true
  fi
  if [ -n "${TMP:-}" ]; then rm -rf "$TMP"; fi
}
trap cleanup EXIT

[ -d "$APP_DIR" ] || fail "каталог развёртывания не найден: $APP_DIR"
cd "$APP_DIR"
command -v docker >/dev/null 2>&1 || fail "docker не найден на этой машине"
docker compose version >/dev/null 2>&1 || fail "docker compose недоступен"
if [ -z "$COMPOSE_ENV_FILES" ] && [ ! -f .env ] && [ -f runtime.env ] && [ -f node2.env ]; then
  COMPOSE_ENV_FILES="runtime.env node2.env"
fi

# auto выбирает контейнер, только если compose-сервис postgres действительно запущен.
# В текущей схеме node-1 контейнер остановлен, поэтому будет выбран системный кластер.
case "$PG_MODE" in
  auto)
    if dc ps --status running --services 2>/dev/null | grep -Fxq "$PG_SERVICE"; then
      PG_MODE=container
    else
      PG_MODE=system
    fi
    ;;
  container|system) ;;
  *)
    fail "неизвестный PG_MODE=$PG_MODE (ожидается auto, container или system)"
    ;;
esac
log "PostgreSQL mode: $PG_MODE"

# Один бэкап за раз: две одновременные загрузки не опасны, но засоряют хранилище и мешают
# журналу. Занятая блокировка — это не ошибка: следующий запуск просто не нужен.
if [ "$MODE" = "backup" ]; then
  command -v flock >/dev/null 2>&1 || fail "flock не найден: без него нельзя гарантировать один бэкап за раз"
  # Имя с uid: root из systemd и ручной запуск от Misha не должны делить файл в /tmp —
  # при protected_regular root не может открыть чужой файл в /tmp (проверено 19.12.2026).
  exec 9>"${TMPDIR:-/tmp}/webnestdev-pg-backup-$(id -u).lock"
  if ! flock -n 9; then
    log "бэкап уже выполняется — этот запуск пропущен"
    exit 0
  fi
fi

read_database() {
  # Скрипт приходит по SSH через `bash -s`, то есть сам является stdin. Любой `docker compose
  # exec -T` без явного stdin вычитывает остаток скрипта, и оболочка молча доходит до EOF:
  # режим завершается с кодом 0, ничего не сделав. Поэтому у служебных вызовов stdin закрыт.
  if [ "$PG_MODE" = container ]; then
    PG_DB=$(dc_exec "$PG_SERVICE" sh -lc 'printf %s "${POSTGRES_DB:?}"' < /dev/null) || fail "не удалось прочитать POSTGRES_DB"
    PG_USER=$(dc_exec "$PG_SERVICE" sh -lc 'printf %s "${POSTGRES_USER:?}"' < /dev/null) || fail "не удалось прочитать POSTGRES_USER"
  else
    # Для системного кластера дамп и восстановление делает локальный superuser postgres;
    # имя рабочей базы можно переопределить через PG_DB.
    PG_DB="${PG_DB:-webnestdev}"
    PG_USER=postgres
  fi
  [[ "$PG_DB" =~ $DB_IDENT ]] || fail "некорректное имя базы: $PG_DB"
  [[ "$PG_USER" =~ $DB_IDENT ]] || fail "некорректное имя пользователя базы: $PG_USER"
  if [ "$PG_MODE" = system ]; then
    local exists
    exists=$(pg_psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$PG_DB'" < /dev/null) \
      || fail "не удалось проверить существование базы $PG_DB в системном кластере"
    [ "$exists" = "1" ] || fail "база $PG_DB не найдена в системном кластере (порт $PG_PORT)"
  fi
}

database_bytes() {
  local raw
  raw=$(pg_psql -d "$PG_DB" -tAc 'SELECT pg_database_size(current_database())' < /dev/null) \
    || fail "не удалось узнать размер базы"
  raw=$(printf '%s' "$raw" | tr -d '[:space:]')
  [[ "$raw" =~ ^[0-9]+$ ]] || fail "база вернула некорректный размер: $raw"
  printf '%s' "$raw"
}

# Таймеры стоят на обеих нодах, а дамп и учебное восстановление идут только на текущей
# primary: на standby нет смысла снимать дамп и нельзя создавать учебную базу. Без этой
# защиты после switchover обе ноды делали бы бэкап и мешали друг другу.
require_primary() {
  local role
  role=$(sudo -n -u postgres psql -p "$PG_PORT" -Atc 'select pg_is_in_recovery();' 2>/dev/null || echo unknown)
  if [ "$role" != f ]; then
    log "узел не primary (in_recovery=$role) — шаг пропущен"
    exit 0
  fi
}

require_root() {
  [ "$(id -u)" = 0 ] || fail "нужен root: sudo $SELF setup"
}

setup_timers() {
  require_root
  # Установленная копия запускает саму себя из systemd; при первом запуске копируем скрипт.
  if [ "$(readlink -f "$0")" != "$(readlink -f "$SELF" 2>/dev/null || echo "$SELF")" ]; then
    install -m 0755 "$0" "$SELF"
  fi
  local pg_unit="postgresql@17-main.service"
  cat > /etc/systemd/system/webnestdev-pg-backup.service <<UNIT
[Unit]
Description=WebNestDev PostgreSQL daily logical backup
After=${pg_unit} docker.service
Wants=${pg_unit} docker.service

[Service]
Type=oneshot
Environment=APP_DIR=${APP_DIR}
ExecStart=${SELF} backup
UNIT
  cat > /etc/systemd/system/webnestdev-pg-backup.timer <<UNIT
[Unit]
Description=Daily WebNestDev PostgreSQL logical backup

[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true
RandomizedDelaySec=5m
Unit=webnestdev-pg-backup.service

[Install]
WantedBy=timers.target
UNIT
  cat > /etc/systemd/system/webnestdev-pg-backup-check.service <<UNIT
[Unit]
Description=WebNestDev PostgreSQL backup freshness check
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
Environment=APP_DIR=${APP_DIR}
ExecStart=${SELF} check
UNIT
  cat > /etc/systemd/system/webnestdev-pg-backup-check.timer <<UNIT
[Unit]
Description=Daily WebNestDev PostgreSQL backup freshness check

[Timer]
OnCalendar=*-*-* 10:00:00
Persistent=true
RandomizedDelaySec=10m
Unit=webnestdev-pg-backup-check.service

[Install]
WantedBy=timers.target
UNIT
  cat > /etc/systemd/system/webnestdev-pg-backup-drill.service <<UNIT
[Unit]
Description=WebNestDev PostgreSQL backup restore drill
After=${pg_unit} docker.service
Wants=${pg_unit} docker.service

[Service]
Type=oneshot
Environment=APP_DIR=${APP_DIR}
ExecStart=${SELF} restore-drill
UNIT
  cat > /etc/systemd/system/webnestdev-pg-backup-drill.timer <<UNIT
[Unit]
Description=Monthly WebNestDev PostgreSQL backup restore drill

[Timer]
OnCalendar=*-*-01 04:00:00
Persistent=true
RandomizedDelaySec=30m
Unit=webnestdev-pg-backup-drill.service

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now webnestdev-pg-backup.timer webnestdev-pg-backup-check.timer webnestdev-pg-backup-drill.timer
  log "таймеры установлены: backup 02:30 UTC, check 10:00 UTC, restore-drill 1-го числа 04:00 UTC; APP_DIR=$APP_DIR"
}

free_kb() {
  local value
  value=$(df -Pk "$APP_DIR" | awk 'NR==2 {print $4}')
  [[ "$value" =~ ^[0-9]+$ ]] || fail "не удалось узнать свободное место в $APP_DIR"
  printf '%s' "$value"
}

# Временный дамп и будущая восстановленная база занимают место одновременно. Требуем тройной
# запас: дамп сжатый, но распакованная база больше него, а полный диск на этой ВМ ломает
# Postgres, сборки и запись файлов сразу.
require_space() {
  local bytes="$1" factor="${2:-3}" free need
  free=$(free_kb)
  need=$(( bytes / 1024 * factor + 102400 ))
  if [ "$free" -lt "$need" ]; then
    fail "мало места: свободно ${free} КБ, нужно около ${need} КБ (объект ${bytes} байт, запас ×${factor})"
  fi
}

run_backup() {
  local db_bytes before dump size upload started
  db_bytes=$(database_bytes)
  require_space "$db_bytes"

  TMP=$(mktemp -d "${TMPDIR:-/tmp}/webnestdev-pg-backup.XXXXXX") || fail "не удалось создать временный каталог"
  dump="$TMP/db.dump"
  before=$(free_kb)
  started=$(date +%s)
  log "дамп базы $PG_DB: $((db_bytes / 1024 / 1024)) МБ, свободно $((before / 1024)) МБ"

  if ! pg_dump_db < /dev/null > "$dump"; then
    fail "pg_dump завершился с ошибкой"
  fi

  size=$(wc -c < "$dump" | tr -d '[:space:]')
  [[ "$size" =~ ^[0-9]+$ ]] || fail "не удалось посчитать размер дампа"
  [ "$size" -ge 1024 ] || fail "дамп подозрительно мал: $size байт"
  # `pg_restore -l` читает оглавление архива: это дешёвая проверка, что дамп не обрезан.
  if ! pg_restore_list < "$dump" >/dev/null; then
    fail "дамп не читается pg_restore -l"
  fi

  log "загружаю дамп ($size байт) в хранилище"
  if ! upload=$(dc_exec "$SERVICE" node server/dist/scripts/postgres-backup.js put --database "$PG_DB" < "$dump"); then
    fail "загрузка дампа в хранилище не удалась"
  fi
  case "$upload" in
    *'"ok":true'*) ;;
    *) fail "загрузчик вернул неожиданный ответ: $upload" ;;
  esac
  printf '%s\n' "$upload"
  rm -rf "$TMP"
  TMP=""
  log "бэкап готов за $(( $(date +%s) - started )) с"
}

run_check() {
  log "проверяю свежесть последнего бэкапа базы $PG_DB (предел ${BACKUP_MAX_AGE_HOURS} ч)"
  if ! dc_exec "$SERVICE" node server/dist/scripts/postgres-backup.js check \
    --database "$PG_DB" --max-age-hours "$BACKUP_MAX_AGE_HOURS" < /dev/null; then
    fail "проверка свежести бэкапа не прошла"
  fi
}

run_restore_drill() {
  local manifest key sha bytes tables dump downloaded
  manifest=$(dc_exec "$SERVICE" node server/dist/scripts/postgres-backup.js manifest --database "$PG_DB" < /dev/null) \
    || fail "не удалось прочитать манифест последнего бэкапа"
  key=$(printf '%s' "$manifest" | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
  sha=$(printf '%s' "$manifest" | sed -n 's/.*"sha256":"\([0-9a-f]*\)".*/\1/p')
  bytes=$(printf '%s' "$manifest" | sed -n 's/.*"bytes":\([0-9][0-9]*\).*/\1/p')
  [ -n "$key" ] || fail "в манифесте нет ключа бэкапа"
  [ -n "$sha" ] || fail "в манифесте нет контрольной суммы"
  [[ "$bytes" =~ ^[0-9]+$ ]] || fail "в манифесте нет корректного размера"
  case "$key" in
    */backups/postgres/*) ;;
    *) fail "манифест указывает вне каталога бэкапов: $key" ;;
  esac
  # Распакованная база больше сжатого дампа: для учебного восстановления запас шире.
  require_space "$bytes" 5

  # PID в имени — чтобы два учебных восстановления, начатые в одну секунду, не делили базу.
  SCRATCH="${RESTORE_DB_PREFIX}_$(date -u +%Y%m%d_%H%M%S)_$$"
  [[ "$SCRATCH" =~ ^[A-Za-z0-9_]{1,63}$ ]] || fail "некорректное имя учебной базы: $SCRATCH"
  [ "$SCRATCH" != "$PG_DB" ] || fail "учебная база совпала с рабочей — восстановление отменено"

  log "восстанавливаю $key в $SCRATCH ($bytes байт)"
  pg_psql -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE \"$SCRATCH\"" < /dev/null >/dev/null || fail "не удалось создать учебную базу $SCRATCH"

  # Скачиваем дамп в файл, а не в pipe в pg_restore: `docker compose exec` может вернуть
  # 255 после того, как данные уже отданы (EPIPE на закрытом stdin pg_restore), и pipefail
  # превращал успешное восстановление в ложную ошибку. Файл также позволяет проверить размер.
  TMP=$(mktemp -d "${TMPDIR:-/tmp}/webnestdev-pg-restore.XXXXXX") \
    || fail "не удалось создать временный каталог для восстановления"
  dump="$TMP/db.dump"
  if ! dc_exec "$SERVICE" node server/dist/scripts/postgres-backup.js get --key "$key" --sha256 "$sha" < /dev/null > "$dump"; then
    fail "не удалось скачать бэкап $key"
  fi
  downloaded=$(wc -c < "$dump" | tr -d '[:space:]')
  [ "$downloaded" = "$bytes" ] || fail "скачанный дамп не совпал с размером манифеста: $downloaded != $bytes"

  if ! pg_restore_db "$SCRATCH" < "$dump"; then
    fail "восстановление в $SCRATCH не прошло"
  fi

  tables=$(pg_psql -d "$SCRATCH" -tAc \
    "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')" < /dev/null)
  tables=$(printf '%s' "$tables" | tr -d '[:space:]')
  [[ "$tables" =~ ^[0-9]+$ ]] || fail "не удалось посчитать таблицы в $SCRATCH"
  [ "$tables" -gt 0 ] || fail "в восстановленной базе нет таблиц"

  if [ "$KEEP_RESTORE_DB" = "1" ]; then
    log "восстановление проверено: $tables таблиц; база $SCRATCH оставлена (KEEP_RESTORE_DB=1)"
    SCRATCH=""
  else
    pg_psql -d postgres -v ON_ERROR_STOP=1 \
      -c "DROP DATABASE IF EXISTS \"$SCRATCH\" WITH (FORCE)" < /dev/null >/dev/null || fail "не удалось удалить учебную базу $SCRATCH"
    SCRATCH=""
    log "восстановление проверено: $tables таблиц; учебная база удалена"
  fi
}

case "$MODE" in
  setup) setup_timers ; exit 0 ;;
  backup|check|restore-drill) ;;
  *)
    log "неизвестный MODE=$MODE (ожидается setup, backup, check или restore-drill)"
    exit 2
    ;;
esac

read_database
case "$MODE" in
  backup)
    if [ "$PG_MODE" = system ]; then require_primary; fi
    run_backup
    ;;
  check) run_check ;;
  restore-drill)
    if [ "$PG_MODE" = system ]; then require_primary; fi
    run_restore_drill
    ;;
esac
