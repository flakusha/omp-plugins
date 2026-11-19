#!/usr/bin/env bash
# PREFIX is the env equivalent of --target.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PREFIX=".tmp/install-prefix" bun scripts/install.ts "$@"
