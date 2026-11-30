import csv
from datetime import datetime, timedelta, timezone
import io
from pathlib import Path
import tempfile
import unittest

from .alerts import AlertStore, AlertValidationError

JPEG = b"\xff\xd8\xff\xe0dashboard-test\xff\xd9"


class AlertDashboardTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = AlertStore(Path(self.temp.name))

    def add(self, index, confidence=.8, registered_at=None):
        item = self.store.ingest({"timestamp": f"20261129_120000_{index:06d}", "events": [
            {"label": "head", "conf": confidence, "bbox": [1, 2, 3, 4]}
        ]}, JPEG)["items"][0]
        if registered_at:
            with self.store._connect() as db:
                db.execute("UPDATE alerts SET registered_at=? WHERE id=?", (registered_at, item["id"]))
        return item

    def test_empty_dashboard_has_zero_buckets_and_configured_threshold(self):
        result = self.store.dashboard(period="today")
        self.assertEqual(result["summary"]["registered"], 0)
        self.assertEqual(result["threshold"], .6)
        self.assertEqual(len(result["trend"]), 24)
        self.assertTrue(all(bucket["count"] == 0 for bucket in result["trend"]))

    def test_date_filter_counts_registration_time_in_beijing_and_keeps_pending_backlog(self):
        self.add(1, registered_at="2026-11-28T15:59:59+00:00")
        self.add(2, registered_at="2026-11-28T16:00:00+00:00")
        self.add(3, confidence=.5)
        result = self.store.dashboard(period="custom", start="2026-11-29", end="2026-11-29")
        self.assertEqual(result["summary"]["registered"], 1)
        self.assertEqual(result["summary"]["pending"], 1)
        self.assertEqual(sum(bucket["count"] for bucket in result["trend"]), 1)

    def test_pagination_and_csv_export_include_all_filtered_records(self):
        for i in range(1, 14):
            self.add(i, registered_at="2026-11-29T02:00:00+00:00")
        result = self.store.dashboard(period="custom", start="2026-11-29", end="2026-11-29", page=2, page_size=10)
        self.assertEqual(len(result["items"]), 3)
        self.assertEqual(result["total"], 13)
        exported = self.store.export_csv(period="custom", start="2026-11-29", end="2026-11-29", device_name="jetson-nano")
        rows = list(csv.reader(io.StringIO(exported.decode("utf-8-sig"))))
        self.assertEqual(len(rows), 14)
        self.assertIn("设备", rows[0])
        self.assertIn("jetson-nano", rows[1])

    def test_invalid_or_excessive_custom_ranges_are_rejected(self):
        for start, end in [("bad", "2026-11-29"), ("2026-11-29", "2026-11-28"), ("2026-01-01", "2026-11-29")]:
            with self.subTest(start=start), self.assertRaises(AlertValidationError):
                self.store.dashboard(period="custom", start=start, end=end)

    def test_pending_count_is_not_truncated_to_the_display_limit(self):
        for i in range(1, 104):
            self.add(i, confidence=.5)
        self.assertEqual(self.store.dashboard()["summary"]["pending"], 103)


if __name__ == "__main__":
    unittest.main()
