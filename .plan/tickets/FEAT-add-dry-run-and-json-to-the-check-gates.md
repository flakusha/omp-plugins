<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: add --dry-run and --json to the check gates

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** check-gate, ci

**Summary:**

`scripts/check-shipment.ts:144-199` always performs a real temp install; check-rules-sync/check-coverage print human-readable text only. CI cannot get structured or side-effect-free results.

**Context:**

Evidence: scripts/check-shipment.ts:144-199.

Fix: `--dry-run` inspects the source tree without a temp install; every check script accepts `--json` and emits machine-readable results.

**Acceptance Criteria:**

- [x] `check-shipment --dry-run` checks the source tree without laying down a target
- [x] check scripts support `--json`


**Resolved:** 2026-11-19. `--dry-run` inspects the source tree without an install and ignores dev `__tests__` dirs (the installer prunes them); all four check scripts emit one JSON object with `ok` plus per-check fields. Evidence: each `--json` CLI returned a parseable report, `--dry-run --json` returned `{"ok":true,"dryRun":true,...}` on the repo, and `bun run verify` passed end-to-end with coverage 93.33%.
