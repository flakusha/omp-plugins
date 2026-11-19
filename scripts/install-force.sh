#!/usr/bin/env bash
# Force install into a scratch target; installer parks previous copies as `.bak`.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

read -r -p "Force-overwrite locally modified files? Type yes to continue: " reply
if [ "$reply" != "yes" ]; then
  echo "Aborted."
  exit 1
fi

bun scripts/install.ts --target .tmp/install-target --force "$@"
