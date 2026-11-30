#!/usr/bin/env bash
# Student-operated component test. Does not connect to control or video APIs.
set -u
set -o pipefail
console_course_root=/home/nvidia/carmove_depth_adapter_20261128
console_course_python=/home/nvidia/Desktop/wheeltec_ros2/shijue/Nano_Deploy/.venv/bin/python
cd "$console_course_root" || exit 2
console_course_results="$console_course_root/course_pointcloud/student_results/confidence_$(date +%Y%m%d_%H%M%S)_$$"
mkdir -p "$console_course_results" || exit 2
export PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
export PYTHONUTF8=1
export CAR_COURSE_RESULT_DIR="$console_course_results"
printf '%s\n' 'CAR COURSE TEST: confidence boundary 0.60' "Started: $(date '+%Y-%m-%d %H:%M:%S %z')" \
  'T01 0.59 -> pending; T02 0.60 -> auto; T03 0.61 -> auto' \
  'Data: simulated candidates and separate temporary SQLite databases.' \
  "Evidence: $console_course_results" | tee "$console_course_results/run.log"
"$console_course_python" -m pytest -c /dev/null --rootdir "$console_course_root" \
  course_pointcloud/tests/test_confidence_boundary_course.py -v -s --tb=short \
  --junitxml="$console_course_results/junit.xml" 2>&1 | tee -a "$console_course_results/run.log"
console_course_exit=${PIPESTATUS[0]}
printf '\nTest exit code: %s\nEvidence saved: %s\n' "$console_course_exit" "$console_course_results" | tee -a "$console_course_results/run.log"
printf '%s\n' "$console_course_exit" > "$console_course_results/exit_code.txt"
exit "$console_course_exit"
