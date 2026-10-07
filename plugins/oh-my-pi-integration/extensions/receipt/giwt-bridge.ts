// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

/**
 * giwt ledger bridge — read giwt's .ledger.jsonl as receipt-compatible
 * entries for omp's /receipt and receipt carriage.
 *
 * giwt writes one compact JSONL record per CLI invocation to
 * `<treeDir>/.ledger.jsonl`. Records are immutable (append-only), so
 * receipt state ("finished") cannot be written back — giwt-ledger
 * entries are read-only reference.
 *
 * Mapping:
 *   LedgerRecord → receipt-compatible entry with id "GL-{index}",
 *   summary from record.msg, state from the record (v2) or the v1
 *   "observed" fallback applied by normalizeRecord.
 *
 * Best-effort by contract: a missing/corrupt ledger returns [] silently.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolveGiwtConfig } from "../util/giwt-config";

/** Ledger schema version this reader understands (v2). */
const LEDGER_SCHEMA_VERSION = 2;

/** Writer-side ledger states (v2 records only). */
type LedgerState = "in-progress" | "finished" | "postponed";

/** State as seen by the reader: writer states plus the v1 fallback. */
export type LedgerReadState = LedgerState | "observed";

/** Optional error block on v2 records. */
export interface LedgerError {
  message: string;
  code?: number;
  gates?: string[];
}

/** v2 ledger record — the reader's canonical view. No repo field (single-repo scope). */
interface LedgerRecordV2 {
  v: 2;
  ts: string;
  pid: number;
  agent: string;
  cmd: string;
  branch: string;
  msg: string;
  state: LedgerState;
  seq: number;
  error?: LedgerError;
}

/**
 * Reader view of a ledger record: v2 records keep their writer-side
 * state; v1 records are upgraded to "observed".
 */
type LedgerRecordView = Omit<LedgerRecordV2, "state"> & { state: LedgerReadState };

/**
 * Normalize a raw parsed JSONL line to the reader view: v2 records pass
 * through as-is; v1 records are upgraded (state "observed", agent
 * `pid:<pid>`, seq 0); anything else is rejected as null.
 */
function normalizeRecord(raw: unknown): LedgerRecordView | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.msg !== "string" || typeof r.ts !== "string") return null;
  if (r.v === LEDGER_SCHEMA_VERSION) {
    return raw as LedgerRecordV2;
  }
  if (r.v === 1 && typeof r.pid === "number") {
    return {
      v: 2,
      ts: r.ts,
      pid: r.pid,
      agent: `pid:${r.pid}`,
      cmd: typeof r.cmd === "string" ? r.cmd : "",
      branch: typeof r.branch === "string" ? r.branch : "",
      msg: r.msg,
      state: "observed",
      seq: 0,
    };
  }
  return null;
}

export interface GiwtLedgerEntry {
  id: string;
  table: "job";
  state: LedgerReadState;
  summary: string;
  ts: string;
  cmd: string;
  branch: string;
  pid: number;
  agent?: string;
  error?: LedgerError;
}

const GIWT_LEDGER_FILENAME = ".ledger.jsonl";

/**
 * Newest-entry cap shared by every render path: readGiwtLedger slices to it
 * and giwt-footer.ts applies the same cap to the watcher snapshot, so both
 * render an identical `…(N more)` marker for the same ledger.
 */
export const MAX_LEDGER_ENTRIES = 30;

/**
 * Read giwt ledger records from a tree dir. Returns newest-first.
 * Returns [] when the ledger is missing, empty, or corrupt.
 */
export function readGiwtLedger(
  treeDir: string,
  maxEntries: number = MAX_LEDGER_ENTRIES,
): GiwtLedgerEntry[] {
  const path = `${treeDir}/${GIWT_LEDGER_FILENAME}`;
  if (!existsSync(path)) return [];

  let lines: string[];
  try {
    lines = readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0);
  } catch {
    return [];
  }

  const records: LedgerRecordView[] = [];
  for (const line of lines.slice(-maxEntries)) {
    try {
      const normalized = normalizeRecord(JSON.parse(line));
      if (normalized) records.push(normalized);
    } catch {
      // skip corrupt line
    }
  }

  // Newest first for work discovery
  return records.reverse().map((r, i) => ({
    id: `GL-${String(i + 1).padStart(2, "0")}`,
    table: "job" as const,
    state: r.state,
    summary: r.msg,
    ts: r.ts,
    cmd: r.cmd,
    branch: r.branch,
    pid: r.pid,
    agent: r.agent,
    error: r.error,
  }));
}

/**
 * Format giwt ledger entries as receipt footer lines.
 * Returns [] when the ledger is empty.
 */
export function formatGiwtLedgerFooter(entries: GiwtLedgerEntry[]): string[] {
  if (entries.length === 0) return [];
  const lines: string[] = ["[giwt ledger]"];
  for (const e of entries.slice(0, 12)) {
    const shortTs = e.ts.slice(5, 16).replace("T", " ");
    const branch = e.branch || "-";
    lines.push(`  ${e.id} [${shortTs}] [${branch}] ${e.cmd}: ${e.summary.slice(0, 80)}`);
  }
  if (entries.length > 12) lines.push(`  …(${entries.length - 12} more)`);
  return lines;
}

/**
 * Resolve giwt ledger path from session cwd, honouring giwt.toml's
 * `paths.tree` via resolveGiwtConfig — the same resolution carryReceipt
 * reads, so the watcher can never disagree with the read path. Returns
 * undefined when the ledger file does not exist.
 */
export function resolveGiwtLedgerPath(cwd: string | undefined): string | undefined {
  const ledgerPath = resolveGiwtConfig(cwd).ledgerPath;
  return existsSync(ledgerPath) ? ledgerPath : undefined;
}
