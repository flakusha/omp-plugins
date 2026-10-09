<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: receipt-ledger tickets in /find-work show the key instead of the task description

**Status:** Done
**Priority:** high
**Effort:** Small
**Tags:** find-work, receipt

**Summary:**

`extensions/commands/find-work/roster-receipt-plan.ts:30` uses `KEY_VALUE_RE` (`keywords.ts:94` = `/^\s*([A-Za-z][\w-]*)\s*=\s*(.+)$/`), which cannot match the quoted/dotted keys the receipt parser accepts (`extensions/receipt/receipt-parse.ts:19-21` KEY_RE + normalizeKey at :40-43). For `[[job]]` entries whose first key is quoted (`"F-02" = "..."`) or dotted (`feat.login = "..."`), `receiptEntryTitle` falls through and returns the raw key as the ticket title.

**Context:**

Evidence: extensions/commands/find-work/roster-receipt-plan.ts:30; extensions/commands/find-work/keywords.ts:94; extensions/receipt/receipt-parse.ts:19-21,40-43.

Fix: make receiptEntryTitle parse with the receipt parser's key/value rules (reuse KEY_RE + normalizeKey) so the VALUE becomes the ticket title.

**Acceptance Criteria:**

- [x] receiptEntryTitle returns the unquoted VALUE for quoted and dotted keys
- [x] bare keys still work
- [x] tests added

**Resolved:** 2026-10-09T02:05:03.870Z Fixed on branch fix-hooks-ext commit 1f45845
