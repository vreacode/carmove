import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from .config import AgentSettings
from .logs import LogBuffer
from .runtime import ModelProcessManager
from .schemas import ModelStartRequest


class PendingProcess:
    pid = 12345
    returncode = None
    stdout = None
    stderr = None

    async def wait(self):
        await asyncio.Future()


class AlertModelConfigTests(unittest.TestCase):
    def _run_start(self, model_id: str):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        workdir = Path(directory.name)
        weights = workdir / "helmet.pt"
        weights.write_bytes(b"model placeholder")
        settings = AgentSettings(
            model_workdir=workdir,
            model_script="detect.py",
            available_models=(
                '[{"id":"helmet","label":"安全帽检测","weight":"helmet.pt"},'
                '{"id":"fall","label":"跌倒检测","weight":"helmet.pt"}]'
            ),
            camera_rtsp_visible_url="rtsp://camera/test",
            alerts_directory=workdir / "alerts",
        )
        manager = ModelProcessManager(settings, LogBuffer(10))
        with patch("dashboard_platform.agent.runtime.asyncio.create_subprocess_exec", new_callable=AsyncMock) as spawn:
            spawn.return_value = PendingProcess()
            runtime = asyncio.run(manager.start(ModelStartRequest(model_id=model_id)))
        return runtime.command

    def test_helmet_model_uploads_only_head_candidates_to_local_alert_api(self):
        command = self._run_start("helmet")

        self.assertIn("--event-classes", command)
        self.assertEqual(command[command.index("--event-classes") + 1], "head")
        self.assertIn("--upload-url", command)
        self.assertIn("http://127.0.0.1:9011/events/candidates", command)

    def test_other_models_do_not_upload_to_safety_helmet_alert_api(self):
        command = self._run_start("fall")

        self.assertNotIn("--upload-url", command)


if __name__ == "__main__":
    unittest.main()
