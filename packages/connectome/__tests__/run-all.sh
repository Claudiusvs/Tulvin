#!/usr/bin/env bash
# Run every Connectome and Cortex test file in its own bun process.
#
# Why this script exists: the kuzu npm 0.11.3 native binding accumulates
# state inside the host bun process and segfaults when more than ~5
# Connectome instances are opened in the same VM. `bun test --parallel=N`
# runs every file in the SAME worker process, so a full sweep of all
# 8+ Connectome test files crashes mid-run. Running each file in its own
# fresh bun process sidesteps the issue entirely. Same root cause as
# the soft-no-op `Kuzu.close()` documented in packages/connectome/storage/kuzu.ts.
#
# Exits non-zero if any file fails. Use this as the single source of
# truth for Connectome test verification.

set -u

cd "$(dirname "$0")/../../.." || exit 1   # → Tulvin root

PASS_TOTAL=0
FAIL_TOTAL=0
EXPECT_TOTAL=0
FAILED_FILES=()
START=$SECONDS

# The optional plugins (cortex, myelin, connectome-code) open Connectome
# instances too, so their tests run the same way. The harness, hooks and soma
# and loops packages run alongside them so one command covers the whole repository.
for f in packages/connectome/__tests__/*.test.ts packages/cortex/__tests__/*.test.ts packages/myelin/__tests__/*.test.ts packages/connectome-code/__tests__/*.test.ts packages/harness/__tests__/*.test.ts packages/hooks/__tests__/*.test.ts packages/soma/__tests__/*.test.ts packages/loops/__tests__/*.test.ts scripts/__tests__/*.test.ts; do
  output=$(bun test "$f" 2>&1)
  status=$?
  pass=$(echo "$output" | sed -nE 's/^[[:space:]]+([0-9]+) pass$/\1/p' | tail -1)
  fail=$(echo "$output" | sed -nE 's/^[[:space:]]+([0-9]+) fail$/\1/p' | tail -1)
  expects=$(echo "$output" | sed -nE 's/^[[:space:]]+([0-9]+) expect\(\) calls$/\1/p' | tail -1)
  pass=${pass:-0}
  fail=${fail:-0}
  expects=${expects:-0}
  PASS_TOTAL=$((PASS_TOTAL + pass))
  FAIL_TOTAL=$((FAIL_TOTAL + fail))
  EXPECT_TOTAL=$((EXPECT_TOTAL + expects))
  label=$(basename "$f")
  case "$f" in packages/connectome/*) ;; *) label="$(echo "$f" | cut -d/ -f2)/$label" ;; esac
  printf "  %-48s  %3d pass  %3d fail  (%4d expects)\n" "$label" "$pass" "$fail" "$expects"
  if [ "$status" -ne 0 ] || [ "$fail" -gt 0 ]; then
    FAILED_FILES+=("$label")
    echo "$output" | tail -20
  fi
done

ELAPSED=$((SECONDS - START))
echo ""
echo "═══ Test sweep result: $PASS_TOTAL pass / $FAIL_TOTAL fail / $EXPECT_TOTAL expects in ${ELAPSED}s ═══"

if [ "${#FAILED_FILES[@]}" -gt 0 ]; then
  echo "Failed files: ${FAILED_FILES[*]}"
  exit 1
fi
exit 0
