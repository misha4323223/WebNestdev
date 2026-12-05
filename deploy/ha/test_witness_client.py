import unittest
from unittest.mock import patch

import witness_client

URL = "http://10.0.0.6:8792"


class AllowPromotionTests(unittest.TestCase):
    """Правило: арбитр может только запретить promotion, оставляя MWS fencing обязательным."""

    def allow(self, *, url: str = "", required: bool = False, observed: dict | None = None):
        with (
            patch.object(witness_client, "WITNESS_URL", url),
            patch.object(witness_client, "REQUIRED", required),
            patch.object(witness_client, "observe", return_value=observed),
        ):
            return witness_client.allow_promotion("node-2")

    def test_disabled_witness_keeps_previous_behaviour(self) -> None:
        # Пока HA_WITNESS_URL пуст, контроллер на нодах работает как раньше.
        allowed, reason = self.allow(observed={"peer": "node-2", "reachable": True})
        self.assertTrue(allowed)
        self.assertIn("не настроен", reason)

    def test_witness_seeing_peer_blocks_promotion(self) -> None:
        # Главный случай: MWS мог соврать, база peer'а жива — повышать нельзя.
        allowed, reason = self.allow(url=URL, observed={"peer": "node-2", "reachable": True})
        self.assertFalse(allowed)
        self.assertIn("продолжает видеть", reason)

    def test_witness_not_seeing_peer_allows_promotion(self) -> None:
        allowed, reason = self.allow(url=URL, observed={"peer": "node-2", "reachable": False})
        self.assertTrue(allowed)
        self.assertIn("тоже не видит", reason)

    def test_unreachable_witness_falls_back_to_mws(self) -> None:
        # Арбитр не должен быть точкой отказа: его выключение не блокирует failover.
        allowed, reason = self.allow(url=URL, observed=None)
        self.assertTrue(allowed)
        self.assertIn("MWS fencing", reason)

    def test_required_witness_blocks_on_failure(self) -> None:
        allowed, reason = self.allow(url=URL, required=True, observed=None)
        self.assertFalse(allowed)
        self.assertIn("HA_WITNESS_REQUIRED", reason)


class _Response:
    def __init__(self, body: bytes) -> None:
        self._body = body

    def __enter__(self) -> "_Response":
        return self

    def __exit__(self, *_args: object) -> bool:
        return False

    def read(self) -> bytes:
        return self._body


class ObserveTests(unittest.TestCase):
    def setUp(self) -> None:
        self._saved = witness_client.WITNESS_URL
        witness_client.WITNESS_URL = URL

    def tearDown(self) -> None:
        witness_client.WITNESS_URL = self._saved

    def test_reads_reachability_and_quotes_peer(self) -> None:
        body = b'{"peer": "node-2", "reachable": false, "checkedAt": "2026-12-05T10:00:00Z"}'
        with patch.object(witness_client.urllib.request, "urlopen", return_value=_Response(body)) as open_url:
            result = witness_client.observe("node-2")

        self.assertEqual(result["reachable"], False)
        self.assertEqual(open_url.call_args.args[0], URL + "/observe?peer=node-2")

    def test_payload_without_reachable_is_not_trusted(self) -> None:
        with patch.object(
            witness_client.urllib.request, "urlopen", return_value=_Response(b'{"peer": "node-2"}')
        ):
            self.assertIsNone(witness_client.observe("node-2"))

    def test_broken_json_is_reported_as_unavailable(self) -> None:
        with patch.object(witness_client.urllib.request, "urlopen", return_value=_Response(b"not json")):
            self.assertIsNone(witness_client.observe("node-2"))

    def test_network_error_is_reported_as_unavailable(self) -> None:
        error = witness_client.urllib.error.URLError("unreachable")
        with patch.object(witness_client.urllib.request, "urlopen", side_effect=error):
            self.assertIsNone(witness_client.observe("node-2"))

    def test_disabled_client_does_not_call_the_network(self) -> None:
        witness_client.WITNESS_URL = ""
        with patch.object(witness_client.urllib.request, "urlopen") as open_url:
            self.assertIsNone(witness_client.observe("node-2"))

        open_url.assert_not_called()


if __name__ == "__main__":
    unittest.main()
