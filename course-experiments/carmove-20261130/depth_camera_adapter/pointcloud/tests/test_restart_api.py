import tempfile
from pathlib import Path
import unittest
from unittest.mock import AsyncMock, Mock, patch
from fastapi.testclient import TestClient
import dashboard_platform.server.app as server


class RestartAPITests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)
        self.headers = {'Authorization': 'Bearer ' + server.settings.auth_token}
        self.manager = Mock()
        self.manager.status.return_value = {'state': 'idle'}
        self.manager.request.return_value = {'id':'job', 'state':'queued'}
        self.patch = patch.object(server, 'console_restart', self.manager)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def test_both_routes_require_login_and_never_spawn_for_anonymous(self):
        self.assertEqual(self.client.post('/api/system/restart').status_code, 401)
        self.assertEqual(self.client.get('/api/system/restart-status').status_code, 401)
        self.manager.request.assert_not_called()

    def test_busy_car_returns_conflict_without_spawning(self):
        with patch.object(server.bridge, 'fetch_json', AsyncMock(side_effect=[{'motion_state':{'armed':True}}, {}, {}, {}])):
            response = self.client.post('/api/system/restart', headers=self.headers)
        self.assertEqual(response.status_code, 409)
        self.manager.request.assert_not_called()

    def test_request_accepted_after_live_preflight(self):
        with patch.object(server.bridge, 'fetch_json', AsyncMock(return_value={})) as fetch:
            response = self.client.post('/api/system/restart', headers=self.headers)
        self.assertEqual(response.status_code, 202)
        self.assertEqual(fetch.await_count, 4)
        self.manager.request.assert_called_once()

    def test_active_job_reused_without_second_spawn(self):
        self.manager.status.return_value = {'id': 'job', 'state': 'starting'}
        self.assertEqual(self.client.post('/api/system/restart', headers=self.headers).json()['id'], 'job')
        self.manager.request.assert_not_called()

    def test_status_available_without_agent(self):
        self.manager.status.return_value = {'id':'job', 'state':'failed', 'message':'相机未恢复'}
        with patch.object(server.bridge, 'fetch_json', AsyncMock(side_effect=RuntimeError('offline'))):
            response = self.client.get('/api/system/restart-status', headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['state'], 'failed')

if __name__ == '__main__':
    unittest.main()
