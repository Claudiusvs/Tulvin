#!/usr/bin/env bash
# run-all.sh <dbDir> <outJsonl> [engine[:prepared] ...]
#
# For each engine: copy the freshly built <dbDir>/<engine>.db to a throwaway
# run copy (run.ts writes LTP edges, so every engine must start from the same
# bytes — the cross-engine checksum depends on it), run run.ts, append its
# JSON line to <outJsonl>, delete the copy. Extra run.ts flags via RUN_FLAGS.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dbdir="$1"; out="$2"; shift 2
if [ $# -eq 0 ]; then engines=(sqlite kuzu kuzu:prepared ladybug ladybug:prepared ryugraph); else engines=("$@"); fi
for spec in "${engines[@]}"; do
  e="${spec%%:*}"; extra=""
  [ "$spec" != "$e" ] && extra="--${spec#*:}"
  src="$dbdir/$e.db"; run="$dbdir/run-$e.db"
  [ -f "$src" ] || { echo "skip $spec (no $src)" >&2; continue; }
  rm -f "$run" "$run.wal" "$run-wal" "$run-shm"
  cp "$src" "$run"
  echo "== $spec $(date -u +%H:%M:%S)" >&2
  # shellcheck disable=SC2086
  bun "$here/run.ts" "$e" "$run" $extra ${RUN_FLAGS:-} >> "$out"
  ls -l "$run" "$run.wal" "$run-wal" 2>/dev/null | awk '{print "   after-run size", $5, $9}' >&2 || true
  rm -f "$run" "$run.wal" "$run-wal" "$run-shm"
done
