"""Synthetic rule checks, separate from the real-device experiment."""
import io
from pathlib import Path
import tempfile
import unittest
from PIL import Image
from review_service import ReviewEngine, decide, make_app


def box(label, conf, bbox=(10, 10, 80, 100)):
    return dict(label=label, conf=conf, bbox=list(bbox))


class ReviewTests(unittest.TestCase):
    def test_second_result_controls_alarm_not_edge_confidence(self):
        self.assertEqual(decide(box('head', .99), [box('helmet', .9)])['conclusion'], 'dismissed')
        self.assertEqual(decide(box('head', .45), [box('head', .9)])['conclusion'], 'confirmed')

    def test_other_person_and_uncertainty_cannot_clear_candidate(self):
        self.assertEqual(decide(box('head', .9), [box('helmet', .95, (180,10,240,100))])['conclusion'], 'needs_review')
        self.assertEqual(decide(box('head', .9), [])['conclusion'], 'needs_review')
        self.assertEqual(decide(box('head', .9), [box('head', .45)])['conclusion'], 'needs_review')
        self.assertEqual(decide(box('head', .9), [box('head', .9), box('helmet', .9)])['conclusion'], 'needs_review')

    def test_persist_readback_duplicate_and_conflict(self):
        with tempfile.TemporaryDirectory() as directory:
            image = io.BytesIO()
            Image.new('RGB', (300,200), 'white').save(image, format='JPEG')
            calls = []
            def independent(jpeg):
                calls.append(len(jpeg))
                return [box('head', .88)]
            engine = ReviewEngine(Path(directory), independent, {'mode':'synthetic-test'})
            meta = {'event_id':'unit-event-1', 'timestamp':'20261130_120000_000001', 'events':[box('head', .4)]}
            result = engine.process(meta, image.getvalue())
            self.assertEqual(result['review']['conclusion'], 'confirmed')
            self.assertEqual(len(engine.rows()), 1)
            self.assertAlmostEqual(engine.rows()[0]['confidence'], .88)
            self.assertEqual(engine.process(meta, image.getvalue())['alert_id'], result['alert_id'])
            self.assertEqual(len(calls), 1)
            with self.assertRaises(ValueError):
                engine.process({**meta, 'events':[box('head', .8)]}, image.getvalue())
            self.assertEqual(len(engine.rows()), 1)

    def test_invalid_jpeg_is_rejected_before_inference(self):
        with tempfile.TemporaryDirectory() as directory:
            engine = ReviewEngine(Path(directory), lambda _: self.fail('inference must not run'), {})
            with self.assertRaises(ValueError):
                engine.process({'event_id':'invalid', 'timestamp':'now', 'events':[box('head', .8)]}, b'not-jpeg')

    def test_http_authentication_and_dismissed_candidate_writes_no_alert(self):
        from fastapi.testclient import TestClient
        import json
        with tempfile.TemporaryDirectory() as directory:
            engine = ReviewEngine(Path(directory), lambda _:[box('helmet', .91)], {'mode':'synthetic-test'})
            client = TestClient(make_app(engine, 'test-token'))
            self.assertEqual(client.get('/alerts').status_code, 401)
            image = io.BytesIO()
            Image.new('RGB', (300,200), 'white').save(image,format='JPEG')
            meta = {'event_id':'http-1', 'timestamp':'20261130_120000_000002', 'events':[box('head',.95)]}
            headers = {'X-Course-Token':'test-token'}
            response = client.post('/events/candidates',headers=headers,
                data={'candidate':json.dumps(meta)},files={'image':('a.jpg',image.getvalue(),'image/jpeg')})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['review']['conclusion'], 'dismissed')
            self.assertEqual(client.get('/alerts',headers=headers).json()['items'], [])
            self.assertEqual(client.get('/reviews/http-1',headers=headers).json()['event_id'], 'http-1')


if __name__ == '__main__':
    unittest.main(verbosity=2)
