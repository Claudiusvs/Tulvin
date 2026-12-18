#!/usr/bin/env bash
# =====================================================================
# secret-scan.sh — fail when new commits add a secret (API key, token,
# private key), on every PR and push.
#
# Only the commits since BASE are scanned: old history is already public or
# rotated, and scanning it would fail every run forever.
#   bash scripts/secret-scan.sh <base-sha>     (empty or all-zero base: last commit only)
# False positives: add the finding's fingerprint to .gitleaksignore with a comment.
# =====================================================================
set -euo pipefail
BASE="${1:-}"
VER="${GITLEAKS_VERSION:-8.28.0}"
BIN="${GITLEAKS_BIN:-}"
if [ -z "$BIN" ]; then
  if command -v gitleaks >/dev/null 2>&1; then BIN=gitleaks
  else
    tmp="$(mktemp -d)"
    curl -fsSL "https://github.com/gitleaks/gitleaks/releases/download/v${VER}/gitleaks_${VER}_linux_x64.tar.gz" \
      | tar -xz -C "$tmp" gitleaks
    BIN="$tmp/gitleaks"
  fi
fi
if [ -z "$BASE" ] || [ "$BASE" = "0000000000000000000000000000000000000000" ] \
   || ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then
  RANGE="HEAD~1..HEAD"
  git rev-parse -q --verify HEAD~1 >/dev/null || RANGE="HEAD"
else
  RANGE="${BASE}..HEAD"
fi
echo "[secret-scan] gitleaks ${VER} on ${RANGE}"
"$BIN" git --no-banner --redact --log-opts="$RANGE" .
