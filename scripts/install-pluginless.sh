#!/usr/bin/env bash
# Install agent payloads and rules only, no plugin registration.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

bun scripts/install.ts --target .tmp/install-rules-only --no-plugin "$@"
