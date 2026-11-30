"""Synthetic event -> loopback HTTP -> existing AlertStore -> HTTP readback.

Coursework simulator only: no deployed cloud, inference, or real camera image.
"""
import argparse
import base64
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import inspect
import json
from pathlib import Path
import sqlite3
import sys
import threading
import time
from urllib.request import build_opener, ProxyHandler, Request

ADAPTER_ROOT = Path(__file__).resolve().parent.parent / "depth_camera_adapter"
STORE_SHA256 = "1e0539cd184597d2c97c3a1d48ec6ef8faadaaafb84740939952bed773dcd685"


def save_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def load_store(adapter_root):
    sys.path.insert(0, str(adapter_root))
    from dashboard_platform.agent.alerts import AlertStore
    source = Path(inspect.getfile(AlertStore))
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest != STORE_SHA256:
        raise ValueError("AlertStore源码与本次课程版本不同，先核对版本再执行")
    return AlertStore, digest


def verify_result(expected, actual, elapsed_ms, limit_ms):
    return actual == expected and 0 <= elapsed_ms <= limit_ms


def run_experiment(result_dir, operator="用户", adapter_root=ADAPTER_ROOT, limit_ms=2000):
    result_dir = Path(result_dir)
    result_dir.mkdir(parents=True, exist_ok=True)
    if (result_dir / "cloud_store").exists():
        raise ValueError("请使用新的结果目录，保留原运行记录")
    store_class, store_hash = load_store(adapter_root)
    class CourseStore(store_class):
        # sqlite3's context manager commits/rolls back, but does not close.
        # Close this isolated experiment's connections explicitly on Windows.
        @contextmanager
        def _connect(self):
            with closing(super()._connect()) as connection:
                with connection:
                    yield connection

    store = CourseStore(result_dir / "cloud_store", confidence_threshold=0.60)

    class CloudReceiver(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, value):
            body = json.dumps(value, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            if self.path != "/events/candidates":
                self.reply(404, {"error": "unknown endpoint"})
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 16384:
                    raise ValueError("invalid request size")
                payload = json.loads(self.rfile.read(size))
                save_json(result_dir / "cloud-received.json", payload)
                image = base64.b64decode(payload["image_b64"], validate=True)
                receipt = store.ingest(payload["meta"], image)
                save_json(result_dir / "cloud-receipt.json", receipt)
                self.reply(200, receipt)
            except (ValueError, KeyError, TypeError) as exc:
                self.reply(400, {"error": str(exc)})
            except Exception as exc:
                self.reply(500, {"error": str(exc)})

        def do_GET(self):
            if self.path != "/alerts":
                self.reply(404, {"error": "unknown endpoint"})
                return
            # Query persisted rows, not the receipt held in memory.
            with closing(sqlite3.connect(store.database_path)) as connection:
                connection.row_factory = sqlite3.Row
                rows = [dict(row) for row in connection.execute(
                    "SELECT id, source_timestamp, label, confidence, bbox_json, review_mode FROM alerts"
                )]
            self.reply(200, {"items": rows})

    server = HTTPServer(("127.0.0.1", 0), CloudReceiver)
    worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    worker.start()
    address = "http://127.0.0.1:" + str(server.server_port)
    opener = build_opener(ProxyHandler({}))
    result = {"operator": operator, "started_at": datetime.now(timezone.utc).isoformat(), "passed": False,
              "mode": "本机模拟发送端与云端；真实HTTP；模拟候选与JPEG字节夹具",
              "limit_ms": limit_ms, "store_sha256": store_hash}
    try:
        print("C01 一条模拟候选 -> HTTP接收 -> 告警入库 -> HTTP读回", flush=True)
        print("两端都在本机，不运行模型、不连接小车或公网。", flush=True)
        print("接收地址：" + address, flush=True)
        started = time.perf_counter()
        meta = {"timestamp": datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f"), "events": [
            {"label": "head", "conf": 0.89, "bbox": [10, 20, 80, 120]}
        ]}
        # Validation fixture only; not a decodable photograph or detector output.
        fixture = b"\xff\xd8\xff\xe0course-edge-cloud-fixture\xff\xd9"
        payload = {"meta": meta, "image_b64": base64.b64encode(fixture).decode("ascii")}
        save_json(result_dir / "edge-sent.json", payload)
        print("[1/3] 产生模拟事件：head，置信度0.89，登记阈值0.60", flush=True)
        request = Request(address + "/events/candidates", data=json.dumps(payload).encode("utf-8"),
                          headers={"Content-Type": "application/json"}, method="POST")
        with opener.open(request, timeout=5) as response:
            http_status = response.status
            receipt = json.load(response)
        print("[2/3] HTTP返回：" + str(http_status) + "；动作：" + receipt["action"], flush=True)
        with opener.open(address + "/alerts", timeout=5) as response:
            rows = json.load(response)["items"]
        elapsed_ms = (time.perf_counter() - started) * 1000
        received = json.loads((result_dir / "cloud-received.json").read_text("utf-8"))
        row = rows[0] if len(rows) == 1 else {}
        expected = {"http_status": 200, "action": "auto_registered", "registered": 1,
                    "source_timestamp": meta["timestamp"], "label": "head", "confidence": 0.89,
                    "bbox": [10, 20, 80, 120], "review_mode": "auto",
                    "received_matches_sent": True, "id_matches_receipt": True}
        actual = {"http_status": http_status, "action": receipt.get("action"), "registered": len(rows),
                  "source_timestamp": row.get("source_timestamp"), "label": row.get("label"),
                  "confidence": row.get("confidence"), "bbox": json.loads(row.get("bbox_json", "null")),
                  "review_mode": row.get("review_mode"), "received_matches_sent": received == payload,
                  "id_matches_receipt": bool(row.get("id")) and row["id"] == receipt["items"][0]["id"]}
        save_json(result_dir / "cloud-readback.json", {"items": rows})
        result.update(expected=expected, actual=actual, elapsed_ms=round(elapsed_ms, 3),
                      correctness_passed=actual == expected,
                      timeliness_passed=0 <= elapsed_ms <= limit_ms,
                      passed=verify_result(expected, actual, elapsed_ms, limit_ms))
        print("[3/3] 读回SQLite告警，核对内容和同一编号", flush=True)
        print("expected: " + json.dumps(expected, ensure_ascii=False), flush=True)
        print("actual:   " + json.dumps(actual, ensure_ascii=False), flush=True)
        print("本机单次链路耗时：%.3f ms；本次目标：<= %.0f ms" % (elapsed_ms, limit_ms), flush=True)
        print("C01 " + ("PASSED" if result["passed"] else "FAILED"), flush=True)
    except Exception as exc:
        result["error"] = type(exc).__name__ + ": " + str(exc)
        print("C01 FAILED | " + result["error"], flush=True)
    finally:
        server.shutdown()
        server.server_close()
        worker.join(timeout=2)
        result["finished_at"] = datetime.now(timezone.utc).isoformat()
        save_json(result_dir / "result.json", result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--adapter-root", type=Path, default=ADAPTER_ROOT)
    parser.add_argument("--result-dir", type=Path)
    parser.add_argument("--operator", default="用户")
    parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    if args.check_only:
        _, digest = load_store(args.adapter_root)
        print("准备检查通过：标准库和AlertStore源码就绪；未启动服务、未执行链路。")
        print("AlertStore SHA256: " + digest)
        return 0
    if args.result_dir is None:
        parser.error("--result-dir is required for an execution")
    result = run_experiment(args.result_dir, args.operator, args.adapter_root)
    print("Evidence saved: " + str(args.result_dir.resolve()))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
