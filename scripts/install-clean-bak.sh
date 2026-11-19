#!/usr/bin/env bash
# Remove only installer-owned .bak backups (no other files touched).
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

read -r -p "Remove installer-owned .bak backups? Type yes to continue: " reply
if [[ "$reply" != "yes" ]]; then
  echo "aborted"
  exit 1
fi

bun scripts/install.ts --target .tmp/install-target --clean-bak "$@"
