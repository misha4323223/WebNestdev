"""Клиент арбитра на node-1/node-2: возражение против promotion.

Правило одностороннее: арбитр может только **запретить** promotion — если он продолжает
видеть PostgreSQL peer'а. Разрешения он не выдаёт, fencing через MWS остаётся
обязательным: без `power=OFF` контроллер standby не повышает.

Деградация выбрана сознательно:

- арбитр не настроен или недоступен → поведение прежнее (только MWS), в журнал идёт
  явная запись; `HA_WITNESS_REQUIRED=1` делает арбитра обязательным;
- арбитр отвечает «peer отвечает как PostgreSQL» → promotion запрещён, даже если MWS
  уже подтвердил `power=OFF`: база peer'а жива, снимать её нельзя.

Так третья ВМ добавляет независимую проверку и не становится точкой отказа: её
выключение не мешает ни primary писать, ни контроллеру работать.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request

WITNESS_URL = os.environ.get("HA_WITNESS_URL", "").strip().rstrip("/")
REQUIRED = os.environ.get("HA_WITNESS_REQUIRED", "0") == "1"
TIMEOUT = float(os.environ.get("HA_WITNESS_TIMEOUT", "3"))


def enabled() -> bool:
    return bool(WITNESS_URL)


def observe(peer: str) -> dict | None:
    """Наблюдение арбитра за peer'ом; None — арбитр недоступен или ответил не по формату."""
    if not enabled():
        return None
    url = f"{WITNESS_URL}/observe?peer={urllib.parse.quote(peer)}"
    try:
        with urllib.request.urlopen(url, timeout=TIMEOUT) as response:
            payload = json.loads(response.read().decode("utf-8", "replace"))
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return None
    if not isinstance(payload, dict) or not isinstance(payload.get("reachable"), bool):
        return None
    return payload


def allow_promotion(peer: str) -> tuple[bool, str]:
    """Можно ли повышать локальный standby; второй элемент — причина для журнала."""
    if not enabled():
        return True, "арбитр не настроен: решение принимает MWS fencing"
    result = observe(peer)
    if result is None:
        if REQUIRED:
            return False, f"арбитр {WITNESS_URL} недоступен, а HA_WITNESS_REQUIRED=1: promotion запрещён"
        return True, f"арбитр {WITNESS_URL} недоступен: promotion опирается только на MWS fencing"
    if result["reachable"]:
        return False, f"арбитр {WITNESS_URL} продолжает видеть PostgreSQL {peer}"
    return True, f"арбитр {WITNESS_URL} тоже не видит PostgreSQL {peer}"
