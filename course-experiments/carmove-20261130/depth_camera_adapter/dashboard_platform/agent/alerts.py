"""告警持久化：待复核只写文件队列，自动/人工登记才写 SQLite。"""
from __future__ import annotations

from datetime import date, datetime, time as datetime_time, timedelta, timezone
import csv
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import threading
from typing import Any
from zoneinfo import ZoneInfo


class AlertValidationError(ValueError):
    pass


class AlertNotFoundError(LookupError):
    pass


class AlertStore:
    def __init__(self, root: Path, confidence_threshold: float = 0.60, max_image_bytes: int = 5 * 1024 * 1024) -> None:
        if not 0 < confidence_threshold <= 1:
            raise ValueError("置信度阈值必须在 (0, 1] 范围内")
        self.root = Path(root)
        self.pending_dir = self.root / "pending"
        self.confirmed_images_dir = self.root / "confirmed_images"
        self.database_path = self.root / "confirmed_alerts.sqlite3"
        self.threshold = float(confidence_threshold)
        self.max_image_bytes = int(max_image_bytes)
        self._lock = threading.RLock()
        self.pending_dir.mkdir(parents=True, exist_ok=True)
        self.confirmed_images_dir.mkdir(parents=True, exist_ok=True)
        self._init_db()
        self.message_reads_path = self.root / 'message_reads.json'
        if not self.message_reads_path.exists():
            with self._connect() as db:
                existing_ids = [row[0] for row in db.execute('SELECT id FROM alerts')]
            # Upgrade history remains available, without replaying it as new alerts.
            self._write_atomic(self.message_reads_path, json.dumps({'read_ids': existing_ids}).encode('utf-8'))

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database_path, timeout=8)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout=8000")
        return connection

    def _init_db(self) -> None:
        with self._connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("""CREATE TABLE IF NOT EXISTS alerts (
                id TEXT PRIMARY KEY,
                detected_at TEXT NOT NULL,
                registered_at TEXT NOT NULL,
                label TEXT NOT NULL,
                confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1),
                bbox_json TEXT NOT NULL,
                image_name TEXT NOT NULL,
                review_mode TEXT NOT NULL CHECK(review_mode IN ('auto', 'manual')),
                reviewer TEXT,
                source_timestamp TEXT NOT NULL
            )""")
            db.execute("CREATE INDEX IF NOT EXISTS idx_alerts_registered_at ON alerts(registered_at)")
            db.execute("CREATE INDEX IF NOT EXISTS idx_alerts_review_mode ON alerts(review_mode)")

    @staticmethod
    def _timestamp(raw: Any) -> str:
        if not isinstance(raw, str) or not raw or len(raw) > 80:
            raise AlertValidationError("事件时间戳无效")
        return raw

    @staticmethod
    def _parse_iso_time(raw: str) -> datetime:
        value = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

    @staticmethod
    def _event_id(source_timestamp: str, label: str, confidence: float, bbox: list[float], image: bytes) -> str:
        canonical = json.dumps({"timestamp": source_timestamp, "label": label,
                                "confidence": round(confidence, 6), "bbox": bbox,
                                "image_sha256": hashlib.sha256(image).hexdigest()},
                               sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:32]

    def _validate_image(self, image: bytes) -> None:
        if not isinstance(image, bytes) or len(image) < 4 or len(image) > self.max_image_bytes:
            raise AlertValidationError("图片为空或超过大小限制")
        if not image.startswith(b"\xff\xd8\xff") or not image.endswith(b"\xff\xd9"):
            raise AlertValidationError("只接受完整 JPEG 图片")

    def _validate_event(self, meta: dict[str, Any], event: dict[str, Any]) -> tuple[str, float, list[float], str]:
        source_timestamp = self._timestamp(meta.get("timestamp"))
        label = event.get("label")
        if label != "head":
            raise AlertValidationError("当前告警通道只接受 head 候选类别")
        confidence = event.get("conf")
        if isinstance(confidence, bool) or not isinstance(confidence, (int, float)) or not math.isfinite(confidence) or not 0 <= confidence <= 1:
            raise AlertValidationError("置信度必须为 0 到 1 之间的有限数值")
        raw_bbox = event.get("bbox")
        if not isinstance(raw_bbox, list) or len(raw_bbox) != 4:
            raise AlertValidationError("检测框必须包含四个坐标")
        if any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0 for value in raw_bbox):
            raise AlertValidationError("检测框坐标无效")
        bbox = [round(float(value), 2) for value in raw_bbox]
        return source_timestamp, float(confidence), bbox, str(label)

    @staticmethod
    def _write_atomic(path: Path, data: bytes) -> None:
        temporary = path.with_name(f".{path.name}.{threading.get_ident()}.tmp")
        try:
            with temporary.open("wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)

    @staticmethod
    def _public(item: dict[str, Any]) -> dict[str, Any]:
        return {**item, "image_url": f"/api/alerts/{item['id']}/image"}

    def ingest(self, meta: dict[str, Any], image: bytes) -> dict[str, Any]:
        self._validate_image(image)
        if not isinstance(meta, dict):
            raise AlertValidationError("事件元数据格式无效")
        events = meta.get("events")
        if not isinstance(events, list) or not events:
            raise AlertValidationError("事件列表为空")
        validated = []
        for event in events:
            if not isinstance(event, dict):
                raise AlertValidationError("事件项格式无效")
            # helmet 是佩戴安全帽类别，不构成违规候选。
            if event.get("label") == "helmet":
                continue
            validated.append(self._validate_event(meta, event))
        if not validated:
            return {"action": "ignored_class", "items": []}

        results: list[dict[str, Any]] = []
        with self._lock:
            for timestamp, confidence, bbox, label in validated:
                event_id = self._event_id(timestamp, label, confidence, bbox, image)
                with self._connect() as db:
                    existing = db.execute("SELECT id, review_mode FROM alerts WHERE id=?", (event_id,)).fetchone()
                if existing:
                    results.append({"id": event_id, "action": "already_registered", "review_mode": existing["review_mode"]})
                    continue
                pending_json = self.pending_dir / f"{event_id}.json"
                if pending_json.exists():
                    results.append({"id": event_id, "action": "already_pending"})
                    continue
                item = {"id": event_id, "detected_at": timestamp,
                        "received_at": datetime.now(timezone.utc).isoformat(timespec="milliseconds"), "label": label,
                        "confidence": confidence, "bbox": bbox, "review_mode": None}
                if confidence < self.threshold:
                    self._write_atomic(self.pending_dir / f"{event_id}.jpg", image)
                    self._write_atomic(pending_json, json.dumps(item, ensure_ascii=False).encode("utf-8"))
                    item["action"] = "pending"
                    results.append(self._public(item))
                else:
                    item["review_mode"] = "auto"
                    self._register(item, image, reviewer=None)
                    item["action"] = "auto_registered"
                    results.append(self._public(item))
        action = "pending" if any(item["action"] in {"pending", "already_pending"} for item in results) else "auto_registered"
        return {"action": action, "items": results}

    def _register(self, item: dict[str, Any], image: bytes, reviewer: str | None) -> dict[str, Any]:
        image_path = self.confirmed_images_dir / f"{item['id']}.jpg"
        created_file = not image_path.exists()
        if created_file:
            self._write_atomic(image_path, image)
        review_mode = "manual" if reviewer else "auto"
        registered_at = datetime.now(timezone.utc).isoformat()
        try:
            with self._connect() as db:
                db.execute("BEGIN IMMEDIATE")
                db.execute("""INSERT OR IGNORE INTO alerts
                    (id, detected_at, registered_at, label, confidence, bbox_json, image_name, review_mode, reviewer, source_timestamp)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (item["id"], item["detected_at"], registered_at, item["label"], item["confidence"],
                     json.dumps(item["bbox"]), image_path.name, review_mode, reviewer, item["detected_at"]))
                row = db.execute("SELECT * FROM alerts WHERE id=?", (item["id"],)).fetchone()
                db.commit()
        except Exception:
            if created_file:
                image_path.unlink(missing_ok=True)
            raise
        return self._row_to_public(row)

    @staticmethod
    def _row_to_public(row: sqlite3.Row) -> dict[str, Any]:
        return {"id": row["id"], "detected_at": row["detected_at"], "registered_at": row["registered_at"],
                "label": row["label"], "confidence": row["confidence"], "bbox": json.loads(row["bbox_json"]),
                "review_mode": row["review_mode"], "reviewer": row["reviewer"],
                "image_url": f"/api/alerts/{row['id']}/image"}

    def _pending_items(self) -> list[dict[str, Any]]:
        items = []
        for path in self.pending_dir.glob("*.json"):
            try:
                item = json.loads(path.read_text(encoding="utf-8"))
                if re.fullmatch(r"[0-9a-f]{32}", item.get("id", "")) and (self.pending_dir / f"{item['id']}.jpg").is_file():
                    items.append(self._public(item))
            except (OSError, ValueError):
                continue
        items.sort(key=lambda item: item.get("received_at", item["detected_at"]), reverse=True)
        return items

    def inbox(self, limit: int = 100) -> list[dict[str, Any]]:
        return self._pending_items()[:max(1, min(int(limit), 500))]

    def _all_messages(self) -> list[dict[str, Any]]:
        items = {item['id']: {**item, 'notification_kind': 'pending', 'message_state': 'pending',
                              'message_at': item.get('received_at', item['detected_at'])}
                 for item in self._pending_items()}
        with self._connect() as db:
            for row in db.execute('SELECT * FROM alerts ORDER BY registered_at DESC'):
                item = self._row_to_public(row)
                items[item['id']] = {**item, 'notification_kind': 'auto_registered' if item['review_mode']=='auto' else 'pending',
                                      'message_state': item['review_mode'], 'message_at': item['registered_at']}
        return sorted(items.values(), key=lambda item: item['message_at'], reverse=True)

    def _message_read_ids(self) -> set[str]:
        try:
            values = json.loads(self.message_reads_path.read_text(encoding='utf-8'))['read_ids']
            if not isinstance(values, list) or any(not isinstance(value, str) for value in values):
                raise ValueError('invalid read state')
            return set(values)
        except (OSError, ValueError, KeyError) as exc:
            raise AlertValidationError('消息已读状态不可用，请检查消息状态文件') from exc

    def messages(self, limit: int = 500) -> dict[str, Any]:
        with self._lock:
            read_ids = self._message_read_ids()
            items = [{**item, 'read': item['id'] in read_ids} for item in self._all_messages()]
            return {'items': items[:max(1, min(int(limit), 500))], 'total': len(items),
                    'unread': sum(not item['read'] for item in items)}

    def mark_messages_read(self, event_ids: list[str] | None = None) -> dict[str, Any]:
        if event_ids is not None and (not isinstance(event_ids, list) or len(event_ids)>500 or any(
                not isinstance(value, str) or not re.fullmatch(r'[0-9a-f]{32}', value) for value in event_ids)):
            raise AlertValidationError('消息编号格式无效')
        with self._lock:
            known_ids = {item['id'] for item in self._all_messages()}
            read_ids = self._message_read_ids()
            read_ids.update(known_ids if event_ids is None else known_ids.intersection(event_ids))
            self._write_atomic(self.message_reads_path, json.dumps({'read_ids': sorted(read_ids)}).encode('utf-8'))
            return self.messages()

    def confirm(self, event_id: str, reviewer: str = "工作人员") -> dict[str, Any]:
        if not re.fullmatch(r"[0-9a-f]{32}", event_id):
            raise AlertValidationError("告警编号格式无效")
        with self._lock:
            with self._connect() as db:
                existing = db.execute("SELECT * FROM alerts WHERE id=?", (event_id,)).fetchone()
            if existing:
                return self._row_to_public(existing)
            manifest_path = self.pending_dir / f"{event_id}.json"
            image_path = self.pending_dir / f"{event_id}.jpg"
            if not manifest_path.is_file() or not image_path.is_file():
                raise AlertNotFoundError("待复核记录不存在或已处理")
            try:
                item = json.loads(manifest_path.read_text(encoding="utf-8"))
                image = image_path.read_bytes()
            except (OSError, ValueError) as error:
                raise AlertValidationError("待复核记录文件损坏") from error
            if item.get("id") != event_id:
                raise AlertValidationError("待复核记录编号不匹配")
            row = self._register(item, image, reviewer=reviewer)
            self.mark_messages_read([event_id])
            manifest_path.unlink(missing_ok=True)
            image_path.unlink(missing_ok=True)
            return row

    def ignore(self, event_id: str) -> dict[str, Any]:
        if not re.fullmatch(r"[0-9a-f]{32}", event_id):
            raise AlertValidationError("告警编号格式无效")
        with self._lock:
            manifest = self.pending_dir / f"{event_id}.json"
            image = self.pending_dir / f"{event_id}.jpg"
            existed = manifest.is_file() and image.is_file()
            manifest.unlink(missing_ok=True)
            image.unlink(missing_ok=True)
            return {"id": event_id, "ignored": existed}

    def get_image(self, event_id: str) -> Path:
        if not re.fullmatch(r"[0-9a-f]{32}", event_id):
            raise AlertValidationError("告警编号格式无效")
        for path in (self.pending_dir / f"{event_id}.jpg", self.confirmed_images_dir / f"{event_id}.jpg"):
            if path.is_file():
                return path
        raise AlertNotFoundError("告警图片不存在")

    def recent(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute("SELECT * FROM alerts ORDER BY registered_at DESC LIMIT ?", (max(1, min(int(limit), 500)),)).fetchall()
        return [self._row_to_public(row) for row in rows]

    def summary(self) -> dict[str, int]:
        today_local = datetime.now(ZoneInfo("Asia/Shanghai")).date()
        local_tz = ZoneInfo("Asia/Shanghai")
        start_utc = datetime.combine(today_local, datetime_time.min, tzinfo=local_tz).astimezone(timezone.utc).isoformat()
        end_utc = datetime.combine(today_local + timedelta(days=1), datetime_time.min, tzinfo=local_tz).astimezone(timezone.utc).isoformat()
        with self._connect() as db:
            total = db.execute("SELECT COUNT(*) FROM alerts").fetchone()[0]
            today_total = db.execute("SELECT COUNT(*) FROM alerts WHERE registered_at>=? AND registered_at<?", (start_utc, end_utc)).fetchone()[0]
            auto = db.execute("SELECT COUNT(*) FROM alerts WHERE review_mode='auto'").fetchone()[0]
            manual = db.execute("SELECT COUNT(*) FROM alerts WHERE review_mode='manual'").fetchone()[0]
        return {"pending": len(self._pending_items()), "registered": total, "today_registered": today_total,
                "auto_registered": auto, "manual_confirmed": manual}

    @staticmethod
    def _dashboard_range(period: str, start: str | None, end: str | None) -> tuple[date, date]:
        today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
        if period == "today":
            return today, today
        if period == "week":
            return today - timedelta(days=6), today
        if period != "custom":
            raise AlertValidationError("时间范围必须为今日、近7天或自定义")
        try:
            first, last = date.fromisoformat(start or ""), date.fromisoformat(end or "")
        except ValueError as error:
            raise AlertValidationError("请选择有效的起止日期") from error
        if last < first or (last - first).days > 30:
            raise AlertValidationError("起止日期顺序错误或范围超过31天")
        return first, last

    def _range_rows(self, first: date, last: date) -> list[dict[str, Any]]:
        local_tz = ZoneInfo("Asia/Shanghai")
        start_utc = datetime.combine(first, datetime_time.min, tzinfo=local_tz).astimezone(timezone.utc).isoformat()
        end_utc = datetime.combine(last + timedelta(days=1), datetime_time.min, tzinfo=local_tz).astimezone(timezone.utc).isoformat()
        with self._connect() as db:
            rows = db.execute("SELECT * FROM alerts WHERE registered_at>=? AND registered_at<? ORDER BY registered_at DESC, id", (start_utc, end_utc)).fetchall()
        return [self._row_to_public(row) for row in rows]

    def dashboard(self, period: str = "today", start: str | None = None, end: str | None = None,
                  page: int = 1, page_size: int = 10) -> dict[str, Any]:
        first, last = self._dashboard_range(period, start, end)
        if page < 1 or not 1 <= page_size <= 100:
            raise AlertValidationError("分页参数无效")
        with self._lock:
            rows = self._range_rows(first, last)
            pending = self._pending_items()
        hourly = first == last
        trend = [{"label": f"{hour:02d}:00", "count": 0} for hour in range(24)] if hourly else [
            {"label": (first + timedelta(days=day)).isoformat()[5:], "count": 0}
            for day in range((last - first).days + 1)
        ]
        for item in rows:
            local = self._parse_iso_time(item["registered_at"]).astimezone(ZoneInfo("Asia/Shanghai"))
            index = local.hour if hourly else (local.date() - first).days
            trend[index]["count"] += 1
        total = len(rows)
        auto = sum(item["review_mode"] == "auto" for item in rows)
        offset = (page - 1) * page_size
        return {"period": period, "start": first.isoformat(), "end": last.isoformat(),
                "threshold": self.threshold, "summary": {"pending": len(pending), "registered": total,
                "auto_registered": auto, "manual_confirmed": total - auto},
                "trend": trend, "trend_unit": "hour" if hourly else "day", "items": rows[offset:offset + page_size],
                "total": total, "page": page, "page_size": page_size,
                "updated_at": datetime.now(timezone.utc).isoformat()}

    def export_csv(self, period: str = "today", start: str | None = None, end: str | None = None,
                   device_name: str = "") -> bytes:
        first, last = self._dashboard_range(period, start, end)
        rows = self._range_rows(first, last)
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow(["告警编号", "检测时间", "登记时间", "设备", "模型类别", "置信度", "登记方式", "确认人员"])
        def safe(value: Any) -> str:
            text = str(value or "")
            return "'" + text if text.startswith(("=", "+", "-", "@", "\t", "\r")) else text
        for item in rows:
            writer.writerow([safe(item["id"]), safe(item["detected_at"]),
                self._parse_iso_time(item["registered_at"]).astimezone(ZoneInfo("Asia/Shanghai")).isoformat(),
                safe(device_name), safe(item["label"]), item["confidence"],
                "自动登记" if item["review_mode"] == "auto" else "人工确认", safe(item["reviewer"])])
        return output.getvalue().encode("utf-8-sig")

    def updates(self, since: str) -> list[dict[str, Any]]:
        if not isinstance(since, str) or len(since) > 80:
            raise AlertValidationError("更新时间参数无效")
        try:
            since_dt = self._parse_iso_time(since)
        except ValueError as error:
            raise AlertValidationError("更新时间必须为 ISO 时间") from error
        changes = [item | {"notification_kind": "pending"} for item in self.inbox()
                   if item.get("received_at") and self._parse_iso_time(item["received_at"]) > since_dt]
        with self._connect() as db:
            rows = db.execute("SELECT * FROM alerts WHERE review_mode='auto' ORDER BY registered_at").fetchall()
        rows = [row for row in rows if self._parse_iso_time(row["registered_at"]) > since_dt]
        changes.extend(self._row_to_public(row) | {"notification_kind": "auto_registered"} for row in rows)
        return sorted(changes, key=lambda item: self._parse_iso_time(item.get("registered_at") or item["received_at"]))

    def database_rows(self) -> list[dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute("SELECT * FROM alerts ORDER BY registered_at").fetchall()
        return [self._row_to_public(row) for row in rows]
