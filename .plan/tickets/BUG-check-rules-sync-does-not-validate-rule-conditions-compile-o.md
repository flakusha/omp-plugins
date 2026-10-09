<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: check-rules-sync does not validate rule conditions compile or that rule bodies are non-empty

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** check-gate, rules

**Summary:**

`scripts/check-rules-sync.ts:87` only checks `condition` is present; an invalid regex or an empty rule body passes. `scripts/check-regex-safety.ts:44-50` already exports `classifyCondition` but is not called from check-rules-sync.

**Context:**

Evidence: scripts/check-rules-sync.ts:87; scripts/check-regex-safety.ts:44-50.

Fix: call classifyCondition (plus a compile check) on every condition, and assert each rule body is non-empty.

**Acceptance Criteria:**

- [x] `condition: "(unclosed"` fails the check
- [x] empty-body rule fails
- [x] existing rules still pass

**Resolved:** 2026-10-09T02:05:13.713Z Fixed on branch fix-infra commit 76063da
