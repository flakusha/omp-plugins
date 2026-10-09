<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: ledger watcher event-driven (createLedgerWatcher + plugin install)

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Tags:** ledger, receipt

**Summary:**

Add an event-driven ledger watcher (`extensions/receipt/ledger-watch.ts`) on stdlib `fs.watch` — no chokidar — for the own treeDir ledger only (single-repo; no multi-tree feed), mirroring the `loop-lore/src/config/hot-reload.ts:36-67` directory-watch + filename-filter + `FSWatcher` lifecycle pattern, and install it once at plugin load in `extensions/index.ts` next to `installTmpWriteTracker`, gated by `PI_RECEIPT_DISABLE !== "1"`. Source of truth: `loop-lore/.tmp/ledger-redesign.md` §§3.2–3.4. Watch the directory (`treeDir`), not the file, filtering events whose `filename` is `.ledger.jsonl`.

**Context:**

Source of truth: `loop-lore/.tmp/ledger-redesign.md` §§3.2–3.4. Pattern reference: `loop-lore/src/config/hot-reload.ts:36-67` (directory-watch + filename-filter + `FSWatcher` lifecycle).

API (exact signature from §3.2):

```ts
// extensions/receipt/ledger-watch.ts
export interface LedgerWatcher {
  start(): void;
  stop(): void;
  /** Register a change-batch listener; returns a detach fn. */
  onChange(cb: (batch: LedgerRecord[], repo: string) => void): () => void;
  /** Newest-first single-file tail snapshot for synchronous readers (the receipt footer). */
  snapshot(): LedgerRecord[];
}

export function createLedgerWatcher(
  ledgerPaths: string[],
  opts?: { debounceMs?: number; pollMs?: number },   // defaults 150 / 2000
): LedgerWatcher;
```

- **Offset tracking per path.** First `start()` reads each file fully (`offset=0`), caches the tail; each event reads only `parseLedgerTail(text, offset)`. Single-repo use: installed with a single path (the own treeDir ledger).
- **Rewrite detection.** giwt rewrites the whole file when pruning (`lines.slice(-50)`); if `statSync(path).size < offset`, the file was rewritten → reset `offset=0` and re-read.
- **Debounce.** Trailing `setTimeout(debounceMs)` (default 150) coalesces write bursts into one batch.
- **Fallback to polling.** Wrap `watch()` in try/catch and handle the watcher's `"error"` event: on failure (e.g. `ENOSPC` under inotify limits, network filesystems), clear the watcher and `setInterval(poll, pollMs)` (default 2000) using the same offset reader; attempt to re-arm `fs.watch` on the next successful poll. Polling is also the test-harness path.
- **Teardown.** `stop()` closes all watchers/intervals; called from the plugin's session end.
- **Install** once at plugin load in `extensions/index.ts`, next to `installTmpWriteTracker`, gated by `PI_RECEIPT_DISABLE !== "1"`.
- **`carryReceipt`** (`receipt.ts:110-146`) reads `ledgerWatcher.snapshot()` when a watcher is active and falls back to `readGiwtLedger(treeDir)` otherwise; the TOML+ledger concat at `receipt.ts:125` is unchanged.

**Ceiling:** the omp plugin can only inject at `before_agent_start`; there is no in-turn push hook. Freshness is next-turn-only — `onChange` exists for consumers that run continuously (a future `giwt ledger --watch`, a long-lived sidecar), not for mid-turn interruption. Mid-turn injection needs an omp API change and is out of scope.

**Acceptance Criteria:**

- [ ] `createLedgerWatcher` with the §3.2 signature; per-path offset, rewrite detection (`size < offset` → re-read), 150/2000 debounce/poll defaults, `ENOSPC` fallback to polling with re-arm, `stop()` teardown
- [ ] Installed in `extensions/index.ts` next to `installTmpWriteTracker`, gated by `PI_RECEIPT_DISABLE`; `carryReceipt` uses `snapshot()` when active, `readGiwtLedger` fallback otherwise; `receipt.ts:125` concat unchanged
- [ ] Tests passing (`ledger-watch.test.ts`: debounce coalesces N writes into 1 batch; rewrite/prune resets offset; forced-watch-failure falls back to polling and still delivers records)


git issue: d05f579
