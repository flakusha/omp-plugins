<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 omp-plugins Contributors -->

# BUG: ledger-watcher incremental reader can skip a record on torn write

**Status:** Done
**Priority:** medium
**Effort:** Small
**Tags:** ledger, watcher

**Summary:**

`parseCompleteLines` (`extensions/receipt/ledger-watch-core.ts:104-123`) consumes through the last newline and holds the remainder in the caller's buffer, but `readNewRecords` (`:142-163`) returns `offset + consumed` while the unconsumed tail bytes stay only in the transient `buf` — if the file is later pruned/rewritten before the next read, the held partial record never resolves and one entry is silently skipped.

**Context:**

```ts
// ledger-watch-core.ts:109-110, 122
const lastNewline = buf.lastIndexOf(0x0a);
if (lastNewline < 0) return { records: [], consumed: 0 };
return { records, consumed: lastNewline + 1 };  // tail bytes after lastNewline are NOT in offset
```

`readNewRecords` advances `offset` by `consumed` only (`:163`). On the next poll the reader re-reads from `offset`, so a partial tail survives only while the file stays append-only. The giwt ledger prunes to 50 records on every append — a prune between the two reads resets `size < offset` → `rewrote` → full re-read, masking the gap; but a prune that lands exactly while a torn write is pending can advance past the partial line's eventual position.

**Acceptance Criteria:**

- [ ] A record split across two reads is never skipped, including across a prune/rewrite boundary
- [ ] Test pins torn-write-then-prune ordering


git issue: bf58140
