"""Assistant development checks, separate from the student's formal run."""
from pathlib import Path
import tempfile
import unittest

from demo import run_experiment, verify_result


class DemoDevelopmentChecks(unittest.TestCase):
    def test_one_event_over_http_is_stored_and_read_back(self):
        with tempfile.TemporaryDirectory() as folder:
            result = run_experiment(Path(folder), operator="助手开发自检")
            self.assertTrue(result["passed"], result)
            self.assertEqual(result["actual"]["registered"], 1)
            self.assertEqual(result["operator"], "助手开发自检")

    def test_wrong_source_or_late_result_is_not_passed(self):
        expected = {"source_timestamp": "event-A", "registered": 1}
        self.assertFalse(verify_result(expected, {"source_timestamp": "event-B", "registered": 1}, 1, 2000))
        self.assertFalse(verify_result(expected, dict(expected), 2001, 2000))


if __name__ == "__main__":
    unittest.main(verbosity=2)
