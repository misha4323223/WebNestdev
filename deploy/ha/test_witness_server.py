import socket
import threading
import unittest
from unittest.mock import patch

import witness_server


class FakePostgres:
    """Принимает соединение, читает SSLRequest и отвечает один байт (или закрывает)."""

    def __init__(self, answer: bytes | None) -> None:
        self._socket = socket.socket()
        self._socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._socket.bind(("127.0.0.1", 0))
        self._socket.listen(1)
        self.address = self._socket.getsockname()
        self._answer = answer
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self) -> None:
        try:
            connection, _ = self._socket.accept()
            with connection:
                connection.recv(8)
                if self._answer is not None:
                    connection.sendall(self._answer)
        except OSError:
            pass

    def close(self) -> None:
        self._socket.close()


class ParsePeersTests(unittest.TestCase):
    def test_reads_names_and_addresses(self) -> None:
        peers = witness_server.parse_peers("node-1=10.0.0.4:5433, node-2=10.0.0.5:5433")
        self.assertEqual(peers, {"node-1": ("10.0.0.4", 5433), "node-2": ("10.0.0.5", 5433)})

    def test_default_port_is_used(self) -> None:
        self.assertEqual(witness_server.parse_peers("node-1=10.0.0.4"), {"node-1": ("10.0.0.4", 5433)})

    def test_broken_items_are_skipped(self) -> None:
        self.assertEqual(witness_server.parse_peers("мусор,node-1=10.0.0.4:abc,=10.0.0.5:5433"), {})


class ProbeTests(unittest.TestCase):
    def test_postgres_answer_means_reachable(self) -> None:
        # HAProxy с живым backend отвечает 'N' (TLS не согласован) — это PostgreSQL.
        server = FakePostgres(b"N")
        try:
            self.assertTrue(witness_server.probe(*server.address, timeout=2))
        finally:
            server.close()

    def test_closed_connection_means_unreachable(self) -> None:
        # Так ведёт себя HAProxy с мёртвым backend: TCP есть, PostgreSQL молчит.
        server = FakePostgres(None)
        try:
            self.assertFalse(witness_server.probe(*server.address, timeout=2))
        finally:
            server.close()

    def test_refused_port_means_unreachable(self) -> None:
        # Порт никто не слушает. Закрывать FakePostgres здесь нельзя: поток,
        # заблокированный в accept(), держит сокет живым, и порт продолжает отвечать.
        free = socket.socket()
        free.bind(("127.0.0.1", 0))
        address = free.getsockname()
        free.close()
        self.assertFalse(witness_server.probe(*address, timeout=1))


class MetricsTests(unittest.TestCase):
    def test_exposes_observation_per_peer(self) -> None:
        server = FakePostgres(b"N")
        try:
            with (
                patch.object(witness_server, "PEERS", {"node-1": server.address}),
                patch.object(witness_server, "_cache", {}),
            ):
                text = witness_server.metrics()
        finally:
            server.close()

        self.assertIn("webnestdev_witness_up 1", text)
        self.assertIn('webnestdev_witness_peer_reachable{peer="node-1"} 1', text)


if __name__ == "__main__":
    unittest.main()
