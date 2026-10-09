<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: add --dry-run and --json to the check gates

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Tags:** check-gate, ci

**Summary:**

`scripts/check-shipment.ts:144-199` always performs a real temp install; check-rules-sync/check-coverage print human-readable text only. CI cannot get structured or side-effect-free results.

**Context:**

Evidence: scripts/check-shipment.ts:144-199.

Fix: `--dry-run` inspects the source tree without a temp install; every check script accepts `--json` and emits machine-readable results.

**Acceptance Criteria:**

- [ ] `check-shipment --dry-run` checks the source tree without laying down a target
- [ ] check scripts support `--json`

