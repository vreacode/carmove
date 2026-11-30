"""Course boundary-value tests: simulated candidates against the real AlertStore.

Run by the student. Each case uses its own pytest temporary database and queue.
The JPEG bytes are a synthetic validation fixture, not a detector result.
"""
from datetime import datetime, timezone
import hashlib
import inspect
import json
import os
from pathlib import Path
import sqlite3
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from dashboard_platform.agent.alerts import AlertStore

SYNTHETIC_JPEG = b"\xff\xd8\xff\xe0course-boundary-fixture\xff\xd9"


@pytest.mark.parametrize(
    "case_id,confidence,expected",
    [
        ("T01", 0.59, {"action": "pending", "pending": 1, "registered": 0,
                       "review_mode": None, "pending_json": 1, "pending_jpeg": 1}),
        ("T02", 0.60, {"action": "auto_registered", "pending": 0, "registered": 1,
                       "review_mode": "auto", "pending_json": 0, "pending_jpeg": 0}),
        ("T03", 0.61, {"action": "auto_registered", "pending": 0, "registered": 1,
                       "review_mode": "auto", "pending_json": 0, "pending_jpeg": 0}),
    ],
    ids=["T01_below_060", "T02_equal_060", "T03_above_060"],
)
def test_confidence_boundary(case_id, confidence, expected, tmp_path):
    store = AlertStore(tmp_path / "isolated_alert_store", confidence_threshold=0.60)
    metadata = {"timestamp": "20261129_course_" + case_id, "events": [
        {"label": "head", "conf": confidence, "bbox": [10, 20, 80, 120]}
    ]}
    response = store.ingest(metadata, SYNTHETIC_JPEG)
    # Query SQLite directly, rather than assuming the response proves persistence.
    with sqlite3.connect(store.database_path) as connection:
        rows = connection.execute("SELECT review_mode FROM alerts").fetchall()
    actual = {
        "action": response["items"][0]["action"],
        "pending": len(store.inbox()),
        "registered": len(rows),
        "review_mode": rows[0][0] if rows else None,
        "pending_json": len(list(store.pending_dir.glob("*.json"))),
        "pending_jpeg": len(list(store.pending_dir.glob("*.jpg"))),
    }
    source = Path(inspect.getfile(AlertStore))
    record = {
        "case_id": case_id,
        "method": "boundary value analysis around confidence threshold 0.60",
        "input": {"label": "head", "confidence": confidence, "threshold": 0.60},
        "expected": expected,
        "actual": actual,
        "passed": actual == expected,
        "executed_at": datetime.now(timezone.utc).isoformat(),
        "code_source": str(source),
        "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        "data_kind": "simulated candidate and synthetic JPEG; temporary SQLite",
    }
    # The student runner supplies a unique evidence directory for each execution.
    output = os.environ.get("CAR_COURSE_RESULT_DIR")
    if output:
        destination = Path(output)
        destination.mkdir(parents=True, exist_ok=True)
        (destination / (case_id + ".json")).write_text(
            json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    print("\n" + case_id + " confidence=" + format(confidence, ".2f"))
    print("  expected: " + json.dumps(expected, sort_keys=True))
    print("  actual:   " + json.dumps(actual, sort_keys=True))
    assert actual == expected, "confidence routing or persistence differs from the agreed rule"
