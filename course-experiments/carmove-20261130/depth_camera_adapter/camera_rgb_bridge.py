#!/usr/bin/env python3
"""将 USB 相机彩色画面提供给现有 HTTP 视频客户端，不涉及运动控制。"""
from __future__ import annotations

import argparse
import json
import logging
from pathlib import Path
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def choose_color_device(candidates):
    matches = [path for path, name, formats in candidates
               if "realsense" in name.lower() and "'YUYV'" in formats]
    if not matches:
        raise RuntimeError("未找到 RealSense 彩色通道，请检查相机连接")
    if len(matches) != 1:
        raise RuntimeError("检测到多个 RealSense 彩色通道，请明确指定设备")
    return matches[0]


def discover_color_device():
    candidates = []
    for entry in sorted(Path('/sys/class/video4linux').glob('video*')):
        try:
            name = (entry/'name').read_text().strip()
            if 'realsense' not in name.lower():
                continue
            device = Path('/dev')/entry.name
            result = subprocess.run(['v4l2-ctl', '--device='+str(device), '--list-formats'],
                                    capture_output=True, text=True, timeout=2)
            if result.returncode == 0:
                candidates.append((device, name, result.stdout))
        except (OSError, subprocess.TimeoutExpired):
            continue
    chosen = choose_color_device(candidates)
    # D435i 的 by-id 名称会在多个 UVC 接口之间冲突，按接口路径寻找稳定链接。
    for link in sorted(Path('/dev/v4l/by-path').glob('*video-index*')):
        if link.resolve() == chosen.resolve():
            return link
    return chosen


class FrameStore:
    def __init__(self, max_age: float = 2.0):
        self.max_age = max_age
        self.condition = threading.Condition()
        self.jpeg = None
        self.sequence = 0
        self.captured_at = 0.0
        self.closed = False

    def publish(self, jpeg: bytes):
        with self.condition:
            self.jpeg = jpeg
            self.captured_at = time.monotonic()
            self.sequence += 1
            self.condition.notify_all()

    def health(self):
        with self.condition:
            age = time.monotonic() - self.captured_at if self.jpeg else None
            ready = not self.closed and age is not None and age <= self.max_age
            return {"status": "ok" if ready else "waiting_for_camera",
                    "frame_count": self.sequence,
                    "frame_age_seconds": round(age, 3) if age is not None else None}

    def wait_next(self, after: int, timeout: float = 2.0):
        with self.condition:
            self.condition.wait_for(lambda: self.closed or self.sequence > after, timeout)
            if self.closed or self.sequence <= after or time.monotonic() - self.captured_at > self.max_age:
                return None
            return self.sequence, self.jpeg

    def close(self):
        with self.condition:
            self.closed = True
            self.condition.notify_all()


def make_server(host: str, port: int, store: FrameStore):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send_body(self, status, content_type, body):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            try:
                if self.path == "/health":
                    self.send_body(200, "application/json", json.dumps(store.health()).encode())
                    return
                if self.path not in ("/snapshot.jpg", "/stream.mjpg"):
                    self.send_error(404)
                    return
                item = store.wait_next(0, timeout=0)
                if item is None:
                    self.send_body(503, "text/plain", b"camera frame unavailable\n")
                    return
                if self.path == "/snapshot.jpg":
                    self.send_body(200, "image/jpeg", item[1])
                    return
                self.send_response(200)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                while item is not None:
                    sequence, jpeg = item
                    self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\n"
                                     + f"Content-Length: {len(jpeg)}\r\n\r\n".encode()
                                     + jpeg + b"\r\n")
                    self.wfile.flush()
                    item = store.wait_next(sequence, timeout=store.max_age)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    return server


def capture_camera(store, stop, device, width, height, fps):
    import cv2

    while not stop.is_set():
        cap = None
        try:
            selected = discover_color_device() if device == 'auto' else Path(device)
            capture_path = str(selected.resolve())
            cap = cv2.VideoCapture(capture_path, cv2.CAP_V4L2)
            if not cap.isOpened():
                logging.warning("相机无法打开，稍后重试：%s", capture_path)
                stop.wait(1)
                continue
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, width)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, height)
            cap.set(cv2.CAP_PROP_FPS, fps)
            logging.info("彩色相机已打开：%s → %s", selected, capture_path)
            warmup = 10
            failures = 0
            while not stop.is_set():
                started = time.monotonic()
                ok, frame = cap.read()
                if not ok or frame is None:
                    failures += 1
                    if failures >= 3:
                        logging.warning("连续取帧失败，重新连接相机")
                        break
                    stop.wait(.1)
                    continue
                failures = 0
                if warmup:
                    warmup -= 1
                    continue
                ok, jpeg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 85])
                if ok:
                    store.publish(jpeg.tobytes())
                stop.wait(max(0, 1.0 / fps - (time.monotonic() - started)))
        except Exception as error:
            logging.warning("彩色相机采集暂不可用：%s", error)
        finally:
            if cap is not None:
                cap.release()
        stop.wait(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", default="auto", help="auto 自动识别彩色通道，也可明确指定设备路径")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9010)
    parser.add_argument("--width", type=int, default=640)
    parser.add_argument("--height", type=int, default=480)
    parser.add_argument("--fps", type=int, default=15)
    args = parser.parse_args()
    if min(args.width, args.height, args.fps) <= 0:
        parser.error("分辨率和帧率必须大于零")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    # 在启动 HTTP 服务前检查依赖，避免缺少 OpenCV 时产生假健康状态。
    import cv2  # noqa: F401
    store, stop = FrameStore(), threading.Event()
    server = make_server(args.host, args.port, store)
    worker = threading.Thread(target=capture_camera,
                              args=(store, stop, args.device, args.width, args.height, args.fps), daemon=True)
    worker.start()
    logging.info("彩色视频入口：http://%s:%d/stream.mjpg", args.host, args.port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        store.close()
        server.server_close()
        worker.join(timeout=2)


if __name__ == "__main__":
    main()
