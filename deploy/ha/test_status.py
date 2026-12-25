import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import status


class StatusSnapshotTests(unittest.TestCase):
    def test_primary_snapshot_has_lag_and_no_secrets(self) -> None:
        with (
            patch.object(status.postgres, "replication_streams", return_value=(1, 123)),
            patch.object(status.postgres, "primary_reachable", return_value=True),
        ):
            value = status.snapshot("node-1", {"phase": "passive", "archive_ready": True}, True)
        self.assertEqual(value["role"], "primary")
        self.assertEqual(value["replicationStreams"], 1)
        self.assertEqual(value["replicationLagBytes"], 123)
        self.assertNotIn("password", json.dumps(value).lower())
        self.assertNotIn("database_url", json.dumps(value).lower())

    def test_standby_snapshot_reports_receiver(self) -> None:
        with (
            patch.object(status.postgres, "wal_receiver_status", return_value="streaming"),
            patch.object(status.postgres, "primary_reachable", return_value=True),
        ):
            value = status.snapshot("node-2", {"phase": "passive"}, False)
        self.assertEqual(value["role"], "standby")
        self.assertEqual(value["walReceiverStatus"], "streaming")

    def test_write_updates_file_in_place_with_same_inode(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(status, "STATUS_DIR", Path(tmp)),
                patch.object(status.postgres, "replication_streams", return_value=(1, 0)),
                patch.object(status.postgres, "primary_reachable", return_value=True),
                patch.object(status.postgres, "wal_receiver_status", return_value="streaming"),
            ):
                first = status.write("node-1", {"phase": "passive"}, True)
                self.assertIsNotNone(first)
                inode = Path(tmp, "ha-status-node-1.json").stat().st_ino
                second = status.write("node-1", {"phase": "promote"}, False)
                self.assertIsNotNone(second)
                path = Path(tmp, "ha-status-node-1.json")
                value = json.loads(path.read_text(encoding="utf-8"))
                self.assertEqual(path.stat().st_ino, inode)
                self.assertEqual(path.stat().st_mode & 0o777, 0o644)
                self.assertGreaterEqual(path.stat().st_size, status.STATUS_MIN_BYTES)
            self.assertEqual(value["node"], "node-1")
            self.assertEqual(value["role"], "standby")
            self.assertEqual(value["phase"], "promote")


if __name__ == "__main__":
    unittest.main()
