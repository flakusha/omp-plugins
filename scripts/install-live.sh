#!/usr/bin/env bash
# Live profile install: updates the live ~/.omp profile in place.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

read -r -p "Update your live ~/.omp profile? Type yes to continue: " reply
if [ "$reply" != "yes" ]; then
  echo "Aborted."
  exit 1
fi

bun scripts/install.ts --live "$@"
