#!/usr/bin/env bash
# Student runs this entry; setup/collection checks are not formal executions.
set -u
set -o pipefail
console_course_root=/home/nvidia/carmove_depth_adapter_20261128
console_course_python=/home/nvidia/Desktop/wheeltec_ros2/shijue/Nano_Deploy/.venv/bin/python
cd "$console_course_root" || exit 2
console_course_results="$console_course_root/course_pointcloud/student_results/confirm_basis_$(date +%Y%m%d_%H%M%S)_$$"
mkdir -p "$console_course_results" || exit 2
export PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
export PYTHONUTF8=1
export CAR_COURSE_RESULT_DIR="$console_course_results"
export PYTHONPATH="$console_course_root${PYTHONPATH:+:$PYTHONPATH}"
printf '%s\n' 'CAR COURSE TEST: confirm basis paths B1-B7' \
  "Started: $(date '+%Y-%m-%d %H:%M:%S %z')" \
  'B1 normal; B2 invalid ID; B3 repeat; B4 missing JSON; B5 missing JPEG; B6 corrupt JSON; B7 mismatched ID.' \
  'Five new exception cases; normal and repeat designs are reused.' \
  'Actual line events and original filesystem calls record each path.' \
  'Each case uses a separate temporary store; no live alert DB, camera, control or network API.' \
  "Evidence: $console_course_results" | tee "$console_course_results/run.log"
sha256sum dashboard_platform/agent/alerts.py course_pointcloud/tests/test_confirm_basic_paths_course.py \
  course_pointcloud/run_confirm_basic_paths_course.sh > "$console_course_results/source_sha256.txt"
"$console_course_python" -m pytest -c /dev/null -p no:cacheprovider --rootdir "$console_course_root" \
  course_pointcloud/tests/test_confirm_basic_paths_course.py -v -s --tb=short \
  --junitxml="$console_course_results/junit.xml" 2>&1 | tee -a "$console_course_results/run.log"
console_course_exit=${PIPESTATUS[0]}
printf '\nTest exit code: %s\nEvidence saved: %s\n' "$console_course_exit" "$console_course_results" | tee -a "$console_course_results/run.log"
printf '%s\n' "$console_course_exit" > "$console_course_results/exit_code.txt"
exit "$console_course_exit"
