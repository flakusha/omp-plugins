<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: /find-work does not surface [[issue]] entries from the receipt

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Tags:** find-work, receipt

**Summary:**

`extensions/commands/find-work/roster-receipt-plan.ts:46-49` skips any entry where `entry.table !== "job"`, so `[[issue]]` entries (e.g. `tooling = "failed to access .tmp/report.json"`) never appear as work items.

**Context:**

Evidence: extensions/commands/find-work/roster-receipt-plan.ts:46-49.

Fix: map non-finished `[[issue]]` entries to bug-kind tickets, leaving `[[job]]` handling untouched.

**Acceptance Criteria:**

- [ ] non-finished `[[issue]]` entries appear as bug-kind tickets with the entry value as title
- [ ] `[[job]]` behavior unchanged

