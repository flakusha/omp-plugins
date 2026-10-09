<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: add /receipt query <filter> for structured ledger access

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** receipt, feature

**Summary:**

the rendered footer (`extensions/receipt/receipt-doc.ts:152-172`) is the only ledger view; the TOML is already parsed (`extensions/receipt/receipt.ts`). Add a subcommand to filter entries by state, done_at range, key prefix, or free text.

**Context:**

Evidence: extensions/receipt/receipt-doc.ts:152-172; extensions/receipt/receipt.ts.

Design: a `/receipt query` subcommand over the already-parsed entries, with filters for state, done_at range, key prefix, and free text.

**Acceptance Criteria:**

- [x] `/receipt query finished` works
- [x] `/receipt query blocker` works
- [x] `/receipt query --last N` works
- [x] syntax documented in the usage string

**Resolved:** 2026-10-09T04:24:25.268Z feat-receipt-query @ 1a15073: /receipt query <filter> shipped (receipt-query.ts pure grammar: state keywords open/done/finished/postponed, blocker, state:<name>, done_at:present|missing|<n>|<a>..<b>, key:/id: prefix, free text, --last N). AC: 'query finished'/'query blocker'/'query --last N' pass (bun test 919/921, only pre-existing identity-gate drift-pin fails, reproduced on primary); grammar documented in RECEIPT_USAGE usage string; 18 receipt-query + 38 commands tests pass; live probe on mixed-state fixture returned filtered rows (1 of 1 finished/blocker/done_at:present, 2 of 4 for --last 2). shipment/knip/size/regex/rules gates green.
