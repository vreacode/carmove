import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


class RestartTests(unittest.TestCase):
    def setUp(self):
        source = ROOT / 'dashboard_platform/server/console_restart.py'
        self.assertTrue(source.exists(), 'restart coordinator has not been implemented')
        spec = importlib.util.spec_from_file_location('console_restart_test', source)
        self.mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.mod)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root/'restart_console.py').write_text('pass')
        self.calls = []
        def spawn(*args, **kwargs):
            self.calls.append((args, kwargs))
            return type('Process', (), {'pid': 1234})()
        self.manager = self.mod.RestartCoordinator(self.root, spawn=spawn)

    def test_duplicate_requests_reuse_same_job(self):
        first = self.manager.request()
        second = self.manager.request()
        self.assertEqual(first['id'], second['id'])
        self.assertEqual(len(self.calls), 1)
        self.assertTrue(self.calls[0][1]['start_new_session'])
        self.assertNotIn('shell', self.calls[0][1])

    def test_failure_is_written_and_can_be_retried(self):
        first = self.manager.request()
        self.mod.write_state(self.root, {**first, 'state': 'failed', 'message': '相机未恢复'})
        self.assertEqual(self.manager.status()['message'], '相机未恢复')
        self.assertNotEqual(self.manager.request()['id'], first['id'])

    def test_launch_failure_is_reported(self):
        def broken(*args, **kwargs):
            raise OSError('cannot spawn')
        self.manager.spawn = broken
        with self.assertRaises(RuntimeError):
            self.manager.request()
        self.assertEqual(self.manager.status()['state'], 'failed')

    def test_busy_state_blocks_restart(self):
        for status in ({'mapping_running': True}, {'navigation_running': True},
                       {'outdoor_recording': True}, {'motion_state': {'armed': True}},
                       {'motion_state': {'cruise_active': True}}, {'base_status': {'running': True}}):
            with self.subTest(status=status), self.assertRaises(RuntimeError):
                self.mod.check_restart_allowed(status, {}, {}, {})
        for category in ('media', 'capture', 'screen'):
            args = [{}, {}, {}, {}]
            args[{'media':1, 'capture':2, 'screen':3}[category]] = {'recording': True, 'running': True}
            with self.subTest(category=category), self.assertRaises(RuntimeError):
                self.mod.check_restart_allowed(*args)
        with self.assertRaises(RuntimeError):
            self.mod.check_restart_allowed({}, {'recording_running': True}, {}, {})
        self.mod.check_restart_allowed({'model_status': {'running': True}}, {}, {}, {})

    def test_process_scope_requires_exact_workdir_module_and_port(self):
        args = ['python', '-m', 'uvicorn', 'dashboard_platform.server.app:app', '--port', '8081']
        self.assertTrue(self.mod.owned_service('server', args, self.root, self.root))
        self.assertFalse(self.mod.owned_service('server', args, self.root/'other', self.root))
        self.assertFalse(self.mod.owned_service('server', args[:-1]+['8080'], self.root, self.root))
        self.assertFalse(self.mod.owned_service('server', ['bash','-c',' '.join(args)], self.root, self.root))

if __name__ == '__main__':
    unittest.main()
