"""Student-operated basis paths for the real AlertStore.confirm implementation.

The five exception cases are new; normal and repeated confirmation reuse the
existing design. No application server, camera, control API or live DB is used.
Path observations come from actual line events and delegated Path.is_file calls,
not from copying the expected route into the result.
"""
import ast
from datetime import datetime, timezone
import hashlib
import inspect
import json
import os
from pathlib import Path
import sqlite3
import sys
import textwrap
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from dashboard_platform.agent.alerts import AlertStore

SOURCE_SHA256 = "1e0539cd184597d2c97c3a1d48ec6ef8faadaaafb84740939952bed773dcd685"
JPEG = b"\xff\xd8\xff\xe0course-confirm-basis-fixture\xff\xd9"
PATHS = {
    "B1": [1, 2, 4, 6, 7, 9, 11, 13, 14],
    "B2": [1, 2, 3, 14],
    "B3": [1, 2, 4, 5, 14],
    "B4": [1, 2, 4, 6, 8, 14],
    "B5": [1, 2, 4, 6, 7, 8, 14],
    "B6": [1, 2, 4, 6, 7, 9, 10, 14],
    "B7": [1, 2, 4, 6, 7, 9, 11, 12, 14],
}
CASE_IDS = [
    "B1_normal_confirm", "B2_invalid_id", "B3_repeat_confirm", "B4_missing_json",
    "B5_missing_jpeg", "B6_corrupt_json", "B7_id_mismatch",
]
CASES = list(zip(PATHS, CASE_IDS))


def source_line_map():
    """Map observable lines to the numbered control-flow graph, without running it."""
    lines, first_line = inspect.getsourcelines(AlertStore.confirm)
    function = ast.parse(textwrap.dedent("".join(lines))).body[0]
    guard_id = function.body[0]
    locked_body = function.body[1].body
    existing = next(n for n in locked_body if isinstance(n, ast.If) and
                    isinstance(n.test, ast.Name) and n.test.id == "existing")
    missing = next(n for n in locked_body if isinstance(n, ast.If) and isinstance(n.test, ast.BoolOp))
    reading = next(n for n in locked_body if isinstance(n, ast.Try))
    mismatch = next(n for n in locked_body if isinstance(n, ast.If) and isinstance(n.test, ast.Compare))
    registering = next(n for n in locked_body if isinstance(n, ast.Assign) and isinstance(n.value, ast.Call)
                       and isinstance(n.value.func, ast.Attribute) and n.value.func.attr == "_register")
    assert isinstance(missing.test.op, ast.Or) and len(missing.test.values) == 2
    relative = {
        guard_id.lineno: 2, guard_id.body[0].lineno: 3,
        existing.lineno: 4, existing.body[0].lineno: 5,
        missing.body[0].lineno: 8,
        reading.body[0].lineno: 9, reading.handlers[0].body[0].lineno: 10,
        mismatch.lineno: 11, mismatch.body[0].lineno: 12,
        registering.lineno: 13,
    }
    return {first_line + line - 1: node for line, node in relative.items()}


LINE_NODES = source_line_map()


def observe_confirm(store, event_id):
    code = AlertStore.confirm.__code__
    observed = {"path": [], "lines": [], "file_checks": []}
    original_is_file = Path.is_file
    original_trace = sys.gettrace()
    response = None
    error = None

    def visit(node):
        if not observed["path"] or observed["path"][-1] != node:
            observed["path"].append(node)

    def trace(frame, event, arg):
        if frame.f_code is not code:
            return None
        if event == "call":
            visit(1)
        elif event == "line":
            observed["lines"].append(frame.f_lineno)
            if frame.f_lineno in LINE_NODES:
                visit(LINE_NODES[frame.f_lineno])
        elif event == "return":
            # Python emits a return event for both normal return and escaping error.
            visit(14)
        return trace

    def observe_is_file(candidate):
        result = original_is_file(candidate)
        caller = sys._getframe(1)
        if caller.f_code is code:
            node = 6 if candidate == caller.f_locals.get("manifest_path") else 7
            visit(node)
            observed["file_checks"].append({"node": node, "exists": result})
        return result

    try:
        # Delegate every filesystem check to the original method: no fake result.
        with patch.object(Path, "is_file", observe_is_file):
            sys.settrace(trace)
            try:
                response = store.confirm(event_id, reviewer="course-student")
            except Exception as caught:
                error = caught
    finally:
        sys.settrace(original_trace)
    return response, error, observed


def expected_result(case_id):
    errors = {
        "B2": ("AlertValidationError", "告警编号格式无效"),
        "B4": ("AlertNotFoundError", "待复核记录不存在或已处理"),
        "B5": ("AlertNotFoundError", "待复核记录不存在或已处理"),
        "B6": ("AlertValidationError", "待复核记录文件损坏"),
        "B7": ("AlertValidationError", "待复核记录编号不匹配"),
    }
    success = case_id in {"B1", "B3"}
    remaining = case_id in {"B5", "B6", "B7"}
    return {
        "exception": errors[case_id][0] if not success else None,
        "message": errors[case_id][1] if not success else None,
        "registered": 1 if success else 0,
        "review_modes": ["manual"] if success else [],
        "pending_json": 1 if remaining else 0,
        "pending_jpeg": 1 if case_id in {"B6", "B7"} else 0,
        "returned_same_id": True if success else None,
        "path": PATHS[case_id],
    }


@pytest.mark.parametrize("case_id,case_name", CASES, ids=CASE_IDS)
def test_confirm_basic_path(case_id, case_name, tmp_path):
    started = datetime.now(timezone.utc).isoformat()
    expected = expected_result(case_id)
    actual = {}
    observed = {}
    setup_error = None
    source = Path(inspect.getfile(AlertStore))
    source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
    try:
        assert source_hash == SOURCE_SHA256, "Implementation changed: update the path analysis before this run"
        store = AlertStore(tmp_path / "isolated_confirm_store", confidence_threshold=0.60)
        event_id = "a" * 32
        if case_id not in {"B2", "B4"}:
            meta = {"timestamp": "20261130_course_" + case_id,
                    "events": [{"label": "head", "conf": 0.44, "bbox": [10, 20, 80, 120]}]}
            event_id = store.ingest(meta, JPEG)["items"][0]["id"]
        manifest = store.pending_dir / (event_id + ".json")
        image = store.pending_dir / (event_id + ".jpg")
        if case_id == "B2":
            event_id = "not-a-valid-id"
        elif case_id == "B3":
            # Fixture setup only. Observe the second confirmation, not this first call.
            store.confirm(event_id, reviewer="course-student")
        elif case_id == "B5":
            image.unlink()
        elif case_id == "B6":
            manifest.write_text("{broken-json", encoding="utf-8")
        elif case_id == "B7":
            item = json.loads(manifest.read_text(encoding="utf-8"))
            item["id"] = "0" * 32 if event_id != "0" * 32 else "1" * 32
            manifest.write_text(json.dumps(item), encoding="utf-8")

        response, error, observed = observe_confirm(store, event_id)
        with sqlite3.connect(store.database_path) as connection:
            rows = connection.execute("SELECT review_mode FROM alerts ORDER BY id").fetchall()
        actual = {
            "exception": type(error).__name__ if error else None,
            "message": str(error) if error else None,
            "registered": len(rows), "review_modes": [row[0] for row in rows],
            # Count raw files: corrupt manifests are deliberately not valid inbox rows.
            "pending_json": len(list(store.pending_dir.glob("*.json"))),
            "pending_jpeg": len(list(store.pending_dir.glob("*.jpg"))),
            "returned_same_id": response.get("id") == event_id if response is not None else None,
            "path": observed["path"],
        }
    except Exception as caught:
        setup_error = {"type": type(caught).__name__, "message": str(caught)}
    finally:
        record = {
            "case_id": case_id, "case_name": case_name, "method": "basis path testing",
            "started_at": started, "finished_at": datetime.now(timezone.utc).isoformat(),
            "input": {"scenario": case_name, "fixture": "synthetic candidate/JPEG; isolated pytest tmp_path"},
            "expected": expected, "actual": actual,
            "passed": setup_error is None and actual == expected,
            "setup_error": setup_error, "observed_trace": observed,
            "source": str(source), "source_sha256": source_hash,
            "line_to_node": LINE_NODES,
            "scope": "real confirm method; delegated filesystem observation; temporary SQLite; no live API or alerts",
        }
        output = os.environ.get("CAR_COURSE_RESULT_DIR")
        if output:
            destination = Path(output)
            destination.mkdir(parents=True, exist_ok=True)
            (destination / (case_id + ".json")).write_text(
                json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        print("\n" + case_name)
        # ASCII JSON keeps terminal evidence readable across Windows code pages.
        print("  expected: " + json.dumps(expected, sort_keys=True))
        print("  actual:   " + json.dumps(actual, sort_keys=True))
        if setup_error:
            print("  setup_error: " + json.dumps(setup_error, sort_keys=True))
    assert setup_error is None, "Fixture or implementation failed; see per-case JSON"
    assert actual == expected, "Observed path, exception or temporary persistence differs from the design"
