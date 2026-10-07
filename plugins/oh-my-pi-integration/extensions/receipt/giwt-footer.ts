// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

/**
 * Giwt ledger footer — the read path from giwt's `.ledger.jsonl` to
 * receipt footer lines. Split from receipt.ts (size gate). The watcher's
 * cached snapshot is preferred only when it watches this session's
 * resolved ledgerPath (never a stale watcher from another cwd); both
 * sources are capped at MAX_LEDGER_ENTRIES so they render an identical
 * `…(N more)` marker for the same ledger.
 */

import {
  formatGiwtLedgerFooter,
  type GiwtLedgerEntry,
  MAX_LEDGER_ENTRIES,
  readGiwtLedger,
} from "./giwt-bridge";
import { activeLedgerWatcher, type LedgerWatchRecord } from "./ledger-watch";

/**
 * Map normalized watcher records to receipt entries, mirroring
 * readGiwtLedger's mapping exactly: GL-NN ids newest-first, v1-originated
 * records surface as state "observed" (the watcher normalized them on
 * read), summary from msg.
 */
function mapWatchRecordsToEntries(records: LedgerWatchRecord[]): GiwtLedgerEntry[] {
  // Same cap as readGiwtLedger: both render paths must agree on the footer's
  // `…(N more)` marker for the same ledger. Records arrive newest-first.
  return records.slice(0, MAX_LEDGER_ENTRIES).map((r, i) => ({
    id: `GL-${String(i + 1).padStart(2, "0")}`,
    table: "job" as const,
    state: "observed" as const,
    summary: r.msg,
    ts: r.ts,
    cmd: r.cmd,
    branch: r.branch,
    pid: r.pid,
  }));
}

/** Read giwt's `.ledger.jsonl` if giwt is available; else empty. */
export function readGiwtFooter(treeDir: string, ledgerPath: string, available: boolean): string[] {
  if (!available) return [];
  // Prefer the live watcher's cached snapshot (no per-turn re-read), but
  // only when it watches THIS session's resolved ledger path: a watcher
  // installed for another cwd (e.g. before a /move) must never serve its
  // stale ledger here.
  const watcher = activeLedgerWatcher();
  const snapshot =
    watcher !== undefined && watcher.paths[0] === ledgerPath ? watcher.snapshot() : undefined;
  const entries =
    snapshot !== undefined ? mapWatchRecordsToEntries(snapshot) : readGiwtLedger(treeDir);
  return formatGiwtLedgerFooter(entries);
}
