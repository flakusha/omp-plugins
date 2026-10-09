<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 omp-plugins Contributors -->

# BUG: stale session_artifacts line never clears when a session writes nothing

**Status:** Done
**Priority:** low
**Effort:** Small
**Tags:** receipt

**Summary:**

`applySessionArtifacts` (`extensions/receipt/receipt-carry.ts:67`) returns early on an empty artifact list, leaving whatever `session_artifacts = [...]` line a prior session wrote in place forever — the TOML drifts from the true (empty) session state.

**Context:**

```ts
// receipt-carry.ts:67
if (!artifacts || artifacts.length === 0) return -1;  // existing line untouched
```

Repro: session 1 writes `.tmp/a` → `session_artifacts = [".tmp/a"]` persists. Session 2 writes nothing (`drainTmpWrites()` → `[]`) → early return, stale line survives into every subsequent footer.

**Acceptance Criteria:**

- [ ] Decide the contract: empty list clears the line (or the staleness is documented as intentional)
- [ ] The chosen behavior is pinned by a test


git issue: b46d46d
