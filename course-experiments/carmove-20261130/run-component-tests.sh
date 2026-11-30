#!/usr/bin/env bash
# Portable publication entry; the archived board-specific runners are unchanged.
set -uo pipefail
course_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$course_root/depth_camera_adapter" || exit 2
course_python="${COURSE_PYTHON:-python3}"
course_results="$course_root/student_results/components_$(date +%Y%m%d_%H%M%S)_$$"
mkdir -p "$course_results" || exit 2
export PYTHONPATH="$PWD${PYTHONPATH:+:$PYTHONPATH}"
export PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 PYTHONUTF8=1 CAR_COURSE_RESULT_DIR="$course_results"
"$course_python" -m pytest -c /dev/null -p no:cacheprovider --rootdir "$PWD" \
  pointcloud/tests/test_confidence_boundary_course.py \
  pointcloud/tests/test_alert_store.py \
  pointcloud/tests/test_confirm_basic_paths_course.py \
  -v -s --tb=short --junitxml="$course_results/junit.xml" 2>&1 | tee "$course_results/run.log"
course_exit=${PIPESTATUS[0]}
printf '%s\n' "$course_exit" > "$course_results/exit_code.txt"
printf 'Exit: %s; evidence: %s\n' "$course_exit" "$course_results"
exit "$course_exit"
