#!/usr/bin/env bash
# Preview install: prints what would change, writes nothing.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

bun scripts/install.ts --target .tmp/install-preview --dry-run "$@"
