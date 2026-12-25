"""Снимок состояния HA для API.

Контроллер уже знает роль базы, доступность peer и фазу переключения. Писать это в
отдельный файл дешевле, чем давать приложению доступ к `pg_stat_replication` и системным
юнитам: API читает общий `data/ha-status-<node>.json` и не дублирует SQL/проверки.

Секретов здесь нет: только роль, лаг в байтах, статус WAL receiver и фаза контроллера.

Файл обновляется на месте, без замены через rename: при замене каждые 5 секунд менялся
inode/gfid, и Gluster FUSE на соседней ноде кешировал старый gfid. Чтение падало со
Stale file handle/ENOENT, health видел «нет снимка» и слал ложную тревогу. JSON
дополняется пробелами до фиксированной длины, поэтому читатель не видит обрезанный файл.
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import postgres

STATUS_DIR = Path(os.environ.get("HA_STATUS_DIR", "/var/lib/webnestdev/data"))
# Текущий снимок ~270–290 байт; запас покрывает рост чисел лага и смену фазы.
STATUS_MIN_BYTES = 1024


def _role(local_primary: bool | None) -> str:
    if local_primary is True:
        return "primary"
    if local_primary is False:
        return "standby"
    return "unknown"


def snapshot(node: str, state: dict, local_primary: bool | None) -> dict:
    role = _role(local_primary)
    streams: int | None = None
    lag: int | None = None
    receiver: str | None = None
    if local_primary is True:
        replication = postgres.replication_streams()
        if replication is not None:
            streams, lag = replication
    elif local_primary is False:
        receiver = postgres.wal_receiver_status()

    return {
        "node": node,
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "updatedAtUnix": int(time.time()),
        "role": role,
        "phase": str(state.get("phase") or "passive"),
        "peerReachable": postgres.primary_reachable(),
        "replicationStreams": streams,
        "replicationLagBytes": lag,
        "walReceiverStatus": receiver,
        "archiveReady": state.get("archive_ready"),
        "servicesStarted": bool(state.get("services_started")),
    }


def write(node: str, state: dict, local_primary: bool | None) -> Path | None:
    """Обновить снимок на месте, не меняя inode; ошибка не должна ронять контроллер."""
    path = STATUS_DIR / f"ha-status-{node}.json"
    try:
        STATUS_DIR.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(snapshot(node, state, local_primary), ensure_ascii=False).encode("utf-8")
        # Хвостовые пробелы допустимы в JSON. Одинаковая длина записи убирает окно, когда
        # читатель на другой ноде видит пустой или недописанный файл.
        padded = payload.ljust(STATUS_MIN_BYTES, b" ") if len(payload) <= STATUS_MIN_BYTES else payload
        fd = os.open(path, os.O_WRONLY | os.O_CREAT, 0o644)
        try:
            os.pwrite(fd, padded, 0)
            if os.fstat(fd).st_size != len(padded):
                os.ftruncate(fd, len(padded))
        finally:
            os.close(fd)
        os.chmod(path, 0o644)
        return path
    except OSError as error:
        print(f"[ha-status] не удалось записать {path}: {error}", flush=True)
        return None
