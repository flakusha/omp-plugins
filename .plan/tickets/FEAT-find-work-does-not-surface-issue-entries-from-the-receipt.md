<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: /find-work does not surface [[issue]] entries from the receipt

**Status:** Done
**Priority:** low
**Effort:** Medium
**Tags:** find-work, receipt

**Summary:**

`extensions/commands/find-work/roster-receipt-plan.ts:46-49` skips any entry where `entry.table !== "job"`, so `[[issue]]` entries (e.g. `tooling = "failed to access .tmp/report.json"`) never appear as work items.

**Context:**

Evidence: extensions/commands/find-work/roster-receipt-plan.ts:46-49.

Fix: map non-finished `[[issue]]` entries to bug-kind tickets, leaving `[[job]]` handling untouched.

**Acceptance Criteria:**

- [x] non-finished `[[issue]]` entries appear as bug-kind tickets with the entry value as title
- [x] `[[job]]` behavior unchanged

**Resolved:** 2026-10-09T05:10:43.315Z Implemented in e5d242e: receiptTickets now maps open [[issue]] entries into the roster as kind=bug tickets with the entry VALUE as title (receiptEntryTitle, entry-scoped for duplicate firstKeys). Ids: issue-<firstKey> with -2/-3 disambiguation, namespace seeded with job ids. Terminal states (finished/postponed/done/...) hidden via shared STATUS_DONE_RE/DONE_VOCABULARY. Source/domain/priority identical to jobs; [[job]] path untouched. Evidence: bun test 968 pass / 0 fail / 3304 expect() across 39 files (find-work.test.ts 191 pass incl. 5 new receiptTickets cases); tsc --noEmit clean; biome 0 diagnostics in touched files (1 documented pre-existing error elsewhere); check:ship OK; live probe: finished job + open job + 2 open issues + postponed issue + duplicate-key issue + finished issue -> B-02, issue-tooling, issue-tooling-2 surfaced, others hidden.
