#!/usr/bin/env bash
# Reuse existing tests; do not import the app or access the live alert database.
set -u
set -o pipefail
console_course_root=/home/nvidia/carmove_depth_adapter_20261128
console_course_python=/home/nvidia/Desktop/wheeltec_ros2/shijue/Nano_Deploy/.venv/bin/python
cd "$console_course_root" || exit 2
console_course_results="$console_course_root/course_pointcloud/student_results/alert_store_$(date +%Y%m%d_%H%M%S)_$$"
mkdir -p "$console_course_results" || exit 2
export PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
export PYTHONUTF8=1
export PYTHONPATH="$console_course_root${PYTHONPATH:+:$PYTHONPATH}"
printf '%s\n' 'CAR COURSE TEST: existing alert storage cases (8)' \
  "Started: $(date '+%Y-%m-%d %H:%M:%S %z')" \
  'Inputs: synthetic JPEG and candidates; each test creates its own temporary store.' \
  'Checks: low/threshold, confirm once, ignore, helmet, duplicate, event time, invalid inputs.' \
  'No camera, vehicle control, or live alert database is accessed.' \
  "Evidence: $console_course_results" | tee "$console_course_results/run.log"
sha256sum dashboard_platform/agent/alerts.py course_pointcloud/tests/test_alert_store.py \
  > "$console_course_results/source_sha256.txt"
"$console_course_python" -m pytest -c /dev/null --rootdir "$console_course_root" \
  course_pointcloud/tests/test_alert_store.py -v --tb=short \
  --junitxml="$console_course_results/junit.xml" 2>&1 | tee -a "$console_course_results/run.log"
console_course_exit=${PIPESTATUS[0]}
printf '\nTest exit code: %s\nEvidence saved: %s\n' "$console_course_exit" "$console_course_results" | tee -a "$console_course_results/run.log"
printf '%s\n' "$console_course_exit" > "$console_course_results/exit_code.txt"
exit "$console_course_exit"
