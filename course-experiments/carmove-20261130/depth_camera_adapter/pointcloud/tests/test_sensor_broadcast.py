import asyncio
import importlib.util
from pathlib import Path
import unittest

SOURCE = Path(__file__).resolve().parents[2] / 'dashboard_platform/server/hub.py'
spec = importlib.util.spec_from_file_location('broadcast_under_test', SOURCE)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Client:
    def __init__(self, stuck=False):
        self.stuck = stuck
        self.frames = []
        self.closed = False

    async def send_json(self, payload):
        if self.stuck:
            await asyncio.Event().wait()
        self.frames.append(payload)

    async def close(self, **kwargs):
        self.closed = True


class BroadcastTests(unittest.IsolatedAsyncioTestCase):
    async def test_stalled_browser_does_not_block_new_cloud_frames(self):
        hub = module.BroadcastHub()
        fast, stuck = Client(), Client(True)
        hub.sensor_clients.update((fast, stuck))
        try:
            await asyncio.wait_for(hub.broadcast_sensor({'seq': 1}), 1.5)
        except asyncio.TimeoutError:
            self.fail('a stalled browser blocked the entire sensor stream')
        await asyncio.wait_for(hub.broadcast_sensor({'seq': 2}), 1.5)
        self.assertEqual([f['seq'] for f in fast.frames], [1, 2])
        self.assertNotIn(stuck, hub.sensor_clients)

    async def test_broken_browser_is_removed_without_affecting_healthy_browser(self):
        class Broken(Client):
            async def send_json(self, payload):
                raise ConnectionError('closed')
        hub = module.BroadcastHub()
        broken, fast = Broken(), Client()
        hub.sensor_clients.update((broken, fast))
        await hub.broadcast_sensor({'seq': 1})
        self.assertNotIn(broken, hub.sensor_clients)
        self.assertEqual(fast.frames, [{'seq': 1}])

if __name__ == '__main__':
    unittest.main()
