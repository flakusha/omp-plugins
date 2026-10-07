<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: giwt ledger footer entry count differs between watcher and read paths

**Status:** Done
**Priority:** medium
**Effort:** Small
**Tags:** receipt, ledger, watcher

**Summary:**

`formatGiwtLedgerFooter` (`extensions/receipt/giwt-bridge.ts:152-162`) renders up to 12 entries and then prints `…(${entries.length - 12} more)`. The number of entries it is handed depends on which of two paths `readGiwtFooter` (`extensions/receipt/receipt.ts:165-173`) took:

- No watcher installed -> `readGiwtLedger(` (giwt-bridge.ts:107-146) -> hard-capped at `MAX_LEDGER_ENTRIES = 30` (`:101`).
- Watcher installed -> `mapWatchRecordsToEntries(activeLedgerWatcher()?.snapshot())` (receipt.ts:151-162) -> **uncapped**; `createLedgerWatcher` accumulates every record it has ever seen into `state.records` (ledger-watch.ts:101) and `snapshot()` reverses the whole array (`:204-209`).

So the same ledger renders a different `…(N more)` count depending on whether a watcher happens to be installed, and the watcher path grows without bound over a long session (each `readNew` push at ledger-watch.ts:101). Reproduced: 50 records in -> footer has 14 lines ending `…(38 more)`, where the read path would have emitted `…(18 more)`.

This is the mechanism behind the observed real-session footers: the `[giwt ledger]` block with `…(38 more)` came from the *watcher* path, not from `readGiwtLedger`. The watcher is also a second source of the `GL-NN` id instability noted in the session (ids are positional, reassigned per render at receipt.ts:153 and giwt-bridge.ts:135, so the same id names a different record on consecutive turns).

Acceptance:
- [x] `mapWatchRecordsToEntries` applies the same `MAX_LEDGER_ENTRIES` cap as `readGiwtLedger`, so both paths render an identical `…(N more)` count for the same ledger
- [x] `LedgerWatcher.snapshot()` bounds its result (or `readNew` trims `state.records`) so cache memory does not grow without bound over a session
- [x] Test pins the same ledger rendered through both paths: identical line count and identical truncation marker

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
**Resolved:** 2026-10-07T23:24:42.000Z Fixed: exported `MAX_LEDGER_ENTRIES` from giwt-bridge and applied it in `mapWatchRecordsToEntries` (receipt.ts) so watcher and read paths render identical `…(N more)`; `readNew` now trims `state.records` to the newest 30 (bounded cache); tests pin footer parity (50-record ledger → `…(18 more)` both paths) and snapshot bound (40 appends → 30 retained).
