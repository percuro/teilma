#!/usr/bin/env bash
# Every backend test, one process per module and as many at a time as there are processors.
#
#   scripts/test.sh                      all of them
#   scripts/test.sh entries accounts     only tests/test_entries.py and tests/test_accounts.py
#
# Shows the output of the modules that failed and how many tests ran.
set -euo pipefail
cd "$(dirname "$0")/.."
python="${PYTHON:-../.venv/bin/python}"
logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT

modules=("$@")
if [ $# -eq 0 ]; then mapfile -t modules < <(cd tests && ls test_*.py | sed 's/^test_//; s/\.py$//'); fi
status=0
printf '%s\n' "${modules[@]}" | xargs -P "$(nproc)" -I{} \
  sh -c '"$1" -m unittest "tests.test_$2" > "$3/$2" 2>&1 || { cat "$3/$2"; exit 1; }' _ "$python" {} "$logs" || status=1
ran="$(cat "$logs"/* | awk '/^Ran [0-9]+ test/ { sum += $2 } END { print sum + 0 }')"
echo "$ran tests in ${#modules[@]} modules, $([ "$status" = 0 ] && echo all passed || echo FAILED)"
exit "$status"
