#!/usr/bin/env python3
"""按需启动独立实验版；已有服务保持运行，不启动底盘、导航或运动指令。"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import socket
import subprocess
import time
from urllib.parse import urlsplit
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
PYTHON = Path('/home/nvidia/Desktop/wheeltec_ros2/shijue/Nano_Deploy/.venv/bin/python')
STARTED_PROCESSES = {}


def read_health(url):
    try:
        with urlopen(url, timeout=1.5) as response:
            if response.status == 200:
                return json.loads(response.read(4096))
    except (OSError, ValueError):
        pass
    return {}


def healthy(url):
    return read_health(url).get('status') == 'ok'


def ensure_service(role, health_url, command, cwd, log_path, pid_path, timeout=25):
    if healthy(health_url):
        return {'role': role, 'action': 'already_running'}
    address = urlsplit(health_url)
    try:
        with socket.create_connection((address.hostname, address.port or 80), timeout=.5):
            occupied = True
    except OSError:
        occupied = False
    if occupied:
        if role == 'camera' and read_health(health_url).get('status') == 'waiting_for_camera':
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                if healthy(health_url):
                    return {'role': role, 'action': 'already_running'}
                time.sleep(.2)
            raise RuntimeError('相机采集未就绪：尚未取得彩色画面，请检查 USB 连接和相机日志。')
        raise RuntimeError(f'{role} 端口已被占用但健康检查失败，未覆盖已有进程。')
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open('ab') as log:
        process = subprocess.Popen(command, cwd=cwd, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    STARTED_PROCESSES[process.pid] = process
    pid_path.write_text(str(process.pid))
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if healthy(health_url):
            return {'role': role, 'action': 'started', 'pid': process.pid}
        if process.poll() is not None:
            raise RuntimeError(f'{role} 启动后退出，请查看 {log_path}')
        time.sleep(.2)
    raise RuntimeError(f'{role} 尚未就绪，请查看 {log_path}；未重复启动进程。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check-only', action='store_true', help='仅检查，不启动服务')
    args = parser.parse_args()
    urls = {'camera': 'http://127.0.0.1:9010/health', 'agent': 'http://127.0.0.1:9011/health',
            'server': 'http://127.0.0.1:8081/health'}
    if args.check_only:
        report = {'services': {name: healthy(url) for name, url in urls.items()}}
        report['ready'] = all(report['services'].values())
        print(json.dumps(report))
        return 0 if report['ready'] else 1
    os.umask(0o077)
    runtime = ROOT/'runtime'
    runtime.mkdir(exist_ok=True)
    with (runtime/'console_start.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        results = []
        # 雷达是只读显示的数据源；不启动底盘或导航程序。
        active = subprocess.run(['systemctl', '--user', 'is-active', '--quiet', 'nano-hesai-xt16.service'])
        if active.returncode:
            subprocess.run(['systemctl', '--user', 'start', 'nano-hesai-xt16.service'], check=True, timeout=12)
            results.append({'role': 'lidar', 'action': 'started'})
        else:
            results.append({'role': 'lidar', 'action': 'already_running'})
        for role, url in urls.items():
            if role == 'camera':
                command = [str(PYTHON), '-u', str(ROOT/'camera_rgb_bridge.py'), '--device', 'auto']
            else:
                port = '9011' if role == 'agent' else '8081'
                command = [str(PYTHON), '-m', 'uvicorn', f'dashboard_platform.{role}.app:app',
                           '--host', '0.0.0.0', '--port', port, '--timeout-graceful-shutdown', '3']
            results.append(ensure_service(role, url, command, ROOT, runtime/f'{role}.log', runtime/f'{role}.service.pid'))
        report = {'ready': True, 'services': results, 'url': 'http://10.16.16.2:8081/#live'}
        (runtime/'last_console_start.json').write_text(json.dumps(report, indent=2))
        print(json.dumps(report))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Exception as error:
        print(json.dumps({'ready': False, 'error': str(error)}, ensure_ascii=False))
        raise SystemExit(1)
