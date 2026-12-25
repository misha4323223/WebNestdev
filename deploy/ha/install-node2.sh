#!/usr/bin/env bash
# Установка контроллера на node-2. Код общий с node-1; отличаются только env и service.
# Секреты не создаёт: /etc/webnestdev-ha/{mws,regru}.env должны быть положены отдельно
# с правами 600. Повторный запуск безопасен.
set -euo pipefail

SRC=$(cd "$(dirname "$0")" && pwd)
DST=/opt/webnestdev-ha
CONF=/etc/webnestdev-ha

install -d -m 755 "$DST"
install -d -m 700 "$CONF"
install -d -m 755 /var/lib/webnestdev-ha
install -d -m 755 /etc/systemd/system/postgresql@17-main.service.d
mapfile -t HA_RUNTIME_FILES < <(sed -e 's/#.*//' -e '/^[[:space:]]*$/d' "$SRC/runtime-files.txt")
[ "${#HA_RUNTIME_FILES[@]}" -gt 0 ] || { echo "$SRC/runtime-files.txt пуст" >&2; exit 1; }
install -m 644 "${HA_RUNTIME_FILES[@]/#/$SRC/}" "$DST/"
install -m 600 "$SRC/pg-guard-node2.env" "$CONF/guard.env"
install -m 644 "$SRC/webnestdev-pg-guard.conf" /etc/systemd/system/postgresql@17-main.service.d/webnestdev-pg-guard.conf
install -m 644 "$SRC/webnestdev-failover-node2.service" /etc/systemd/system/webnestdev-failover-node2.service
install -d -m 755 /etc/needrestart/conf.d
install -m 644 "$SRC/needrestart-webnestdev.conf" /etc/needrestart/conf.d/99-webnestdev.conf

if ! command -v haproxy >/dev/null 2>&1; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq haproxy
fi

for file in mws.env regru.env replication.env; do
  if [ ! -r "$CONF/$file" ]; then
    echo "missing $CONF/$file (mode 600); install it before starting the controller" >&2
    exit 1
  fi
done

if [ ! -r "$CONF/node2.env" ]; then
  echo "note: $CONF/node2.env is absent; using the defaults from the service" >&2
fi

# Сертификат node-2 (уникальный лист из PKI) должен прийти с node-1 через
# deploy/scripts/node2-sync.sh. Не генерируем здесь общую пару: HAProxy проверяет
# сертификат соседа по отдельному CA и SAN ноды.
if [ -s "$CONF/pg-tls/server.crt" ]; then
  bash "$SRC/pg_tls.sh" apply
else
  echo "pg TLS: $CONF/pg-tls/server.crt отсутствует; TLS включится после node2-sync.sh" >&2
fi

bash "$SRC/pg_hba_probe.sh" 10.0.0.4
RUNNER_CONTAINER=node2-runner bash "$SRC/install-storage-guard.sh"
systemctl daemon-reload
systemctl enable --now haproxy
systemctl enable webnestdev-failover-node2.service
echo "installed $DST and webnestdev-failover-node2.service; secrets: $CONF/{mws,regru}.env"
echo "start with: systemctl start webnestdev-failover-node2.service"
