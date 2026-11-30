import tempfile
import unittest
from pathlib import Path
from dashboard_platform.agent.alerts import AlertStore

JPEG = b'\xff\xd8\xff\xe0synthetic-notice-test\xff\xd9'


def event(conf=.9, timestamp='20261129_150000_000001', box=None):
    return {'timestamp':timestamp, 'events':[{'label':'head','conf':conf,'bbox':box or [10,20,80,120]}]}


class MessageTests(unittest.TestCase):
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root=Path(self.directory.name)
        self.store=AlertStore(self.root)

    def test_automatic_registration_is_an_unread_message_without_pending_review(self):
        self.store.ingest(event(),JPEG)
        result=self.store.messages()
        self.assertEqual(result['unread'],1)
        self.assertEqual(result['items'][0]['message_state'],'auto')
        self.assertEqual(self.store.summary()['pending'],0)
        self.assertEqual(self.store.summary()['registered'],1)

    def test_pending_candidate_is_a_message_but_still_not_in_sqlite(self):
        self.store.ingest(event(.44),JPEG)
        self.assertEqual(self.store.messages()['unread'],1)
        self.assertEqual(self.store.messages()['items'][0]['message_state'],'pending')
        self.assertEqual(self.store.database_rows(),[])

    def test_reading_is_persistent_and_does_not_confirm_a_pending_candidate(self):
        identifier=self.store.ingest(event(.44),JPEG)['items'][0]['id']
        self.store.mark_messages_read([identifier])
        reopened=AlertStore(self.root)
        self.assertEqual(reopened.messages()['unread'],0)
        self.assertEqual(len(reopened.messages()['items']),1)
        self.assertEqual(len(reopened.inbox()),1)
        self.assertEqual(reopened.database_rows(),[])

    def test_duplicate_upload_does_not_create_another_message_or_unread_count(self):
        self.store.ingest(event(),JPEG)
        self.store.mark_messages_read()
        self.store.ingest(event(),JPEG)
        self.assertEqual(self.store.messages()['total'],1)
        self.assertEqual(self.store.messages()['unread'],0)

    def test_two_new_people_in_one_frame_have_two_messages(self):
        payload=event()
        payload['events'].append({'label':'head','conf':.85,'bbox':[150,20,220,120]})
        self.store.ingest(payload,JPEG)
        self.assertEqual(self.store.messages()['total'],2)
        self.assertEqual(self.store.messages()['unread'],2)

    def test_existing_registered_history_is_read_on_first_upgrade(self):
        self.store.ingest(event(),JPEG)
        self.store.message_reads_path.unlink()
        upgraded=AlertStore(self.root)
        self.assertEqual(upgraded.messages()['total'],1)
        self.assertEqual(upgraded.messages()['unread'],0)

    def test_confirmation_updates_state_without_a_second_notice(self):
        identifier=self.store.ingest(event(.44),JPEG)['items'][0]['id']
        self.store.confirm(identifier)
        self.assertEqual(self.store.messages()['total'],1)
        self.assertEqual(self.store.messages()['items'][0]['message_state'],'manual')
        self.assertEqual(self.store.messages()['unread'],0)

if __name__=='__main__':unittest.main()
