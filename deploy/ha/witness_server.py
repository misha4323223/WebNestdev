"""Арбитр кворума на node-3: видит ли он PostgreSQL каждой из двух нод.

Promotion standby на двух нодах разрешается только после MWS `power=OFF` peer'а. Это
надёжный fencing, но у него два слепых пятна:

- MWS может ответить устаревшим состоянием, а ВМ peer'а продолжает работать;
- проверка `pg_isready` с самой ноды при разделении сети не отличает мёртвый peer от
  живого, до которого порвался маршрут.

Третья ВМ смотрит на обе ноды снаружи, по другому маршруту. Её ответ «peer всё ещё
отвечает как PostgreSQL» запрещает promotion даже при `power=OFF`: работающую базу
снимать нельзя. Обратный ответ («peer не отвечает») не разрешение, а только снятие
возражения — fencing через MWS остаётся обязательным.

Сервис ничего не решает про роли и не хранит состояние кластера: только наблюдает.
Поэтому его остановка не мешает primary писать, а клиент на нодах отличает «арбитр
говорит нет» от «арбитра нет» (`witness_client.py`).
"""

from __future__ import annotations

import json
import os
import socket
import struct
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

LISTEN = os.environ.get("WITNESS_LISTEN", "10.0.0.6:8792")
NODE = os.environ.get("WITNESS_NODE", "node-3")
PROBE_TIMEOUT = float(os.environ.get("WITNESS_PROBE_TIMEOUT", "2"))
CACHE_SECONDS = float(os.environ.get("WITNESS_CACHE_SECONDS", "2"))
DEFAULT_PEERS = "node-1=10.0.0.4:5433,node-2=10.0.0.5:5433"

# SSLRequest из протокола PostgreSQL: 8 байт длины и код 80877103.
SSL_REQUEST = struct.pack("!ii", 8, 80877103)

_lock = threading.Lock()
_cache: dict[str, dict] = {}


def parse_peers(raw: str) -> dict[str, tuple[str, int]]:
    """`node-1=10.0.0.4:5433,node-2=10.0.0.5:5433` → адреса для наблюдения.

    Некорректные элементы пропускаются: пустой список лучше падения сервиса, а
    отсутствие peer'а клиент увидит как «арбитр его не наблюдает».
    """
    peers: dict[str, tuple[str, int]] = {}
    for item in raw.split(","):
        name, _, address = item.strip().partition("=")
        host, _, port = address.partition(":")
        if not name.strip() or not host.strip():
            continue
        try:
            peers[name.strip()] = (host.strip(), int(port or "5433"))
        except ValueError:
            continue
    return peers


PEERS = parse_peers(os.environ.get("WITNESS_PEERS", DEFAULT_PEERS))


def iso_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def probe(host: str, port: int, timeout: float = PROBE_TIMEOUT) -> bool:
    """Отвечает ли на этом адресе PostgreSQL, а не просто открытый порт.

    TCP-коннект недостаточен: HAProxy принимает соединение и при мёртвом backend, и
    тогда «живой peer» замораживал бы promotion без причины. Поэтому отправляем
    SSLRequest и ждём один байт 'S' или 'N' — так отвечает только PostgreSQL.
    """
    try:
        with socket.create_connection((host, port), timeout=timeout) as connection:
            connection.settimeout(timeout)
            connection.sendall(SSL_REQUEST)
            answer = connection.recv(1)
    except OSError:
        return False
    return answer in (b"S", b"N")


def observe(peer: str) -> dict:
    """Результат наблюдения за одним peer'ом; кеш на CACHE_SECONDS.

    Обе ноды опрашивают арбитр во время promotion, а сам опрос занимает до
    PROBE_TIMEOUT. Без кеша два клиента складывали бы задержки.
    """
    target = PEERS[peer]
    now = time.monotonic()
    with _lock:
        cached = _cache.get(peer)
        if cached and now - float(cached["at"]) < CACHE_SECONDS:
            return cached
    result = {
        "peer": peer,
        "reachable": probe(*target),
        "checkedAt": iso_now(),
        "at": time.monotonic(),
    }
    with _lock:
        _cache[peer] = result
    return result


def metrics() -> str:
    """Формат Prometheus: арбитр жив, кого из нод он видит и как давно проверял."""
    lines = [
        "# TYPE webnestdev_witness_up gauge",
        "webnestdev_witness_up 1",
        "# TYPE webnestdev_witness_peer_reachable gauge",
        "# TYPE webnestdev_witness_peer_checked_seconds_ago gauge",
    ]
    for peer in sorted(PEERS):
        try:
            result = observe(peer)
        except (OSError, KeyError):
            continue
        age = max(0, int(time.monotonic() - float(result["at"])))
        lines.append(f'webnestdev_witness_peer_reachable{{peer="{peer}"}} {int(bool(result["reachable"]))}')
        lines.append(f'webnestdev_witness_peer_checked_seconds_ago{{peer="{peer}"}} {age}')
    return "\n".join(lines) + "\n"


class Handler(BaseHTTPRequestHandler):
    server_version = "webnestdev-witness"

    def do_GET(self) -> None:  # noqa: N802 - имя задано базовым классом
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self._send(200, {"ok": True, "node": NODE, "checkedAt": iso_now(), "peers": sorted(PEERS)})
            return
        if parsed.path == "/observe":
            peer = (parse_qs(parsed.query).get("peer") or [""])[0]
            if peer not in PEERS:
                self._send(404, {"error": "peer не наблюдается", "peers": sorted(PEERS)})
                return
            try:
                result = observe(peer)
            except (OSError, KeyError) as error:
                self._send(503, {"error": f"наблюдение не удалось: {error}"})
                return
            self._send(200, {key: value for key, value in result.items() if key != "at"})
            return
        if parsed.path == "/metrics":
            self._send_text(200, metrics())
            return
        self._send(404, {"error": "not found"})

    def _send(self, status: int, payload: dict) -> None:
        body = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_text(self, status: int, text: str) -> None:
        body = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt: str, *args: object) -> None:
        print(f"[witness] {self.address_string()} {fmt % args}", flush=True)


def parse_listen(raw: str) -> tuple[str, int]:
    host, _, port = raw.rpartition(":")
    if not host:
        raise SystemExit(f"WITNESS_LISTEN должен быть host:port, получено {raw!r}")
    return host, int(port)


def main() -> int:
    host, port = parse_listen(LISTEN)
    if not PEERS:
        print("[witness] WITNESS_PEERS пуст: наблюдать нечего", flush=True)
    server = ThreadingHTTPServer((host, port), Handler)
    print(
        f"[witness] {NODE}: слушаю http://{host}:{port}, наблюдаю "
        + ", ".join(f"{name}={target[0]}:{target[1]}" for name, target in sorted(PEERS.items())),
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
