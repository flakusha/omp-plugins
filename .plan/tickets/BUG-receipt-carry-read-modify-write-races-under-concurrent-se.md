<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 omp-plugins Contributors -->

# BUG: receipt carry read-modify-write races under concurrent sessions

**Status:** Done
**Priority:** high
**Effort:** Small
**Tags:** receipt, concurrency

**Summary:**

`readAndCarryToml` (`plugins/oh-my-pi-integration/extensions/receipt/receipt.ts:48-71`) reads the receipt, computes chores in memory, then writes back — with no lock. Two concurrent `carryReceipt` calls both read `n=5`, both write `n=6` from the same stale base; the loser's write silently reverts the winner's prune/stamp/done_at state.

**Context:**

```ts
// receipt.ts:52 then 58 then 66
text = readFileSync(tomlPath, "utf8");   // A and B both read n=5
result = carry(text, RECEIPT_KEEP, tmpWrites);
atomicWrite(tomlPath, result.text);         // B's write clobbers A's n=6
```

`atomicWrite` only makes each individual write atomic, not the read→compute→write cycle. Concrete loss: A finishes a job (stamp `done_at = 6`); B's stale text never saw the finish and restores the job to `in progress`. This is the same TOCTOU class as the giwt ledger append race, on the other side of the bridge.

**Acceptance Criteria:**

- [ ] Concurrent carries serialize or merge (lockfile, retry-on-change, or atomic compare-and-swap)
- [ ] A finished job's `done_at` stamp is never reverted by a concurrent carry
- [ ] Regression test drives two concurrent carries and asserts no state loss


git issue: a3475a3
