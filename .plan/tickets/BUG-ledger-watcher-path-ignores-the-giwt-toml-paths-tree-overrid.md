<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: ledger watcher path ignores the giwt.toml paths tree override

**Status:** Done
**Priority:** low
**Effort:** Small
**Tags:** receipt, ledger, watcher

**Summary:**

resolveGiwtLedgerPath (extensions/receipt/giwt-bridge.ts:168-174) hardcodes the tree dir - it concatenates root + tree directly and never consults giwt.toml. But resolveGiwtConfig DOES: applyPathsSection honours the paths.tree setting (extensions/util/giwt-resolve.ts:103,108), and resolveGiwtConfig is what carryReceipt actually reads from (receipt.ts:192,197).

Reproduced on a repo whose giwt.toml sets paths.tree to a non-default dir, with a real ledger in that dir and a stale one left in the default tree dir:

    config ledgerPath : <override dir> + .ledger.jsonl   -> REAL ledger
    watcher path      : <root> + tree + .ledger.jsonl     -> STALE decoy
    agree? false

The two paths disagree. Worse, because readGiwtFooter prefers the watcher snapshot whenever one exists (receipt.ts:169-171 - activeLedgerWatcher()?.snapshot() wins and the treeDir argument is ignored entirely), the override is not merely bypassed: the footer is served the WRONG ledger.

Two amplifiers:
- installDefaultLedgerWatcher runs once at extension load with process.cwd() (extensions/index.ts:73) and is never re-resolved, while carryReceipt re-derives treeDir from the per-turn ctx.cwd every turn. After a /move to another repo the stale watcher still wins. The plugin explicitly re-points OMP_WORKTREE_DIR on /move (index.ts:90-91) but never re-points the watcher.
- No test covers an override reaching resolveGiwtLedgerPath: giwt-config.test.ts:34 asserts the default tree path with no giwt.toml present, i.e. only the fallback.

Accept when:
- [x] resolveGiwtLedgerPath derives the tree dir from resolveGiwtConfig (or takes the resolved config) so it cannot disagree with the path carryReceipt reads
- [x] The watcher is re-resolved when the session cwd changes, or readGiwtFooter only prefers the watcher snapshot when the watcher path matches the current treeDir
- [x] A test with paths.tree set to a non-default value asserts the watcher path equals resolveGiwtConfig(cwd).ledgerPath

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
**Resolved:** 2026-10-07T23:37:34.000Z Fixed: resolveGiwtLedgerPath now derives from resolveGiwtConfig (honours paths.tree, cannot disagree with carryReceipt's read path); readGiwtFooter prefers the watcher snapshot only when watcher.paths[0] equals the session's resolved ledgerPath (chosen variant: path-match guard — fixes the wrong-ledger bug without watcher-lifecycle changes, and it is the variant that also fixes the suite's plugin.test.ts→receipt.test.ts stale-watcher pollution, which no event-driven re-resolve can reach); LedgerWatcher exposes `paths` for the guard and tests; read path split to receipt/giwt-footer.ts (250-line gate). Tests: resolver override (decoy default tree loses), watcher path == resolveGiwtConfig(cwd).ledgerPath under override, carryReceipt ignores a watcher watching another cwd's ledger.
