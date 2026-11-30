#!/usr/bin/env python3
"""Restart only this isolated console; no host reboot, base bringup or navigation."""
import asyncio
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
from urllib.request import Request, urlopen

from dashboard_platform.server.console_restart import check_restart_allowed, owned_service, read_state, write_state

ROOT = Path(__file__).resolve().parent


def agent_json(path, method='GET'):
    from dashboard_platform.agent.config import AgentSettings
    token = AgentSettings().agent_token
    request = Request('http://127.0.0.1:9011' + path, method=method,
                      headers={'Authorization': 'Bearer ' + token})
    with urlopen(request, timeout=12) as response:
        return json.load(response)


def preflight():
    check_restart_allowed(agent_json('/status'), agent_json('/media/status'),
                          agent_json('/capture/status'), agent_json('/dev-recording/status'))


def matching_processes(role):
    matches = []
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit():
            continue
        try:
            argv = [p.decode() for p in (entry/'cmdline').read_bytes().split(b'\0') if p]
            if owned_service(role, argv, (entry/'cwd').resolve(), ROOT):
                matches.append(int(entry.name))
        except (OSError, UnicodeError):
            continue
    return matches


def stop_owned(role):
    for pid in matching_processes(role):
        os.kill(pid, signal.SIGTERM)
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline and pid in matching_processes(role):
            time.sleep(.2)
        if pid in matching_processes(role):
            # Re-check exact ownership immediately before escalation.
            os.kill(pid, signal.SIGKILL)
            time.sleep(.3)


async def verify_live_cloud():
    import websockets
    from dashboard_platform.server.config import ServerSettings
    settings = ServerSettings()
    with urlopen('http://127.0.0.1:9010/snapshot.jpg', timeout=8) as response:
        if response.read(2) != b'\xff\xd8':
            raise RuntimeError('视频服务已启动，但尚未取得有效画面。')
    async with websockets.connect('ws://127.0.0.1:8081/ws/sensors?token=' + settings.auth_token) as ws:
        previous = None
        live = 0
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            frame = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
            if (frame.get('lidar_online') and len(frame.get('points', [])) >= 3
                    and abs(time.time()-frame.get('timestamp', 0)) < 2 and frame.get('seq') != previous):
                previous = frame.get('seq')
                live += 1
                if live >= 3:
                    return {'camera_jpeg': True, 'point_count': frame.get('point_count'), 'pointcloud_hz': frame.get('pointcloud_hz'), 'live_frames': live}
        raise RuntimeError('服务已启动，但点云尚未恢复，请查看雷达和点云日志。')


def main(job_id):
    # Coordinator writes the worker PID before this process begins modifying state.
    time.sleep(1.5)
    with (ROOT/'runtime/console_restart_worker.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = read_state(ROOT)
        if state.get('id') != job_id or state.get('state') != 'queued':
            raise RuntimeError('重启任务标识不匹配。')
        def update(stage, message, **extra):
            state.update(state=stage, message=message, **extra)
            write_state(ROOT, state)
        try:
            preflight()
            update('stopping', '正在停止检测模型及控制台服务')
            agent_json('/model/stop', 'POST')
            for role in ('server', 'agent', 'camera'):
                stop_owned(role)
            # The sensor bridge is the agent child; ensure no orphan from an interrupted shutdown.
            for entry in Path('/proc').iterdir():
                if not entry.name.isdigit():
                    continue
                try:
                    argv = [p.decode() for p in (entry/'cmdline').read_bytes().split(b'\0') if p]
                    if (entry/'cwd').resolve() == ROOT and len(argv)>1 and argv[1] == str(ROOT/'dashboard_platform/agent/sensor_bridge.py'):
                        os.kill(int(entry.name), signal.SIGTERM)
                except (OSError, UnicodeError):
                    pass
            update('starting', '正在启动相机、小车端和网页服务')
            environment = os.environ.copy()
            environment['XDG_RUNTIME_DIR'] = '/run/user/' + str(os.getuid())
            environment['DBUS_SESSION_BUS_ADDRESS'] = 'unix:path=' + environment['XDG_RUNTIME_DIR'] + '/bus'
            subprocess.run(['/usr/bin/python3', str(ROOT/'start_console.py')], cwd=ROOT,
                           env=environment, check=True, timeout=100)
            update('checking', '正在核验视频画面与实时点云')
            checks = asyncio.run(verify_live_cloud())
            update('succeeded', '控制台服务已恢复；检测模型可在实时监控页手动启动。', checks=checks)
        except Exception as exc:
            # Keep details in local log; return a meaningful, credential-free UI message.
            print(type(exc).__name__, str(exc), flush=True)
            message = str(exc) if isinstance(exc, RuntimeError) else '控制台重启未完成，请查看 runtime/console_restart.log 后重试。'
            update('failed', message)
            return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1]))
