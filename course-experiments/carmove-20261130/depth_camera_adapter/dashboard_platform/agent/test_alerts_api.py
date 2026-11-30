import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from . import app as agent_app
from .alerts import AlertStore

JPEG = b"\xff\xd8\xff\xe0api-test-image\xff\xd9"


class AlertApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = AlertStore(Path(self.temp.name))
        self.token_patch = patch.object(agent_app.settings, "agent_token", "test-agent-token")
        self.token_patch.start()
        self.addCleanup(self.token_patch.stop)
        self.store_patch = patch.object(agent_app, "alert_store", self.store, create=True)
        self.store_patch.start()
        self.addCleanup(self.store_patch.stop)
        self.client = TestClient(agent_app.app, client=("127.0.0.1", 12345))

    def tearDown(self):
        self.client.close()

    def test_loopback_upload_and_ui_inbox_require_authentication(self):
        response = self.client.post(
            "/events/candidates",
            data={"meta": json.dumps({"timestamp": "20261128_120000_000001", "events": [
                {"label": "head", "conf": .59, "bbox": [10, 20, 80, 120]}
            ]})},
            files={"image": ("candidate.jpg", JPEG, "image/jpeg")},
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["action"], "pending")
        self.assertEqual(self.client.get("/alerts/inbox").status_code, 401)
        inbox = self.client.get("/alerts/inbox", headers={"Authorization": "Bearer test-agent-token"})
        self.assertEqual(inbox.status_code, 200, inbox.text)
        self.assertEqual(len(inbox.json()), 1)

    def test_candidate_upload_rejects_non_loopback_peer(self):
        remote = TestClient(agent_app.app, client=("192.0.2.10", 12345))
        self.addCleanup(remote.close)
        response = remote.post(
            "/events/candidates",
            data={"meta": "{}"},
            files={"image": ("candidate.jpg", JPEG, "image/jpeg")},
        )
        self.assertEqual(response.status_code, 403)

    def test_confirm_endpoint_registers_pending_candidate(self):
        event_id = self.store.ingest(
            {"timestamp": "20261128_120000_000002", "events": [
                {"label": "head", "conf": .59, "bbox": [10, 20, 80, 120]}
            ]},
            JPEG,
        )["items"][0]["id"]
        headers = {"Authorization": "Bearer test-agent-token"}

        response = self.client.post(f"/alerts/{event_id}/confirm", headers=headers)

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["review_mode"], "manual")
        self.assertEqual(len(self.store.database_rows()), 1)

    def test_dashboard_and_csv_require_auth_and_validate_range(self):
        headers = {"Authorization": "Bearer test-agent-token"}
        self.assertEqual(self.client.get("/alerts/dashboard").status_code, 401)
        dashboard = self.client.get("/alerts/dashboard?period=today", headers=headers)
        self.assertEqual(dashboard.status_code, 200, dashboard.text)
        self.assertEqual(dashboard.json()["threshold"], .6)
        self.assertIn("device_name", dashboard.json())
        self.assertEqual(self.client.get("/alerts/dashboard?period=custom&start=no&end=no", headers=headers).status_code, 400)
        self.assertEqual(self.client.get("/alerts/export").status_code, 401)
        export = self.client.get("/alerts/export?period=week", headers=headers)
        self.assertEqual(export.status_code, 200, export.text)
        self.assertIn("text/csv", export.headers["content-type"])


if __name__ == "__main__":
    unittest.main()
