#!/usr/bin/env bash
# Проверка nestdev.ru снаружи, со второй ноды.
#
# Зачем: письма из приложения (server/src/health/alerts.ts) не уходят, если упала вся
# node-1 вместе с сервером, а алерты Prometheus живут на node-1 и умирают вместе с ней.
# Эта проверка идёт с node-2, дёргает публичный https://nestdev.ru/api/ready (он
# отдаёт 503, когда сломаны хранилище или песочница) и пишет на почту платформы.
#
# Пароли не хранятся в скрипте: он читает тот же runtime.env на ноде, что и сервер,
# и ничего из значений не печатает. Повтор письма — не чаще ALERT_REMINDER_HOURS,
# восстановление — один раз.
#
# Установка: deploy/monitoring/README.md, раздел «Проверка снаружи».

set -u

ENV_FILE="${WATCH_ENV_FILE:-/home/ubuntu/webnestdev/src/runtime.env}"
STATE_DIR="${WATCH_STATE_DIR:-$HOME/.local/state/webnestdev-watch}"
URL="${WATCH_URL:-https://nestdev.ru/api/ready}"
REMINDER_HOURS="${ALERT_REMINDER_HOURS:-6}"
TIMEOUT="${WATCH_TIMEOUT_SECONDS:-20}"
STATE="$STATE_DIR/external-watch.last"

log() { printf '[watch] %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

if [ ! -r "$ENV_FILE" ]; then
  log "нет env-файла: $ENV_FILE"
  exit 2
fi
# Имена те же, что у приложения (server/src/mail/mailer.ts): MAIL_* — явные ключи SMTP,
# POSTBOX_KEY_ID/POSTBOX_SECRET/POSTBOX_SENDER — пара ключа сервисного аккаунта.
#
# Файл не исполняем через `.`: значения в нём не экранированы, и `VALUE=текст с пробелом`
# запускал бы "текст" как команду (проверено 02.12.2026: два таких сообщения в journald).
while IFS='=' read -r key value; do
  case "$key" in
    ''|'#'*) continue ;;
  esac
  case "$key" in
    MAIL_*|POSTBOX_*|ALERT_EMAIL|ALERT_REMINDER_HOURS|ADMIN_BOOTSTRAP_EMAIL)
      printf -v "$key" '%s' "$value"
      export "${key?}"
      ;;
  esac
done < "$ENV_FILE" || { log "env-файл не прочитан"; exit 2; }

recipient="${ALERT_EMAIL:-${ADMIN_BOOTSTRAP_EMAIL:-}}"

# Письмо отправляет тот же код, что и у приложения (server/src/mail/mailer.ts): одноразовый
# контейнер из уже скачанного образа. Свой SMTP через curl не годится: Postbox отвечает
# "Weird server reply" на smtps (проверено 02.12.2026, curl 8.5), а nodemailer в образе —
# тот же путь, которым уходят письма приложения, и он работает.
image="${WATCH_IMAGE:-}"
if [ -z "$image" ]; then
  image=$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E 'webnestdev' | head -1)
fi

send_mail() {
  subject="$1"
  text="$2"
  if [ -z "$recipient" ]; then
    log "письмо не отправлено: нет получателя (ALERT_EMAIL и ADMIN_BOOTSTRAP_EMAIL пусты)"
    return 1
  fi
  if [ -z "$image" ]; then
    log "письмо не отправлено: нет образа webnestdev на ноде"
    return 1
  fi
  out=$(printf '%s' '(async()=>{try{const m=await import("/app/server/dist/mail/mailer.js");await m.sendMail({to:process.env.ALERT_TO,subject:process.env.WATCH_SUBJECT,text:process.env.WATCH_TEXT});console.log("sent")}catch(e){console.log("failed "+String(e&&e.message).slice(0,200));process.exitCode=1}})()' \
    | docker run -i --rm --network host --entrypoint node \
        -e POSTBOX_KEY_ID -e POSTBOX_SECRET -e POSTBOX_SENDER -e MAIL_SMTP_HOST \
        -e MAIL_SMTP_USER -e MAIL_SMTP_PASSWORD -e MAIL_FROM \
        -e ALERT_TO="$recipient" -e WATCH_SUBJECT="$subject" -e WATCH_TEXT="$text" \
        "$image" - 2>&1 | tail -1)
  case "$out" in
    *sent*)
      log "письмо отправлено получателю из ALERT_EMAIL/ADMIN_BOOTSTRAP_EMAIL"
      return 0
      ;;
  esac
  log "письмо не отправлено: ${out:-контейнер не ответил}"
  return 1
}

mkdir -p "$STATE_DIR" || { log "каталог состояния не создан: $STATE_DIR"; exit 2; }

probe() {
  local value
  value=$(curl -s -o /dev/null -w '%{http_code}' --max-time "$TIMEOUT" "$URL" 2>/dev/null || true)
  printf '%s' "${value:-000}"
}

code=$(probe)
if [ "$code" != "200" ]; then
  # При выкатке контейнеры на ноде пересоздаются, и один запрос может получить 502.
  # Повтор через несколько секунд отличает короткий разрыв от настоящей аварии.
  log "первая проверка вернула ${code}, повтор через ${WATCH_RETRY_DELAY_SECONDS:-3} с"
  sleep "${WATCH_RETRY_DELAY_SECONDS:-3}"
  code=$(probe)
fi
now=$(date +%s)
node=$(hostname)

if [ "$code" = "200" ]; then
  if [ -f "$STATE" ]; then
    rm -f "$STATE"
    send_mail "[nestdev.ru] API снова отвечает" \
      "Проверка снаружи (${node}) снова получает 200 от ${URL}.
Время: $(date -u +%Y-%m-%dT%H:%M:%SZ)."
  fi
  log "ok: ${URL} -> ${code}"
  exit 0
fi

last=0
[ -f "$STATE" ] && last=$(cat "$STATE" 2>/dev/null || echo 0)
case "$last" in ''|*[!0-9]*) last=0 ;; esac
if [ $((now - last)) -ge $((REMINDER_HOURS * 3600)) ]; then
  if send_mail "[nestdev.ru] API не отвечает: ${code}" \
    "Проверка снаружи (${node}) получила ${code} от ${URL}.
Отвечать 200 может только живой API; 503 — сломаны хранилище или песочница.
Время: $(date -u +%Y-%m-%dT%H:%M:%SZ).
Панель: https://nestdev.ru/
Повтор письма — не чаще чем через ${REMINDER_HOURS} ч."; then
    printf '%s\n' "$now" > "$STATE"
  fi
else
  log "плохо (${code}), письмо уже было $(date -u -d "@$last" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo "$last")"
fi
exit 1
