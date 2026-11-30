"""Fixed-scope, detached restart jobs for the isolated console."""
from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid

ACTIVE_STATES = {'queued', 'stopping', 'starting', 'checking'}


def write_state(root: Path, state: dict) -> None:
    runtime = root / 'runtime'
    runtime.mkdir(mode=0o700, exist_ok=True)
    temporary = runtime / ('console_restart.' + uuid.uuid4().hex + '.tmp')
    with temporary.open('w', encoding='utf-8') as stream:
        os.chmod(temporary, 0o600)
        json.dump({**state, 'updated_at': time.time()}, stream, ensure_ascii=False)
    temporary.replace(runtime / 'console_restart.json')


def read_state(root: Path) -> dict:
    try:
        return json.loads((root / 'runtime/console_restart.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {'state': 'idle', 'message': '尚未执行重启'}


def check_restart_allowed(status: dict, media: dict, capture: dict, screen: dict) -> None:
    motion = status.get('motion_state') or {}
    if (status.get('mapping_running') or status.get('navigation_running')
            or status.get('outdoor_recording') or (status.get('base_status') or {}).get('running')
            or motion.get('armed') or motion.get('cruise_active')):
        raise RuntimeError('请先停车并锁定控制，停止底盘、建图或导航，再重启控制台。')
    if any(item.get('recording') or item.get('recording_running') or item.get('running') for item in (media, capture, screen)):
        raise RuntimeError('请先停止录像、采集或录屏，再重启控制台。')


def owned_service(role: str, argv: list[str], cwd: Path, root: Path) -> bool:
    if cwd != root or not argv or 'python' not in Path(argv[0]).name:
        return False
    if role == 'camera':
        return len(argv) > 2 and argv[1:3] == ['-u', str(root / 'camera_rgb_bridge.py')]
    module = 'dashboard_platform.' + role + '.app:app'
    port = '9011' if role == 'agent' else '8081'
    return (argv[1:4] == ['-m', 'uvicorn', module] and '--port' in argv
            and argv[argv.index('--port') + 1:argv.index('--port') + 2] == [port])


class RestartCoordinator:
    def __init__(self, root: Path, spawn=subprocess.Popen):
        self.root = root
        self.spawn = spawn

    def status(self) -> dict:
        state = read_state(self.root)
        if state.get('state') in ACTIVE_STATES and time.time() - state.get('updated_at', 0) > 180:
            # A dead helper must not leave the UI indefinitely claiming progress.
            pid = state.get('worker_pid')
            if not pid or not Path('/proc', str(pid)).exists():
                state.update(state='failed', message='重启任务意外中断，请查看重启日志后重试。')
                write_state(self.root, state)
        return state

    def request(self) -> dict:
        runtime = self.root / 'runtime'
        runtime.mkdir(mode=0o700, exist_ok=True)
        with (runtime / 'console_restart_request.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            previous = self.status()
            if previous.get('state') in ACTIVE_STATES:
                return previous
            if not (self.root / 'restart_console.py').is_file():
                raise RuntimeError('当前部署尚未安装控制台重启程序。')
            state = {'id': uuid.uuid4().hex, 'state': 'queued', 'message': '重启任务已提交', 'started_at': time.time()}
            write_state(self.root, state)
            try:
                with (runtime / 'console_restart.log').open('ab') as log:
                    worker = self.spawn([sys.executable, str(self.root / 'restart_console.py'), state['id']],
                                        cwd=self.root, stdin=subprocess.DEVNULL, stdout=log,
                                        stderr=subprocess.STDOUT, start_new_session=True)
                state['worker_pid'] = worker.pid
                write_state(self.root, state)
            except OSError as exc:
                write_state(self.root, {**state, 'state': 'failed', 'message': '无法启动重启任务，请检查服务权限。'})
                raise RuntimeError('无法启动重启任务，请检查服务权限。') from exc
            return state
