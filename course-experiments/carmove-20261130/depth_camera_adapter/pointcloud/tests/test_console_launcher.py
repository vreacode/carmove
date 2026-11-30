"""使用临时 HTTP 服务检验启动器，不触碰车辆服务和浏览器。"""
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class LauncherTests(unittest.TestCase):
    def setUp(self):
        source=Path(__file__).resolve().parents[2]/'start_console.py'
        self.assertTrue(source.exists(),'控制台启动器尚未实现')
        spec=importlib.util.spec_from_file_location('console_launcher',source)
        self.launcher=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.launcher)
        self.directory=tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root=Path(self.directory.name)

    def server(self, payload):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                data=json.dumps(payload).encode()
                self.send_response(200);self.send_header('Content-Length',str(len(data)))
                self.end_headers();self.wfile.write(data)
            def log_message(self,*_):pass
        server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        return f'http://127.0.0.1:{server.server_port}/health'

    def ensure(self,url,command):
        return self.launcher.ensure_service('test',url,command,self.root,self.root/'test.log',self.root/'test.pid',5)

    def stop_started(self,pid):
        process=self.launcher.STARTED_PROCESSES.pop(pid)
        process.terminate()
        process.wait(timeout=3)

    def test_existing_healthy_service_is_reused(self):
        result=self.ensure(self.server({'status':'ok'}),[sys.executable,'-c','raise SystemExit(3)'])
        self.assertEqual(result['action'],'already_running')
        self.assertFalse((self.root/'test.pid').exists())

    def test_waiting_camera_is_not_video_ready(self):
        self.assertFalse(self.launcher.healthy(self.server({'status':'waiting_for_camera','frame_count':0})))

    def test_waiting_camera_does_not_spawn_a_duplicate_or_claim_success(self):
        url=self.server({'status':'waiting_for_camera','frame_count':0})
        with self.assertRaisesRegex(RuntimeError,'相机.*未就绪'):
            self.launcher.ensure_service('camera',url,[sys.executable,'-c','raise SystemExit(3)'],
                self.root,self.root/'test.log',self.root/'test.pid',.2)
        self.assertFalse((self.root/'test.pid').exists())

    def test_unrelated_occupied_port_is_not_replaced(self):
        with self.assertRaisesRegex(RuntimeError,'端口已被占用'):
            self.ensure(self.server({'other':'service'}),[sys.executable,'-c','raise SystemExit(3)'])
        self.assertFalse((self.root/'test.pid').exists())

    def test_stopped_service_is_started_and_becomes_ready(self):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
        script='''from http.server import BaseHTTPRequestHandler,HTTPServer
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  data=b'{"status":"ok"}'
  self.send_response(200);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
 def log_message(self,*args):pass
HTTPServer(('127.0.0.1',PORT),Handler).serve_forever()
'''.replace('PORT',str(port))
        result=self.ensure(f'http://127.0.0.1:{port}/health',[sys.executable,'-c',script])
        self.addCleanup(self.stop_started,result['pid'])
        self.assertEqual(result['action'],'started')
        self.assertTrue(self.launcher.healthy(f'http://127.0.0.1:{port}/health'))


if __name__=='__main__':unittest.main()
