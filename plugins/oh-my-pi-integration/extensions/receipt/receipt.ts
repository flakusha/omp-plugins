/**
 * Receipt carriage — carry `<project>/.omp/receipt.toml` into the agent loop.
 *
 * The receipt is a small TOML job ledger the agent maintains across turns:
 *
 *   [[job]]
 *   F-01 = "feature `make the cicd happy` is finished"
 *   [[job]]
 *   F-02 = "improve database performance"
 *   state = "in progress"
 *   [[issue]]
 *   tooling = "failed to access `.tmp/report.json`"
 *
 * No strict spec: tables are `[[job]]` / `[[issue]]` (plus plugin-managed
 * `[carriage]`), each entry's first key is its id, `state` is recognized,
 * and everything else (comments, unknown keys) is preserved verbatim.
 *
 * Every carry ("receipt"):
 *   1. bumps `[carriage] n`,
 *   2. stamps finished jobs with `done_at = <n>` on their first finished carry,
 *   3. prunes finished jobs once `n - done_at >= RECEIPT_KEEP`,
 *   4. prunes empty entries (comment-only `[[table]]` blocks).
 *
 * Chores are line-oriented (not a re-serialize) so human comments survive.
 * Everything is fail-open: any parse or IO problem means no footer and no
 * write — the agent loop is never blocked by the ledger.
 */

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CustomMessagePayload } from "@oh-my-pi/pi-coding-agent";
import { resolveGiwtConfig } from "../util/giwt-config";
import {
  formatGiwtLedgerFooter,
  type GiwtLedgerEntry,
  MAX_LEDGER_ENTRIES,
  readGiwtLedger,
} from "./giwt-bridge";
import { activeLedgerWatcher, type LedgerWatchRecord } from "./ledger-watch";
import { atomicWrite, carry } from "./receipt-carry";
import { type CarryResult, RECEIPT_KEEP, RECEIPT_MAX_LINES } from "./receipt-doc";

export { atomicWrite, carry, setEntryState } from "./receipt-carry";
export type { CarryResult, ReceiptDoc, ReceiptEntry } from "./receipt-doc";
export {
  DEFAULT_STATE,
  parseReceipt,
  RECEIPT_KEEP,
  RECEIPT_MAX_LINES,
  renderFooter,
} from "./receipt-doc";

/** Skip both the TOML read/carry/parse path and the footer build when nothing applies. */
/**
 * Cross-process lock for the receipt read-modify-write cycle.
 *
 * Every concurrent `carryReceipt` reads the TOML, computes chores in memory,
 * and writes the whole document back; without mutual exclusion two carriers
 * read the same base and the loser's write reverts the winner's counter bump,
 * `done_at` stamp, or prune. Mirrors giwt's `withLedgerLock`: `mkdir` is
 * atomic so one holder wins and the rest poll with jittered sleeps; a
 * SIGKILLed holder degrades to a bounded-wait fallback where the waiter
 * proceeds unguarded rather than wedge the receipt. Any lock-mechanism
 * failure runs the callback directly — the receipt must never fail a carry.
 */
const LOCK_DIRNAME = ".receipt.lock";

/** Total wait before a waiter proceeds unguarded (stale-holder fallback). */
const LOCK_WAIT_MS = 2_000;

/** Poll cadence bounds (ms); jitter de-phases concurrent waiters. */
const POLL_MIN_MS = 5;
const POLL_MAX_MS = 25;

/** Run `fn` while holding the receipt.toml's lock. Best-effort, never throws on lock trouble. */
function withReceiptLock<T>(tomlPath: string, fn: () => T): T {
  const lockPath = join(dirname(tomlPath), LOCK_DIRNAME);
  try {
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        mkdirSync(lockPath);
        break; // holder
      } catch {
        // EEXIST or hostile dir: held by another carrier (or unusable).
      }
      if (Date.now() >= deadline) return fn(); // stale holder: proceed
      Bun.sleepSync(POLL_MIN_MS + Math.floor(Math.random() * (POLL_MAX_MS - POLL_MIN_MS)));
    }
    try {
      return fn();
    } finally {
      rmSync(lockPath, { recursive: true, force: true });
    }
  } catch {
    // Lock mechanism itself failed: best-effort receipt, run unguarded.
    return fn();
  }
}

function readAndCarryToml(tomlPath: string, tmpWrites?: string[]): string[] {
  if (!existsSync(tomlPath)) return [];
  return withReceiptLock(tomlPath, () => {
    let text: string;
    try {
      text = readFileSync(tomlPath, "utf8");
    } catch {
      return [];
    }
    let result: CarryResult;
    try {
      result = carry(text, RECEIPT_KEEP, tmpWrites);
    } catch {
      return []; // malformed beyond tolerance: fail open, never write
    }
    // No surviving TOML entries: no carry, no churn. Entry-based (not
    // footer-based) so entries whose key syntax the parser cannot render are
    // still counted — their carry stays observable instead of masked.
    // giwt ledger is checked below regardless.
    if (result.entryCount === 0) return [];
    try {
      atomicWrite(tomlPath, result.text);
    } catch {
      /* read-only receipt: still carry the footer this turn */
    }
    return result.footer;
  });
}

/** Section header lines (`[receipt n=…]`, `[giwt ledger]`) — always kept. */
const FOOTER_HEADER_RE = /^\[(receipt n=|giwt ledger)/;

/** Truncation marker lines (`…(N more)`) — droppable, never counted as entries. */
const FOOTER_MARKER_RE = /^\s*…\(/;

/** Select which combined lines survive the shared budget: headers always, blockers next, then earliest. */
function selectBudgetedLines(combined: string[]): { kept: string[]; droppedEntries: number } {
  const budget = RECEIPT_MAX_LINES - 1; // reserve the marker line
  const keep = new Set<number>();
  for (const [i, line] of combined.entries()) {
    if (FOOTER_HEADER_RE.test(line)) keep.add(i);
  }
  for (const [i, line] of combined.entries()) {
    if (line.includes("[blocker]") && keep.size < budget) keep.add(i);
  }
  for (let i = 0; i < combined.length && keep.size < budget; i++) {
    if (!keep.has(i) && !FOOTER_MARKER_RE.test(combined[i] ?? "")) keep.add(i);
  }
  const kept: string[] = [];
  let droppedEntries = 0;
  for (const [i, line] of combined.entries()) {
    if (keep.has(i)) kept.push(line);
    else if (!FOOTER_MARKER_RE.test(line)) droppedEntries += 1;
  }
  return { kept, droppedEntries };
}

/**
 * Join the combined footer under the shared RECEIPT_MAX_LINES budget. This is
 * where TOML entry lines and giwt activity lines compete for ONE accounted
 * budget: headers always survive, blocker-flagged lines are retained ahead of
 * non-blocker lines when lines must drop, and a final `…(N more)` marker
 * states exactly how many entries were cut (mirroring giwt-bridge.ts).
 */
function joinFooterLines(tomlFooter: string[], giwtFooter: string[]): string {
  const combined = [...tomlFooter, ...giwtFooter];
  if (combined.length <= RECEIPT_MAX_LINES) return combined.join("\n");
  const { kept, droppedEntries } = selectBudgetedLines(combined);
  return [...kept, `…(${droppedEntries} more)`].join("\n");
}

/** Build the human-readable "sources" label (e.g. `.omp/receipt.toml + .ledger.jsonl`). */
function buildSourcesLabel(
  tomlPath: string,
  cwd: string,
  tomlFooterLen: number,
  giwtFooterLen: number,
): string {
  const parts: string[] = [];
  if (tomlFooterLen > 0) {
    const label = tomlPath.startsWith(`${cwd}/`) ? tomlPath.slice(cwd.length + 1) : tomlPath;
    parts.push(label);
  }
  if (giwtFooterLen > 0) parts.push(".ledger.jsonl");
  return parts.join(" + ");
}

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
function readGiwtFooter(treeDir: string, available: boolean): string[] {
  if (!available) return [];
  // Prefer the live watcher's cached snapshot (no per-turn re-read); fall
  // back to the one-shot file read when no watcher is installed.
  const snapshot = activeLedgerWatcher()?.snapshot();
  const entries =
    snapshot !== undefined ? mapWatchRecordsToEntries(snapshot) : readGiwtLedger(treeDir);
  return formatGiwtLedgerFooter(entries);
}

/**
 * Carry the project receipt: read the resolved receipt.toml (omp dir from
 * giwt config, default `<cwd>/.omp`), apply chores, write back atomically,
 * and return the footer message injection for `before_agent_start`. Also
 * reads giwt's `.ledger.jsonl` and appends recent agent activity as a
 * secondary section in the footer. `tmpWrites` (drained from the in-process
 * `.tmp` write tracker) rewrite the `session_artifacts` line. Fail-open:
 * any problem → undefined, file untouched (or footer-only when only the
 * write failed).
 */
export async function carryReceipt(
  cwd: string | undefined,
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
  tmpWrites?: string[],
): Promise<{ message: CustomMessagePayload } | undefined> {
  if (!cwd || env.PI_RECEIPT_DISABLE === "1") return undefined;

  const giwtConfig = resolveGiwtConfig(cwd);
  // ── TOML receipt (job ledger with state) ──────────────────────────
  const tomlFooter = readAndCarryToml(giwtConfig.receiptPath, tmpWrites);

  // ── giwt ledger (append-only agent activity, read-only) ──────────
  const giwtFooter = readGiwtFooter(giwtConfig.treeDir, giwtConfig.available);

  // ── Combine: TOML jobs first, giwt activity second ────────────────
  const combinedFooter = [...tomlFooter, ...giwtFooter];
  if (combinedFooter.length === 0) return undefined; // nothing to carry

  const footer = joinFooterLines(tomlFooter, giwtFooter);
  const sources = buildSourcesLabel(
    giwtConfig.receiptPath,
    cwd,
    tomlFooter.length,
    giwtFooter.length,
  );

  return {
    message: {
      customType: "omp-receipt",
      content:
        `Job receipt (carried from ${sources || "no source"}; update states as work ` +
        `progresses — finished jobs are pruned after ${RECEIPT_KEEP} receipts):\n${footer}`,
      display: false,
      attribution: "agent",
    },
  };
}
