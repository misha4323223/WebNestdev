#!/usr/bin/env bash
# Установка арбитра кворума на node-3. Повторный запуск безопасен.
#
# Арбитр не входит в HA-контур: он только наблюдает, отвечает ли PostgreSQL нод
# снаружи, и этим запрещает promotion, пока база peer'а жива. Секретов нет.
#
#   sudo bash install-witness.sh
#   SRC=/tmp/webnestdev-witness sudo bash install-witness.sh   # файлы в другом каталоге
set -euo pipefail

SRC="${SRC:-$(cd "$(dirname "$0")" && pwd)}"
DST=/opt/webnestdev-ha

for file in witness_server.py webnestdev-witness.service; do
  [ -f "$SRC/$file" ] || { echo "нет $SRC/$file" >&2; exit 1; }
done

install -d -m 755 "$DST"
install -m 644 "$SRC/witness_server.py" "$DST/witness_server.py"
install -m 644 "$SRC/webnestdev-witness.service" /etc/systemd/system/webnestdev-witness.service

systemctl daemon-reload
systemctl enable --now webnestdev-witness.service
systemctl restart webnestdev-witness.service

listen=$(sed -n 's/^Environment=WITNESS_LISTEN=//p' /etc/systemd/system/webnestdev-witness.service)
echo "installed $DST/witness_server.py and webnestdev-witness.service (listen ${listen:-см. юнит})"
echo "check: curl -fsS http://${listen:-10.0.0.6:8792}/health"
