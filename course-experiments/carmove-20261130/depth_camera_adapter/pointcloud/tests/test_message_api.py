import unittest
from unittest.mock import AsyncMock, patch
from fastapi.testclient import TestClient
import dashboard_platform.server.app as server

class MessageAPITests(unittest.TestCase):
    def setUp(self):
        self.client=TestClient(server.app)
        self.headers={'Authorization':'Bearer '+server.settings.auth_token}

    def test_anonymous_requests_cannot_read_or_change_messages(self):
        with patch.object(server.bridge,'fetch_json',AsyncMock()) as bridge:
            self.assertEqual(self.client.get('/api/alerts/messages').status_code,401)
            self.assertEqual(self.client.post('/api/alerts/messages/read',json={'ids':[]}).status_code,401)
            bridge.assert_not_awaited()

    def test_message_query_is_forwarded_with_limit(self):
        payload={'items':[],'unread':0,'total':0}
        with patch.object(server.bridge,'fetch_json',AsyncMock(return_value=payload)) as bridge:
            result=self.client.get('/api/alerts/messages?limit=100',headers=self.headers)
            self.assertEqual(result.json(),payload)
            bridge.assert_awaited_once_with('GET','/alerts/messages',params={'limit':100})

    def test_reading_forwards_only_selected_ids(self):
        identifier='d'*32
        with patch.object(server.bridge,'fetch_json',AsyncMock(return_value={'items':[],'unread':0,'total':0})) as bridge:
            self.assertEqual(self.client.post('/api/alerts/messages/read',headers=self.headers,json={'ids':[identifier]}).status_code,200)
            bridge.assert_awaited_once_with('POST','/alerts/messages/read',json={'ids':[identifier],'all':False})

    def test_invalid_limits_and_oversized_batches_never_reach_agent(self):
        with patch.object(server.bridge,'fetch_json',AsyncMock()) as bridge:
            self.assertEqual(self.client.get('/api/alerts/messages?limit=0',headers=self.headers).status_code,422)
            self.assertEqual(self.client.post('/api/alerts/messages/read',headers=self.headers,json={'ids':['d'*32]*501}).status_code,422)
            bridge.assert_not_awaited()

if __name__=='__main__':unittest.main()
