#!/bin/sh
# Правила, закрывающие сетевые обходы для чужого кода (пункт 5.1 плана масштабирования,
# docs/SCALING_3000_PLAN.md).
#
# Зачем отдельный файл, а не строки в vm-deploy.sh: правила нужны и после перезагрузки ВМ, когда
# никакой выкатки не было. Поэтому скрипт ставится на хост (выкатка кладёт его в /usr/local/sbin и
# включает systemd-юнит), а выкатка запускает его же — одна реализация, два повода.
#
# Что делает:
#   1) сеть предпросмотра — запрещает исходящие соединения, кроме доступа к egress-прокси API
#      (порт 3128). Контейнеры предпросмотра больше не видят друг друга и внутренние порты API;
#      наружу они ходят только через прокси, который проверяет allowlist. Для same-bridge
#      трафика включаем br_netfilter: иначе DOCKER-USER его не увидит;
#   2) сеть serverless-функций — разрешает публичный интернет и PgBouncer клиентской БД проекта
#      (только адреса нод и порт 6432), но отклоняет остальной private, loopback, link-local,
#      CGNAT и metadata. Функция не может дотянуться до API, PostgreSQL, Docker или облачного
#      metadata, а внешние API, CDN и выданная проекту DATABASE_URL продолжают работать;
#   3) сеть bridge по умолчанию — те же запреты, что у функций: публичный интернет разрешён,
#      private/metadata и связь между контейнерами закрыты. Брокер разрешает `bridge`, поэтому
#      правило нужно даже там, где сейчас песочницы ходят в `none`;
#   4) порты самой ВМ (5432 HAProxy, 5433 PostgreSQL, 6432 PgBouncer клиентской БД) — отдельная
#      цепочка в INPUT. Правила DOCKER-USER видят только транзитный трафик, а запрос контейнера на
#      адрес хоста идёт через INPUT. Без этого проверка 12.12.2026 показала: из preview и bridge
#      открыты 10.0.0.4:5432 и :5433, а подбор пароля к базе ничем не ограничен. Из Docker-сетей
#      порт 6432 открыт только API, preview и функциям (по DATABASE_URL); preview, функции и
#      bridge не могут ходить на остальные порты ВМ (SSH, внутренние двери, Caddy).
#
# DNS работает: контейнеры резолвят через встроенный DNS Docker, а запросы наружу делает демон на
# хосте — вне этих правил. Это осознанно: иначе вместе с обходом прокси сломался бы и allowlist,
# который решает по домену, а не по адресу.
#
# Режимы:
#   apply (по умолчанию) — поставить правила (сначала снять свои же: повторный запуск безопасен);
#     перед этим ждёт появления сетей Docker до EGRESS_WAIT_SECONDS (по умолчанию 60): после
#     загрузки ВМ юнит стартует раньше compose, и без ожидания правила закрывали бы пустоту;
#   clear                — снять только свои правила, чужой трафик не трогать;
#   status               — показать свои правила.
#
# Нет сети/контейнеров — штатная пустота, соответствующая часть правил не ставится. Но отсутствие
# br_netfilter при apply — ошибка: без него нельзя обещать, что preview не ходит в API.
set -eu

CHAIN="DOCKER-USER"
HOST_CHAIN="WEBNESTDEV-HOSTGUARD"
TAG="webnestdev-egress"
ACTION="${1:-apply}"
SERVER_SERVICE="${SERVER_SERVICE:-webnestdev-server}"
FUNCTIONS_NETWORK="${FUNCTIONS_DOCKER_NETWORK:-webnestdev-functions}"
# PgBouncer клиентской БД слушает приватные адреса нод. Функция может попасть на любую ноду
# NLB, поэтому DATABASE_URL проекта должен открываться с обеих; порт только PgBouncer.
FUNCTIONS_DB_HOSTS="${FUNCTIONS_DB_HOSTS:-10.0.0.4 10.0.0.5}"
FUNCTIONS_DB_PORT="${FUNCTIONS_DB_PORT:-6432}"

log() { printf '[egress-firewall] %s\n' "$*"; }

# root нужен только для iptables. В выкатке это `sudo -n` (пароль спросить не у кого), при загрузке
# systemd запускает скрипт уже от root.
if [ "$(id -u)" != "0" ]; then
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    exec sudo -n -- sh "$0" "$@"
  fi
  log "нужен root для iptables, а sudo -n недоступен — правила не меняю"
  exit 2
fi

if ! command -v iptables >/dev/null 2>&1; then
  log "iptables не найден на хосте — правила не меняю"
  exit 2
fi

if ! iptables -S "$CHAIN" >/dev/null 2>&1; then
  log "цепочки $CHAIN нет: правила Docker ещё не созданы (демон не поднимал ни одного контейнера?)"
  exit 0
fi

# Без br_netfilter пакеты внутри одного Docker bridge вообще не проходят через iptables:
# правила DOCKER-USER не увидят, как preview обращается к API или другому preview на той же
# сети. Включаем модуль и bridge-nf-call; при загрузке это делает тот же systemd-юнит.
ensure_bridge_netfilter() {
  if ! command -v modprobe >/dev/null 2>&1; then
    log "modprobe не найден — bridge-netfilter не включить"; return 1
  fi
  if ! modprobe br_netfilter 2>/dev/null; then
    log "не удалось загрузить br_netfilter — фильтрация same-bridge трафика недоступна"; return 1
  fi
  for key in bridge-nf-call-iptables bridge-nf-call-ip6tables; do
    path="/proc/sys/net/bridge/$key"
    if [ ! -e "$path" ]; then
      log "нет $path — bridge-netfilter не поддерживается ядром"; return 1
    fi
    if ! printf '1' > "$path" 2>/dev/null; then
      log "не удалось включить net.bridge.$key"; return 1
    fi
  done
  log "bridge-netfilter включён: DOCKER-USER видит трафик внутри preview-сети"
}

# Свои правила узнаются по комментарию: так их можно снять, не зная точного вида, и не задеть
# правила Docker и чужие цепочки.
our_rules() {
  iptables -S "$CHAIN" 2>/dev/null | grep -- "$TAG" || true
}

clear_rules() {
  our_rules | while IFS= read -r line; do
    [ -n "$line" ] || continue
    spec=$(printf '%s' "$line" | sed 's/^-A [A-Za-z-]* //; s/"//g')
    # Разбиение на слова здесь нужное: spec — это аргументы iptables, а не одно значение.
    # shellcheck disable=SC2086
    iptables -D "$CHAIN" $spec 2>/dev/null || true
  done
}

# Цепочка для трафика контейнеров в порты самой ВМ. Отдельная цепочка, а не правила прямо в INPUT:
# так её видно целиком, повторный запуск не плодит дубли, а `clear` убирает ровно своё.
host_chain_clear() {
  while iptables -C INPUT -j "$HOST_CHAIN" 2>/dev/null; do
    iptables -D INPUT -j "$HOST_CHAIN" 2>/dev/null || break
  done
  if iptables -n -L "$HOST_CHAIN" >/dev/null 2>&1; then
    iptables -F "$HOST_CHAIN" 2>/dev/null || true
  fi
}

network_name() {
  if [ -n "${PREVIEW_NETWORK:-}" ]; then
    printf '%s' "$PREVIEW_NETWORK"
    return 0
  fi
  # Имя сети задаёт compose (`webnestdev-preview`); правило по суффиксу — тот же приём, что в
  # server/src/preview/preview-network.ts. Базу не выбираем: её сеть кончается на `db`.
  docker network ls --format '{{.Name}}' 2>/dev/null | grep -E '(^|[-_])preview$' | grep -vE '(^|[-_])db$' | head -n 1
}

subnet_of() {
  docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{"\n"}}{{end}}' "$1" 2>/dev/null |
    grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$' | head -n 1
}

# Адреса контейнеров сервера. Preview-контейнеру нужен только прокси на сервере, но сервер сам
# ходит наружу и не должен попасть под правило источника.
addresses_of() {
  service="$1"
  ids=$(docker ps -q --filter "label=com.docker.compose.service=$service" 2>/dev/null || true)
  [ -n "$ids" ] || return 0
  for id in $ids; do
    docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{"\n"}}{{end}}' "$id" 2>/dev/null || true
  done | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | sort -u || true
}

add_rule() {
  iptables -A "$CHAIN" "$@" -m comment --comment "$TAG" || log "не удалось добавить правило: $*"
}

add_host_rule() {
  iptables -A "$HOST_CHAIN" "$@" -m comment --comment "$TAG" || log "не удалось добавить правило: $*"
}

# Все IPv4-подсети сетей Docker. Порты ВМ закрываются для любой из них: и preview, и функции, и
# bridge по умолчанию, и служебные сети compose.
docker_subnets() {
  docker network ls --filter driver=bridge -q 2>/dev/null | while read -r id; do
    docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{"\n"}}{{end}}' "$id" 2>/dev/null || true
  done | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$' | grep -v '^127\.' | sort -u
}

# Запреты для сети, которой не положено ходить во внутреннюю сеть и metadata. Один и тот же
# список у функций и у bridge: он повторяет server/src/security/address-policy.ts.
apply_deny_list() {
  cidr="$1"
  label="$2"
  for destination in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4; do
    add_rule -s "$cidr" -d "$destination" -j REJECT --reject-with icmp-port-unreachable
  done
  # Своя сеть — отдельно и явно: даже если подсеть пересечётся с private-диапазоном, контейнеры
  # не должны разговаривать друг с другом.
  add_rule -s "$cidr" -d "$cidr" -j REJECT --reject-with icmp-port-unreachable
  log "сеть $label ($cidr): публичный интернет разрешён, private/metadata и связь между контейнерами закрыты"
}

apply_preview_rules() {
  net=$(network_name)
  if [ -z "$net" ]; then
    log "сеть предпросмотра не найдена — правила preview не ставлю"
    return 0
  fi
  cidr=$(subnet_of "$net")
  if [ -z "$cidr" ]; then
    log "у сети $net нет IPv4-подсети — правила preview не ставлю"
    return 0
  fi
  # Адрес сервера определяется по всем его сетям. API и preview-дверь слушают на разных
  # интерфейсах, но серверу разрешено обращаться к preview для проверки и проксирования.
  exceptions=0
  for address in $(addresses_of "$SERVER_SERVICE"); do
    # Preview может обратиться только к egress-прокси. API 8787, health и дверь 8788/8789 из
    # контейнера проекта не нужны: иначе чужой код мог бы обращаться к внутренним маршрутам.
    add_rule -s "$cidr" -d "$address/32" -p tcp --dport "${EGRESS_PROXY_PORT:-3128}" -j RETURN
    # Сервер — доверенный источник: он сам ходит в preview за приложением и health. Без этого
    # после br_netfilter ломался бы preview, а не только закрывался обход.
    add_rule -s "$address/32" -d "$cidr" -j RETURN
    exceptions=$((exceptions + 1))
  done
  # Возвратный трафик к разрешённым соединениям (в том числе ответ прокси). Новые соединения
  # preview -> API/другой preview сюда не попадают и отклоняются ниже.
  add_rule -s "$cidr" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  # Контейнеры preview не должны видеть друг друга: HMR идёт от браузера через Caddy, а не
  # контейнер-контейнер. Сервер и его ответный трафик разрешены выше.
  add_rule -s "$cidr" -j REJECT --reject-with icmp-port-unreachable
  log "сеть $net ($cidr): разрешён только egress-прокси, адресов: $exceptions; same-bridge доступ закрыт"
}

apply_functions_rules() {
  net="$FUNCTIONS_NETWORK"
  if [ -z "$net" ] || ! docker network inspect "$net" >/dev/null 2>&1; then
    log "сеть функций $net не найдена — правила функций не ставлю"
    return 0
  fi
  # Ошибка конфигурации не должна отрезать API от базы или запирать функцию в сети preview.
  # Если имя совпало с сетью сервера, правила функций не ставим: это громко видно в логе.
  preview=$(network_name)
  if [ -n "$preview" ] && [ "$net" = "$preview" ]; then
    log "сеть функций совпадает с сетью предпросмотра ($net) — правила функций не ставлю"
    return 0
  fi
  server_nets=$(docker ps -q --filter "label=com.docker.compose.service=$SERVER_SERVICE" 2>/dev/null |
    while read -r id; do
      docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}\n{{end}}' "$id" 2>/dev/null || true
    done)
  api_net=$(docker network ls --filter label=com.docker.compose.network=webnestdev --format '{{.Name}}' 2>/dev/null | head -n 1 || true)
  if printf '%s\n%s\n' "$server_nets" "$api_net" | grep -Fxq "$net"; then
    log "сеть функций совпадает с сетью API ($net) — правила функций не ставлю"
    return 0
  fi
  cidr=$(subnet_of "$net")
  if [ -z "$cidr" ]; then
    log "у сети функций $net нет IPv4-подсети — правила не ставлю"
    return 0
  fi
  # Функции должны иметь доступ к публичным API и PgBouncer клиентской БД проекта. Исключение
  # для БД ставим ДО deny-list: иначе 10.0.0.0/8 отклонит подключение раньше. Разрешаем только
  # известные адреса нод и только порт PgBouncer, а не весь private-диапазон.
  db_port="$FUNCTIONS_DB_PORT"
  case "$db_port" in ''|*[!0-9]*) log "FUNCTIONS_DB_PORT=$db_port некорректен — правило PgBouncer не ставлю"; db_port="" ;; esac
  allowed_db=0
  if [ -n "$db_port" ]; then
    for db_host in $FUNCTIONS_DB_HOSTS; do
      case "$db_host" in
        ''|*[!0-9.]*) log "пропускаю некорректный адрес FUNCTIONS_DB_HOSTS: $db_host"; continue ;;
      esac
      if ! printf '%s' "$db_host" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'; then
        log "пропускаю некорректный адрес FUNCTIONS_DB_HOSTS: $db_host"; continue
      fi
      add_rule -s "$cidr" -d "$db_host/32" -p tcp --dport "$db_port" -j RETURN
      allowed_db=$((allowed_db + 1))
    done
  fi
  if [ "$allowed_db" -gt 0 ]; then
    log "сеть функций ($cidr): разрешён PgBouncer на $allowed_db адр. (порт $db_port)"
  fi
  # Функции должны иметь доступ к публичным API. Поэтому политика не REJECT-all, а список
  # запрещённых назначений: он такой же, как у bridge (см. apply_deny_list).
  apply_deny_list "$cidr" "функций $net"
}


# Сеть `bridge` по умолчанию: интернет нужен (установка пакетов), а внутренняя сеть и metadata — нет.
# Брокер разрешает `bridge` для create, поэтому правило ставится всегда, даже если сейчас команды
# идут в `none`. Проверка 12.12.2026: с bridge открывались 10.0.0.4:5432/:5433 и metadata (200).
apply_bridge_rules() {
  if ! docker network inspect bridge >/dev/null 2>&1; then
    log "сети bridge нет — правила bridge не ставлю"
    return 0
  fi
  cidr=$(subnet_of bridge)
  if [ -z "$cidr" ]; then
    log "у сети bridge нет IPv4-подсети — правила bridge не ставлю"
    return 0
  fi
  apply_deny_list "$cidr" "bridge"
}

# Порты самой ВМ. DOCKER-USER видит только транзит, поэтому запрос контейнера на 10.0.0.5 (или на
# адрес шлюза своей сети) до него не доходит. Закрываем его в INPUT отдельной цепочкой.
# Исключения по источникам (сеть, а не адрес контейнера: после перезапуска адрес меняется):
#   * сеть API — доверенный сервер: 5432/5433 (платформенная БД) и 6432 (PgBouncer клиентской БД);
#     остальные порты ВМ для неё не ограничиваем, чтобы не сломать служебные обращения;
#   * сеть preview — PgBouncer :6432 (DATABASE_URL проекта) и egress-прокси :3128;
#   * сеть функций — только PgBouncer :6432;
#   * bridge — только 5432/5433/6432 закрыты, как раньше.
# Preview, функции и bridge дополнительно получают REJECT на все остальные порты ВМ: чужой код не
# должен ходить в SSH, внутренние двери и Caddy по локальному адресу хоста в обход DOCKER-USER.
apply_host_rules() {
  subnets=$(docker_subnets)
  if [ -z "$subnets" ]; then
    log "подсетей Docker нет — порты ВМ не закрываю"
    return 0
  fi
  iptables -n -L "$HOST_CHAIN" >/dev/null 2>&1 || iptables -N "$HOST_CHAIN" || {
    log "не удалось создать цепочку $HOST_CHAIN"
    return 1
  }
  iptables -F "$HOST_CHAIN"
  api_net=$(docker network ls --filter label=com.docker.compose.network=webnestdev --format '{{.Name}}' 2>/dev/null | head -n 1 || true)
  api_cidr=""
  if [ -n "$api_net" ]; then
    api_cidr=$(subnet_of "$api_net")
  fi
  if [ -z "$api_cidr" ]; then
    # Без исключения сервер потерял бы базу (его адрес в этой же docker-подсети). Пусть лучше
    # правила появятся на выкатке, когда контейнеры уже подняты, чем прод останется без базы.
    log "сеть API не найдена (контейнеры не подняты?) — порты ВМ не закрываю"
    return 0
  fi
  preview_net=$(network_name || true)
  preview_cidr=""
  if [ -n "$preview_net" ]; then
    preview_cidr=$(subnet_of "$preview_net")
  fi
  functions_cidr=""
  case "$FUNCTIONS_NETWORK" in
    ''|bridge|host|none|default) ;;
    *)
      if docker network inspect "$FUNCTIONS_NETWORK" >/dev/null 2>&1; then
        functions_cidr=$(subnet_of "$FUNCTIONS_NETWORK")
      fi
      ;;
  esac
  bridge_cidr=""
  if docker network inspect bridge >/dev/null 2>&1; then
    bridge_cidr=$(subnet_of bridge)
  fi
  db_port="$FUNCTIONS_DB_PORT"
  case "$db_port" in ''|*[!0-9]*) log "FUNCTIONS_DB_PORT=$db_port некорректен — правило 6432 на хосте не меняю"; db_port="" ;; esac
  proxy_port="${EGRESS_PROXY_PORT:-3128}"
  case "$proxy_port" in ''|*[!0-9]*) log "EGRESS_PROXY_PORT=$proxy_port некорректен — порт прокси на хосте не открываю"; proxy_port="" ;; esac

  # API — доверенный источник: платформенная БД и PgBouncer клиентской БД.
  for port in 5432 5433; do
    add_host_rule -s "$api_cidr" -p tcp --dport "$port" -j RETURN
  done
  if [ -n "$db_port" ]; then
    add_host_rule -s "$api_cidr" -p tcp --dport "$db_port" -j RETURN
  fi
  # Preview и функции: только то, что им действительно нужно на хосте.
  if [ -n "$preview_cidr" ]; then
    if [ -n "$proxy_port" ]; then
      add_host_rule -s "$preview_cidr" -p tcp --dport "$proxy_port" -j RETURN
    fi
    if [ -n "$db_port" ]; then
      add_host_rule -s "$preview_cidr" -p tcp --dport "$db_port" -j RETURN
    fi
  fi
  if [ -n "$functions_cidr" ] && [ -n "$db_port" ]; then
    add_host_rule -s "$functions_cidr" -p tcp --dport "$db_port" -j RETURN
  fi
  # Прежний запрет для всех Docker-сетей: HAProxy/PostgreSQL и PgBouncer с хоста напрямую.
  for cidr in $subnets; do
    for port in 5432 5433 $db_port; do
      add_host_rule -s "$cidr" -p tcp --dport "$port" -j REJECT --reject-with icmp-port-unreachable
    done
  done
  # Всё остальное на хосте закрыто для недоверенных сетей. RETURN выше срабатывает раньше,
  # поэтому разрешённые порты (PgBouncer, прокси preview) продолжают работать.
  for cidr in "$preview_cidr" "$functions_cidr" "$bridge_cidr"; do
    [ -n "$cidr" ] || continue
    [ "$cidr" != "$api_cidr" ] || continue
    add_host_rule -s "$cidr" -j REJECT --reject-with icmp-port-unreachable
  done
  # Первое место в INPUT: иначе чужое правило ACCEPT успело бы пропустить пакет раньше.
  iptables -C INPUT -j "$HOST_CHAIN" 2>/dev/null || iptables -I INPUT 1 -j "$HOST_CHAIN" || {
    log "не удалось подключить $HOST_CHAIN к INPUT"
    return 1
  }
  log "порты ВМ 5432/5433${db_port:+/$db_port} закрыты для подсетей Docker ($(printf '%s\n' "$subnets" | wc -l) шт.); preview и функции — только PgBouncer${proxy_port:+ (preview ещё :$proxy_port)}, остальные порты ВМ для них закрыты; цепочка $HOST_CHAIN"
}

# Юнит systemd стартует после docker.service, но контейнеры compose поднимаются позже: сетей ещё
# нет, и правила закрывали бы пустоту. Проверка 12.12.2026: после такой загрузки юнит `active`,
# а `DOCKER-USER` пуст. Поэтому `apply` сам ждёт сети — но не бесконечно, иначе правка руками
# висела бы минуту на машине без compose.
wait_for_networks() {
  wait_s="${EGRESS_WAIT_SECONDS:-60}"
  case "$wait_s" in ''|*[!0-9]*) wait_s=60 ;; esac
  [ "$wait_s" -gt 0 ] || return 0
  waited=0
  while :; do
    if [ -n "$(network_name)" ] && [ -n "$(docker_subnets)" ]; then
      [ "$waited" -eq 0 ] || log "сети Docker появились через ${waited} с"
      return 0
    fi
    if [ "$waited" -ge "$wait_s" ]; then
      log "сети Docker не появились за ${wait_s} с — применяю правила без них"
      return 0
    fi
    # В журнале загрузки нужна одна понятная строка, а не запись каждые пять секунд.
    [ "$waited" -gt 0 ] || log "жду сети Docker до ${wait_s} с: после загрузки compose поднимается позже юнита"
    sleep 5
    waited=$((waited + 5))
  done
}

apply_rules() {
  wait_for_networks
  ensure_bridge_netfilter || exit 2
  clear_rules
  host_chain_clear
  apply_preview_rules
  apply_functions_rules
  apply_bridge_rules
  apply_host_rules
}

case "$ACTION" in
  apply) apply_rules ;;
  clear)
    clear_rules
    host_chain_clear
    log "правила сняты: выход из сетей и порты ВМ снова открыты напрямую"
    ;;
  status)
    if [ -z "$(our_rules)" ]; then log "правил в $CHAIN нет"; else our_rules; fi
    if iptables -n -L "$HOST_CHAIN" >/dev/null 2>&1; then
      log "порты ВМ:"; iptables -S "$HOST_CHAIN"
    fi
    ;;
  *)
    log "неизвестное действие: $ACTION (ожидается apply, clear или status)"
    exit 64
    ;;
esac
