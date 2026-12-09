#!/usr/bin/env bash
# Установка нормализатора владельца проектных каталогов. Идемпотентна и не перезапускает API:
# правится только host-состояние (скрипт + systemd-юниты), сам сервис не трогается.
#
# Зачем отдельный установщик: эта установка жила только в install-storage-guard.sh, который
# запускают руками. На node-1 поэтому осталась версия от 10.11.2026 — без блока `.secret-runtime*`
# и без корня workspaces: таймер крутился каждую минуту, но не чинил ни то, ни другое, а в API
# шли EACCES на `.secret-runtime-ca` и EPERM на node_modules. Теперь эту установку вызывают и
# выкатка, и storage-guard, поэтому drift больше не воспроизводится вручную.
set -euo pipefail

SRC=$(cd "$(dirname "$0")" && pwd)

as_root() {
  if [ "$(id -u)" = "0" ]; then
    "$@"
  else
    sudo -n "$@"
  fi
}

as_root install -m 755 "$SRC/sandbox-ownership.sh" /usr/local/sbin/webnestdev-sandbox-ownership
as_root install -m 644 "$SRC/webnestdev-sandbox-ownership.service" /etc/systemd/system/webnestdev-sandbox-ownership.service
as_root install -m 644 "$SRC/webnestdev-sandbox-ownership.timer" /etc/systemd/system/webnestdev-sandbox-ownership.timer
as_root systemctl daemon-reload
as_root systemctl enable webnestdev-sandbox-ownership.timer >/dev/null
as_root systemctl start webnestdev-sandbox-ownership.timer
# Один прогон сразу: после выкатки чужой владелец не должен ждать следующей минуты.
as_root systemctl start webnestdev-sandbox-ownership.service || true
echo "ownership установлен: таймер $(systemctl is-active webnestdev-sandbox-ownership.timer)"
