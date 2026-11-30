import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from vision.event_rules import Detection


class EpisodeTests(unittest.TestCase):
    def setUp(self):
        source = ROOT/'vision/helmet_events.py'
        self.assertTrue(source.exists(), 'target-level helmet event gate is not implemented')
        spec = importlib.util.spec_from_file_location('vision.helmet_gate_test', source)
        self.module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = self.module
        spec.loader.exec_module(self.module)
        self.gate = self.module.HelmetEventGate()

    def head(self, x=10, confidence=.8):
        return Detection('head', confidence, (x, 10, x+40, 60))

    def test_continuous_person_registers_once_even_after_many_minutes(self):
        emitted = []
        for index in range(1200):
            emitted += self.gate.update(index*.2, [self.head(10+index%5)])
        self.assertEqual(len(emitted), 1)

    def test_two_people_are_not_merged_by_a_global_cooldown(self):
        emitted = []
        for index in range(3):
            emitted += self.gate.update(index*.2, [self.head(10), self.head(180)])
        self.assertEqual(len(emitted), 2)
        self.assertNotEqual(emitted[0].track_id, emitted[1].track_id)

    def test_brief_missing_does_not_realert_but_long_absence_does(self):
        first = sum((self.gate.update(t, [self.head()]) for t in (0, .2, .4)), [])
        self.gate.update(3, [])
        self.assertEqual(self.gate.update(6, [self.head()]), [])
        self.gate.update(17, [])
        second = sum((self.gate.update(t, [self.head()]) for t in (18, 18.2, 18.4)), [])
        self.assertEqual((len(first), len(second)), (1,1))
        self.assertNotEqual(first[0].track_id, second[0].track_id)

    def test_stably_wearing_a_helmet_starts_a_new_episode_on_next_violation(self):
        first = sum((self.gate.update(t, [self.head()]) for t in (0,.2,.4)), [])
        hat = Detection('helmet', .9, (10,10,50,60))
        for t in (1,2,3,4.2):
            self.assertEqual(self.gate.update(t, [hat]), [])
        second = sum((self.gate.update(t, [self.head()]) for t in (4.4,4.6,4.8)), [])
        self.assertEqual((len(first), len(second)), (1,1))

    def test_one_frame_label_flicker_does_not_start_another_episode(self):
        emitted = sum((self.gate.update(t, [self.head()]) for t in (0,.2,.4)), [])
        self.gate.update(.6, [Detection('helmet', .9, (10,10,50,60))])
        for t in (.8,1,1.2,1.4):
            emitted += self.gate.update(t, [self.head()])
        self.assertEqual(len(emitted), 1)

    def test_confidence_increase_does_not_create_a_second_candidate(self):
        emitted = sum((self.gate.update(t, [self.head(confidence=.44)]) for t in (0,.2,.4)), [])
        for t in (.6,.8,1):
            emitted += self.gate.update(t, [self.head(confidence=.9)])
        self.assertEqual(len(emitted),1)
        self.assertEqual(emitted[0].confidence,.44)

    def test_new_person_can_enter_while_another_violation_is_active(self):
        for t in (0,.2,.4):
            self.gate.update(t, [self.head()])
        emitted = sum((self.gate.update(t, [self.head(),self.head(180)]) for t in (.6,.8,1)), [])
        self.assertEqual(len(emitted),1)
        self.assertEqual(emitted[0].bbox[0],180)

    def test_gate_to_store_only_inserts_and_notifies_once(self):
        from dashboard_platform.agent.alerts import AlertStore
        with tempfile.TemporaryDirectory() as directory:
            store = AlertStore(Path(directory))
            for index in range(100):
                detections = self.gate.update(index*.2, [self.head()])
                if detections:
                    store.ingest({'timestamp': 'test-frame-'+str(index), 'events':[
                        {'label':d.label,'conf':d.confidence,'bbox':list(d.bbox)} for d in detections
                    ]}, b'\xff\xd8\xff\xe0synthetic-test\xff\xd9')
            self.assertEqual(store.summary()['registered'],1)
            self.assertEqual(len(store.updates('2000-01-01T00:00:00+00:00')),1)

if __name__ == '__main__':
    unittest.main()
