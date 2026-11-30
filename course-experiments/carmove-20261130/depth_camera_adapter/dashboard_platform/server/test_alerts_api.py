import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from . import app as server_app


class AlertProxyTests(unittest.TestCase):
    def setUp(self):
        self.token_patch = patch.object(server_app.settings, "auth_token", "test-ui-token")
        self.token_patch.start()
        self.addCleanup(self.token_patch.stop)
        self.fetch_patch = patch.object(server_app.bridge, "fetch_json", new_callable=AsyncMock)
        self.fetch_json = self.fetch_patch.start()
        self.addCleanup(self.fetch_patch.stop)
        self.client = TestClient(server_app.app)

    def tearDown(self):
        self.client.close()

    def test_inbox_proxy_requires_ui_token_and_forwards_to_agent(self):
        self.fetch_json.return_value = [{"id": "a" * 32}]

        self.assertEqual(self.client.get("/api/alerts/inbox").status_code, 401)
        response = self.client.get(
            "/api/alerts/inbox?limit=7",
            headers={"Authorization": "Bearer test-ui-token"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [{"id": "a" * 32}])
        self.fetch_json.assert_awaited_with("GET", "/alerts/inbox", params={"limit": 7})

    def test_confirm_proxy_preserves_agent_error_status(self):
        import httpx

        request = httpx.Request("POST", "http://agent/alerts/missing/confirm")
        response = httpx.Response(404, request=request, json={"detail": "pending alert not found"})
        self.fetch_json.side_effect = httpx.HTTPStatusError("not found", request=request, response=response)

        result = self.client.post(
            f"/api/alerts/{'b' * 32}/confirm",
            headers={"Authorization": "Bearer test-ui-token"},
        )

        self.assertEqual(result.status_code, 404)
        self.assertEqual(result.json()["detail"], "pending alert not found")

    def test_dashboard_filters_are_proxied_and_export_is_protected(self):
        self.fetch_json.return_value = {"total": 0}
        headers = {"Authorization": "Bearer test-ui-token"}
        self.assertEqual(self.client.get("/api/alerts/dashboard").status_code, 401)
        result = self.client.get("/api/alerts/dashboard?period=custom&start=2026-11-28&end=2026-11-29&page=2", headers=headers)
        self.assertEqual(result.status_code, 200)
        self.fetch_json.assert_awaited_with("GET", "/alerts/dashboard", params={"period": "custom", "start": "2026-11-28", "end": "2026-11-29", "page": 2, "page_size": 10})
        self.assertEqual(self.client.get("/api/alerts/export").status_code, 401)

    def test_csv_download_preserves_content_and_forwards_range(self):
        import httpx
        data = "\ufeff告警编号,设备\r\nabc,jetson-nano\r\n".encode("utf-8")
        response = httpx.Response(200, content=data, request=httpx.Request("GET", "http://agent/alerts/export"))
        with patch.object(server_app.bridge, "request", new_callable=AsyncMock) as request:
            request.return_value = response
            result = self.client.get("/api/alerts/export?period=week", headers={"Authorization": "Bearer test-ui-token"})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.content, data)
        self.assertIn("attachment", result.headers["content-disposition"])
        request.assert_awaited_with("GET", "/alerts/export", params={"period": "week"})


if __name__ == "__main__":
    unittest.main()
