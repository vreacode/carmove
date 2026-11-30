import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import numpy as np
import nano_rtsp_detect as detector
from vision.event_rules import Detection


class EvidenceTargetTests(unittest.TestCase):
    def test_snapshot_draws_all_detections_but_events_only_contain_the_new_target(self):
        with tempfile.TemporaryDirectory() as directory:
            events=[('head',.9,[10,20,50,70])]
            detections=[Detection('head',.9,(10,20,50,70)),
                        Detection('head',.85,(100,20,140,70)),
                        Detection('helmet',.95,(180,20,220,70))]
            with patch.object(detector,'plot_one_box') as draw:
                _,meta=detector.save_event_frame(np.zeros((240,320,3),dtype=np.uint8),events,
                                                Path(directory),True,detections=detections)
            self.assertEqual(draw.call_count,3)
            self.assertEqual(len(meta['events']),1)
            self.assertEqual(len(meta['detections']),3)
            labels=[call.kwargs['label'] for call in draw.call_args_list]
            self.assertEqual(sum(label.startswith('ALERT ') for label in labels),1)

    def test_legacy_call_without_context_still_draws_each_new_event(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(detector,'plot_one_box') as draw:
            _,meta=detector.save_event_frame(np.zeros((240,320,3),dtype=np.uint8),
                [('head',.9,[10,20,50,70]),('head',.8,[100,20,140,70])],Path(directory),True)
            self.assertEqual(draw.call_count,2)
            self.assertEqual(len(meta['events']),2)

if __name__=='__main__':unittest.main()
