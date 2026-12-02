#!/usr/bin/env bash
#
# Вывоз PITR-архива в S3: WAL-сегменты и base backup (пункт 4.4).
#
# Зачем: локальный архив в /var/lib/postgresql переживает ошибку в данных, но не потерю ВМ.
# Вторая нода для этого не годится — standby хранит только свежий WAL для репликации, а не
# историю. Единственное место, которое переживёт потерю любой ноды, — бакет.
#
# Как устроено без S3-клиента на хосте: файл стримится в контейнер сервера, где ключи уже есть:
#   docker exec -i <server> node server/dist/scripts/postgres-backup.js put-object --key ...
# Обратный путь — `get-object --key ...` в stdout.
#
# Ключи:
#   <prefix>/pitr/wal/<сегмент>            WAL, по одному объекту
#   <prefix>/pitr/wal/index.txt            список выгруженных сегментов (для восстановления)
#   <prefix>/pitr/basebackup/<ts>.tar.gz   физическая копия
#   <prefix>/pitr/basebackup/latest.txt    самый новый ts
#   <prefix>/pitr/basebackup/stable.txt    проверенный ts для restore по умолчанию
#
# latest и stable — разные вещи. Новая копия сразу появляется в S3 и обновляет latest, но
# stable остаётся прежней, пока оператор не выдержит карантин и не выполнит promote. Старые
# объекты base backup при этом не удаляются: при плохой новой копии есть к чему вернуться.
#
# Состояние выгрузки — /var/lib/postgresql/pitr-uploaded.txt: без него пришлось бы спрашивать
# HEAD по каждому из сотен сегментов на каждом запуске.
#
# Режимы:
#   MODE=sync    выгрузить новое (по умолчанию, вызывается таймером)
#   MODE=promote переключить stable.txt на latest.txt после выдержки (по умолчанию 7 дней)
#   MODE=status  что уже выгружено и что ждёт
#   MODE=prune   retention: убрать из бакета WAL и base backup старше окна (PRUNE_APPLY=1 — удалять,
#                по умолчанию только показывает). Подробнее — у функции prune().
#   MODE=prune-dumps  то же для дампов: DUMP_KEEP_DAYS=14, latest.json не трогается.
set -Eeuo pipefail

MODE="${1:-${MODE:-sync}}"
ARCHIVE_DIR="${ARCHIVE_DIR:-/var/lib/postgresql/wal-archive}"
BACKUP_DIR="${BACKUP_DIR:-/var/lib/postgresql/basebackup}"
STATE="${STATE:-/var/lib/postgresql/pitr-uploaded.txt}"
KEEP_BUNDLES="${KEEP_BUNDLES:-2}"
# 3 дня, а не 7: base backup снимается раз в неделю, поэтому 7-дневный карантин наступал
# ровно к следующей копии и stable в итоге отставал на 1–2 недели (02.12.2026: stable 17.11
# при latest 29.11). Карантин остаётся, но promote по-прежнему требует учебного restore.
STABLE_PROMOTE_DAYS="${STABLE_PROMOTE_DAYS:-3}"
PITR_WAL_DAYS="${PITR_WAL_DAYS:-8}"
PITR_BASEBACKUP_DAYS="${PITR_BASEBACKUP_DAYS:-7}"
PRUNE_APPLY="${PRUNE_APPLY:-0}"
SERVICE_LABEL="com.docker.compose.service=webnestdev-server"
CLI="node server/dist/scripts/postgres-backup.js"

log() { printf '[pitr-s3] %s\n' "$*" >&2; }
fail() { log "ОШИБКА: $*"; exit 1; }

[ "$(id -u)" = 0 ] || fail "нужен root: sudo $0"

container() {
  docker ps -q --filter "label=$SERVICE_LABEL" | head -n 1
}

cli() {
  docker exec -i "$CID" $CLI "$@" </dev/null
}

# Отдельно от cli: файл едет на stdin, поэтому здесь его нельзя закрывать.
cli_stdin() {
  docker exec -i "$CID" $CLI "$@"
}

remote_text() {
  local key="$1"
  cli get-object --key "$key" 2>/dev/null | tr -d '\r\n' || true
}

# Timestamp base backup — UTC вида 20261117T213209Z. Возраст считаем по нему, а не по локальному
# mtime: S3 может восстановить объект или перенести его между нодами.
ts_epoch() {
  local ts="$1"
  [[ "$ts" =~ ^([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z$ ]] || return 1
  date -u -d "${BASH_REMATCH[1]}-${BASH_REMATCH[2]}-${BASH_REMATCH[3]} ${BASH_REMATCH[4]}:${BASH_REMATCH[5]}:${BASH_REMATCH[6]} UTC" +%s
}

# Префикс берём у сервера: он же используется холодным ярусом и дампами.
s3_prefix() {
  cli config | python3 -c 'import json,sys; print(json.load(sys.stdin)["prefix"])'
}

upload_file() {
  local key="$1" file="$2"
  if ! cli_stdin put-object --key "$key" < "$file" >/dev/null; then
    fail "не выгрузился $key"
  fi
  log "выгружен $key ($(du -h "$file" | cut -f1))"
}

# Бандл base backup: pg_basebackup оставляет каталог, а в бакет удобнее один объект.
bundle() {
  local dir="$1"
  local tar="$dir.tar.gz"
  [ -f "$tar" ] || tar -czf "$tar" -C "$dir" .
  printf '%s' "$tar"
}

# Первый запуск после обновления: stable ещё нет. Считаем текущую последнюю копию stable, чтобы
# restore не остался без указателя. Дальше stable не двигается автоматически.
ensure_stable() {
  local prefix="$1" latest="$2" stable
  stable=$(remote_text "$prefix/pitr/basebackup/stable.txt")
  if [ -n "$stable" ]; then
    return 0
  fi
  printf '%s\n' "$latest" > "$BACKUP_DIR/.stable.txt"
  upload_file "$prefix/pitr/basebackup/stable.txt" "$BACKUP_DIR/.stable.txt"
  rm -f "$BACKUP_DIR/.stable.txt"
  log "stable.txt создан: $latest; следующая копия ждёт promote"
}

sync() {
  # На standby архива нет — выгружать нечего; без этой проверки после switchover обе ноды
  # писали бы в один бакет разные (и неполные) наборы.
  if [ "$(sudo -n -u postgres psql -p 5433 -Atc 'select pg_is_in_recovery();' 2>/dev/null)" != f ]; then
    log "узел не primary — выгрузку пропускаю"
    exit 0
  fi
  CID=$(container)
  [ -n "$CID" ] || fail "контейнер сервера не найден — S3-клиента нет"
  # Старый образ не знает put-object: не шумим ошибкой каждые пять минут, а честно пишем,
  # что вывоз включится после выкатки.
  if ! cli head-object --key "$(s3_prefix)/pitr/probe" 2>/dev/null | grep -q '"ok":true'; then
    log "этот образ сервера не умеет put-object — вывоз включится после выкатки"
    exit 0
  fi
  PREFIX=$(s3_prefix)
  touch "$STATE"
  chmod 600 "$STATE"

  local uploaded=0 name
  for file in "$ARCHIVE_DIR"/0*; do
    [ -f "$file" ] || continue
    name=$(basename "$file")
    grep -qxF "$name" "$STATE" && continue
    upload_file "$PREFIX/pitr/wal/$name" "$file"
    printf '%s\n' "$name" >> "$STATE"
    uploaded=$((uploaded + 1))
  done
  if [ "$uploaded" -gt 0 ] || [ ! -s "$STATE" ]; then
    # Индекс — единственный способ перечислить объекты без ListObjects: восстановление знает,
    # какие сегменты скачивать, по этому файлу.
    cli_stdin put-object --key "$PREFIX/pitr/wal/index.txt" < "$STATE" >/dev/null
    log "индекс обновлён: $(wc -l < "$STATE") сегментов"
  fi

  local ts dir tar
  ts=$(sed -n 's/^TS=//p' "$BACKUP_DIR/LATEST" 2>/dev/null || true)
  if [ -n "$ts" ] && [ -d "$BACKUP_DIR/$ts" ]; then
    tar=$(bundle "$BACKUP_DIR/$ts")
    if ! cli head-object --key "$PREFIX/pitr/basebackup/$ts.tar.gz" | grep -q '"exists":true'; then
      upload_file "$PREFIX/pitr/basebackup/$ts.tar.gz" "$tar"
    fi
    printf '%s\n' "$ts" > "$BACKUP_DIR/.latest.txt"
    upload_file "$PREFIX/pitr/basebackup/latest.txt" "$BACKUP_DIR/.latest.txt"
    rm -f "$BACKUP_DIR/.latest.txt"
    ensure_stable "$PREFIX" "$ts"
    # Локальные бандлы не копим: исходные каталоги нужны для drill, tar — только для вывоза.
    ls -1t "$BACKUP_DIR"/*.tar.gz 2>/dev/null | tail -n +$((KEEP_BUNDLES + 1)) | while read -r old; do
      rm -f "$old"
    done
  fi

  # Догоняем копии, которых нет в бакете. Без этого пропуск одного запуска sync терял недельную
  # копию навсегда: upload идёт по LATEST, а его каталог удаляется следующей копией (так 22.11.2026
  # осталась только локально 20261122T071235Z, и promote был невозможен). Старше окна retention
  # не воскрешаем: prune всё равно удалит такие объекты, и они бы загружались снова каждый запуск.
  local tar name epoch age_days now_epoch
  now_epoch=$(date -u +%s)
  for tar in "$BACKUP_DIR"/*.tar.gz; do
    [ -f "$tar" ] || continue
    name=$(basename "$tar" .tar.gz)
    epoch=$(ts_epoch "$name") || continue
    age_days=$(( (now_epoch - epoch) / 86400 ))
    [ "$age_days" -le "$PITR_BASEBACKUP_DAYS" ] || continue
    if ! cli head-object --key "$PREFIX/pitr/basebackup/$name.tar.gz" | grep -q '"exists":true'; then
      upload_file "$PREFIX/pitr/basebackup/$name.tar.gz" "$tar"
    fi
  done
}

# Переключение stable — отдельное действие. Автоматически по возрасту нельзя: возраст не
# доказывает, что копия целая. Сначала restore-s3 на этой копии, затем promote.
promote() {
  local role cid prefix latest stable target target_epoch now age
  role=$(sudo -n -u postgres psql -p 5433 -Atc 'select pg_is_in_recovery();' 2>/dev/null || true)
  if [ "$role" != f ]; then
    fail "promote можно делать только на primary (in_recovery=${role:-unknown})"
  fi
  cid=$(container)
  [ -n "$cid" ] || fail "контейнер сервера не найден — S3-клиента нет"
  CID="$cid"
  prefix=$(s3_prefix)
  latest=$(remote_text "$prefix/pitr/basebackup/latest.txt")
  [ -n "$latest" ] || fail "в бакете нет latest.txt"
  stable=$(remote_text "$prefix/pitr/basebackup/stable.txt")
  # PROMOTE_TS обязателен, если за неделю успела появиться ещё одна копия: promote latest
  # в этот момент переключил бы stable на другую, возможно ещё не проверенную копию.
  target="${PROMOTE_TS:-${S3_TS:-}}"
  [ -n "$target" ] || target="$latest"
  if [ "$target" = "$stable" ]; then
    log "stable уже указывает на $target"
    return 0
  fi
  if ! cli head-object --key "$prefix/pitr/basebackup/$target.tar.gz" | grep -q '"exists":true'; then
    fail "в бакете нет архива $target.tar.gz"
  fi
  if [ "${FORCE:-0}" != "1" ]; then
    target_epoch=$(ts_epoch "$target") || fail "не разобрал timestamp $target"
    now=$(date -u +%s)
    age=$(( (now - target_epoch) / 86400 ))
    if [ "$age" -lt "$STABLE_PROMOTE_DAYS" ]; then
      fail "копии $target всего ${age} дн.; stable можно переключить после $STABLE_PROMOTE_DAYS дн. (FORCE=1 — только для bootstrap)"
    fi
  fi
  printf '%s\n' "$target" > "$BACKUP_DIR/.stable.txt"
  upload_file "$prefix/pitr/basebackup/stable.txt" "$BACKUP_DIR/.stable.txt"
  rm -f "$BACKUP_DIR/.stable.txt"
  log "stable переключён: ${stable:--} -> $target; latest остаётся $latest; старый объект остаётся в S3"
}

#
# Retention бакета: без него WAL копится без предела (02.12.2026: 1008 МБ за 10 дней при базе
# 40 МБ, ~100 МБ/день навсегда).
#
# Правила, которые нельзя нарушать:
#   - объект, на который смотрит latest.txt или stable.txt, не удаляется никогда;
#   - WAL старше окна удаляется только когда окно WAL длиннее окна base backup (по умолчанию
#     8 и 7 дней): иначе у самой старой оставленной копии обрежется цепочка и restore из неё
#     станет невозможен;
#   - index.txt переписывается после удаления: восстановление ходит по нему, а не по листингу;
#   - PRUNE_APPLY=0 — только показать, что удалилось бы.
#
# Дата берётся у хранилища (LastModified), а не у локального файла: после switchover архив на
# новой ноде — копия, и mtime там ничего не значит.
prune() {
  local cid prefix
  cid=$(container)
  [ -n "$cid" ] || fail "контейнер сервера не найден — S3-клиента нет"
  CID="$cid"
  prefix=$(s3_prefix)
  if [ "$PITR_WAL_DAYS" -le "$PITR_BASEBACKUP_DAYS" ]; then
    fail "окно WAL ($PITR_WAL_DAYS дн.) должно быть больше окна base backup ($PITR_BASEBACKUP_DAYS дн.)"
  fi
  if [ "$PRUNE_APPLY" != 1 ]; then
    log "режим показа: ничего не удаляю (PRUNE_APPLY=1 — удалить)"
  fi

  local now cutoff_wal cutoff_backup latest stable
  now=$(date -u +%s)
  cutoff_wal=$((now - PITR_WAL_DAYS * 86400))
  cutoff_backup=$((now - PITR_BASEBACKUP_DAYS * 86400))
  latest=$(remote_text "$prefix/pitr/basebackup/latest.txt")
  stable=$(remote_text "$prefix/pitr/basebackup/stable.txt")

  # Списки снимаются целиком до удаления и проверяются: ошибка листинга не должна выглядеть
  # как «удалять нечего», иначе retention молча не работает.
  local backups wal deleted_list key size modified when name
  local removed=0 freed=0 oldest_kept=0
  backups=$(mktemp) ; wal=$(mktemp) ; deleted_list=$(mktemp)

  if ! list_remote "$prefix/pitr/basebackup/" > "$backups"; then
    rm -f "$backups" "$wal" "$deleted_list"
    fail "не удалось перечислить $prefix/pitr/basebackup/"
  fi
  if ! list_remote "$prefix/pitr/wal/" > "$wal"; then
    rm -f "$backups" "$wal" "$deleted_list"
    fail "не удалось перечислить $prefix/pitr/wal/"
  fi

  while IFS=$'\t' read -r key size modified; do
    [ -n "$key" ] || continue
    case "$key" in *.tar.gz) ;; *) continue ;; esac
    name=$(basename "$key")
    name="${name%.tar.gz}"
    when=$(epoch_of "$modified")
    # Без даты в листинге объект остаётся: удалять по «нулевому» времени — значит удалять вслепую.
    if [ "$when" -lt 0 ]; then log "у $key нет даты в листинге — оставляю"; continue; fi
    if [ "$name" = "$latest" ] || [ "$name" = "$stable" ]; then
      log "оставляю $name: на неё смотрит latest/stable"
      if [ "$oldest_kept" = 0 ] || [ "$when" -lt "$oldest_kept" ]; then oldest_kept=$when; fi
      continue
    fi
    if [ "$when" -ge "$cutoff_backup" ]; then
      if [ "$oldest_kept" = 0 ] || [ "$when" -lt "$oldest_kept" ]; then oldest_kept=$when; fi
      continue
    fi
    if [ "$PRUNE_APPLY" = 1 ]; then
      cli delete-object --key "$key" >/dev/null || { rm -f "$backups" "$wal" "$deleted_list"; fail "не удалился $key"; }
      removed=$((removed + 1)); freed=$((freed + ${size:-0}))
      log "удалён $key ($(( ${size:-0} / 1048576 )) МБ)"
    else
      removed=$((removed + 1)); freed=$((freed + ${size:-0}))
      log "показал бы к удалению: $key ($(( ${size:-0} / 1048576 )) МБ)"
    fi
  done < "$backups"

  # Окно WAL не может быть короче самой старой оставленной копии: иначе у неё обрежется
  # цепочка и restore из неё станет невозможен — именно так 02.12.2026 stable от 17.11 (15 дней)
  # оказался бы без WAL при окне 8 дней. Сужаем окно до этой копии (с запасом 1 день на время
  # самого бэкапа) и говорим об этом вслух: значит, stable давно не продвигали.
  if [ "$oldest_kept" -gt 0 ]; then
    local guard=$((oldest_kept - 86400))
    if [ "$guard" -lt "$cutoff_wal" ]; then
      cutoff_wal=$guard
      log "окно WAL сужено до $(date -u -d "@$guard" +%F) — его держит самая старая оставленная копия ($(date -u -d "@$oldest_kept" +%F))"
    fi
  fi

  while IFS=$'\t' read -r key size modified; do
    [ -n "$key" ] || continue
    case "$key" in */index.txt) continue ;; esac
    when=$(epoch_of "$modified")
    if [ "$when" -lt 0 ]; then log "у $key нет даты в листинге — оставляю"; continue; fi
    [ "$when" -ge "$cutoff_wal" ] && continue
    if [ "$PRUNE_APPLY" = 1 ]; then
      cli delete-object --key "$key" >/dev/null || { rm -f "$backups" "$wal" "$deleted_list"; fail "не удалился $key"; }
      basename "$key" >> "$deleted_list"
      removed=$((removed + 1)); freed=$((freed + ${size:-0}))
    else
      removed=$((removed + 1)); freed=$((freed + ${size:-0}))
      log "показал бы к удалению: $key ($(( ${size:-0} / 1048576 )) МБ)"
    fi
  done < "$wal"

  # index.txt — единственный список сегментов для восстановления. Если оставить в нём удалённые
  # имена, restore-s3 будет требовать объекты, которых больше нет.
  if [ "$PRUNE_APPLY" = 1 ] && [ -s "$deleted_list" ]; then
    local index
    index=$(mktemp)
    cli get-object --key "$prefix/pitr/wal/index.txt" > "$index" 2>/dev/null || : > "$index"
    if [ -s "$index" ]; then
      grep -vxF -f "$deleted_list" "$index" > "$index.next" || true
      cli_stdin put-object --key "$prefix/pitr/wal/index.txt" < "$index.next" >/dev/null
      log "index.txt сокращён на $(wc -l < "$deleted_list") сегментов"
      rm -f "$index.next"
    fi
    rm -f "$index"
  fi
  rm -f "$backups" "$wal" "$deleted_list"

  if [ "$PRUNE_APPLY" = 1 ]; then
    log "удалено объектов: $removed, освобождено $((freed / 1048576)) МБ"
  else
    log "показано к удалению объектов: $removed, это $((freed / 1048576)) МБ"
  fi
}

# Секунды из ISO-даты хранилища; -1, если даты нет или она не разобралась.
epoch_of() {
  [ -n "${1:-}" ] || { printf '%s' -1; return 0; }
  date -u -d "$1" +%s 2>/dev/null || printf '%s' -1
}

#
# Дампы: по одному в день, лежат вечно (02.12.2026: 32 файла, 155 МБ за месяц). Растут медленнее
# WAL (7 МБ/день), но так же ничем не ограничены — держим окно DUMP_KEEP_DAYS (14 дней).
#
# Удаляются только *.dump: latest.json — указатель для check/restore, и его трогать нельзя.
# Дамп новее окна не удаляется, поэтому указатель всегда смотрит на существующий файл.
prune_dumps() {
  local cid prefix
  cid=$(container)
  [ -n "$cid" ] || fail "контейнер сервера не найден — S3-клиента нет"
  CID="$cid"
  prefix=$(s3_prefix)
  local keep_days="${DUMP_KEEP_DAYS:-14}" now cutoff list
  now=$(date -u +%s)
  cutoff=$((now - keep_days * 86400))
  list=$(mktemp)
  if ! list_remote "$prefix/backups/postgres/" > "$list"; then
    rm -f "$list"
    fail "не удалось перечислить $prefix/backups/postgres/"
  fi
  local key size modified when removed=0 freed=0
  while IFS=$'\t' read -r key size modified; do
    [ -n "$key" ] || continue
    case "$key" in *.dump) ;; *) continue ;; esac
    when=$(epoch_of "$modified")
    if [ "$when" -lt 0 ]; then log "у $key нет даты в листинге — оставляю"; continue; fi
    [ "$when" -ge "$cutoff" ] && continue
    removed=$((removed + 1)); freed=$((freed + ${size:-0}))
    if [ "${PRUNE_APPLY:-0}" = 1 ]; then
      cli delete-object --key "$key" >/dev/null || { rm -f "$list"; fail "не удалился $key"; }
      log "удалён $key ($(( ${size:-0} / 1048576 )) МБ)"
    else
      log "показал бы к удалению: $key ($(( ${size:-0} / 1048576 )) МБ)"
    fi
  done < "$list"
  rm -f "$list"
  if [ "${PRUNE_APPLY:-0}" = 1 ]; then
    log "дампов удалено: $removed, освобождено $((freed / 1048576)) МБ (окно $keep_days дн.)"
  else
    log "показано к удалению дампов: $removed, это $((freed / 1048576)) МБ (окно $keep_days дн.); PRUNE_APPLY=1 — удалить"
  fi
}

# Ключ, размер и дата объектов под префиксом — по одной строке на объект.
list_remote() {
  cli list-objects --prefix "$1" | python3 -c 'import json,sys
items = json.load(sys.stdin)["items"]
for item in items:
    print("%s\t%d\t%s" % (item["key"], item["bytes"], item["lastModified"] or ""))'
}

status() {
  if [ -r "$STATE" ]; then
    echo "state: $(wc -l < "$STATE") сегментов выгружено"
  else
    echo "state: 0 сегментов выгружено (файла $STATE ещё нет)"
  fi
  echo "в локальном архиве: $(find "$ARCHIVE_DIR" -maxdepth 1 -type f -name '0*' 2>/dev/null | wc -l) сегментов"
  local cid prefix latest stable
  cid=$(container)
  if [ -n "$cid" ]; then
    CID="$cid"
    if prefix=$(s3_prefix 2>/dev/null); then
      latest=$(remote_text "$prefix/pitr/basebackup/latest.txt")
      stable=$(remote_text "$prefix/pitr/basebackup/stable.txt")
      local pair ts
      for pair in latest stable; do
        if [ "$pair" = latest ]; then ts="$latest"; else ts="$stable"; fi
        if [ -z "$ts" ]; then
          echo "s3 $pair: -"
        elif cli head-object --key "$prefix/pitr/basebackup/$ts.tar.gz" | grep -q '"exists":true'; then
          echo "s3 $pair: $ts (объект есть)"
        else
          echo "s3 $pair: $ts (ОБЪЕКТА НЕТ)"
        fi
      done
      echo "s3 promote после: $STABLE_PROMOTE_DAYS дн."
    fi
  fi
}

case "$MODE" in
  sync) sync ;;
  promote) promote ;;
  prune) prune ;;
  prune-dumps) prune_dumps ;;
  status) status ;;
  *) log "неизвестный MODE=$MODE (sync, promote, prune, prune-dumps, status)"; exit 2 ;;
esac
