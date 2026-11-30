"""告警入库门槛：未确认的低置信度候选不得进入 SQLite。"""
import tempfile
import unittest
from pathlib import Path
from datetime import datetime, timezone, timedelta

from dashboard_platform.agent.alerts import AlertStore, AlertValidationError

JPEG = b"\xff\xd8\xff\xe0course-test-image\xff\xd9"


def event(label="head", confidence=.59, timestamp="20261128_120000_000001"):
    return {"timestamp": timestamp, "events": [{"label": label, "conf": confidence, "bbox": [10, 20, 80, 120]}]}


class AlertStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = AlertStore(Path(self.temp.name), confidence_threshold=.60, max_image_bytes=1024)

    def test_low_confidence_is_file_queued_and_not_inserted_before_confirmation(self):
        result = self.store.ingest(event(confidence=.59), JPEG)
        self.assertEqual(result["action"], "pending")
        self.assertEqual(len(self.store.inbox()), 1)
        summary = self.store.summary()
        self.assertEqual(summary["pending"], 1)
        self.assertEqual(summary["registered"], 0)
        self.assertEqual(self.store.database_rows(), [])

    def test_threshold_is_inclusive_for_automatic_registration(self):
        result = self.store.ingest(event(confidence=.60), JPEG)
        self.assertEqual(result["action"], "auto_registered")
        rows = self.store.database_rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["review_mode"], "auto")
        self.assertEqual(self.store.inbox(), [])

    def test_manual_confirmation_moves_candidate_to_database_once(self):
        result = self.store.ingest(event(), JPEG)
        event_id = result["items"][0]["id"]
        first = self.store.confirm(event_id, reviewer="工作人员")
        second = self.store.confirm(event_id, reviewer="工作人员")
        self.assertEqual(first["review_mode"], "manual")
        self.assertEqual(second["id"], event_id)
        self.assertEqual(len(self.store.database_rows()), 1)
        self.assertEqual(self.store.inbox(), [])

    def test_ignore_removes_pending_candidate_without_database_row(self):
        event_id = self.store.ingest(event(), JPEG)["items"][0]["id"]
        result = self.store.ignore(event_id)
        self.assertTrue(result["ignored"])
        self.assertEqual(self.store.inbox(), [])
        self.assertEqual(self.store.database_rows(), [])

    def test_helmet_class_is_not_a_safety_violation(self):
        result = self.store.ingest(event(label="helmet", confidence=.99), JPEG)
        self.assertEqual(result["action"], "ignored_class")
        self.assertEqual(self.store.inbox(), [])
        self.assertEqual(self.store.database_rows(), [])

    def test_duplicate_upload_is_idempotent(self):
        first = self.store.ingest(event(), JPEG)
        second = self.store.ingest(event(), JPEG)
        self.assertEqual(first["items"][0]["id"], second["items"][0]["id"])
        self.assertEqual(len(self.store.inbox()), 1)
        self.assertEqual(self.store.database_rows(), [])

    def test_pending_updates_use_iso_received_time_not_detector_filename_time(self):
        since = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()

        result = self.store.ingest(event(timestamp="20261128_120000_000001"), JPEG)

        changes = self.store.updates(since)
        self.assertEqual(len(changes), 1)
        self.assertEqual(changes[0]["id"], result["items"][0]["id"])
        self.assertEqual(changes[0]["notification_kind"], "pending")
        self.assertIn("T", changes[0]["received_at"])

    def test_invalid_image_unknown_class_and_out_of_range_confidence_are_rejected(self):
        with self.assertRaises(AlertValidationError):
            self.store.ingest(event(), b"not-jpeg")
        with self.assertRaises(AlertValidationError):
            self.store.ingest(event(label="unknown"), JPEG)
        with self.assertRaises(AlertValidationError):
            self.store.ingest(event(confidence=1.5), JPEG)


if __name__ == "__main__":
    unittest.main()
