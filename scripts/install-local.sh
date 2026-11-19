#!/usr/bin/env bash
# Local install: installs into a repo-local isolated target, never the live profile.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

bun scripts/install.ts --target .tmp/install-target "$@"
