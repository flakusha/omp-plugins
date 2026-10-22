// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

/**
 * Ledger watch core — pure record/line machinery for reading giwt's
 * `.ledger.jsonl` incrementally. Split from ledger-watch.ts (size gate);
 * the watcher/orchestration module owns watching, debouncing, and polling.
 *
 * Phase 0 (reader-first): writers still emit v1 records; reads normalize
 * every record to a v2 view (v1 → state "observed", agent `pid:<pid>`,
 * seq 0) so later writer cutover needs no change here. Byte offsets drive
 * incremental reads — only complete lines are consumed, and the held
 * partial tail is returned as `pending` for the caller to pass back on
 * the next read. Verifying those bytes at the same offset detects a
 * prune/rewrite that landed while a torn final line was pending (even one
 * that does not shrink the file); size < offset and stat/read failures
 * also reset to a full re-read.
 */

import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";

/**
 * Local structural view of a ledger record — v2 normalized. v1 lines are
 * lifted into this shape on parse; unknown lines are skipped. Deliberately
 * not imported from giwt-bridge to keep the reader schema-local.
 */
export interface LedgerWatchRecord {
  v: 2;
  ts: string;
  pid: number;
  cmd: string;
  branch: string;
  msg: string;
  agent: string;
  state: "in-progress" | "finished" | "postponed" | "observed";
  seq: number;
  error?: { message: string; code?: string; gates?: string[] };
}

/** Outcome of one incremental read from a byte offset. */
export interface LedgerReadResult {
  records: LedgerWatchRecord[];
  /** New byte offset (start of the first incomplete trailing line). */
  offset: number;
  /** File was rewritten/pruned (or unreadable): caller should replace its cache. */
  rewrote: boolean;
  /** File vanished entirely: caller should drop its cache. */
  vanished: boolean;
  /** Unconsumed bytes after the last newline; pass back as `pendingTail`. */
  pending: Buffer;
}

/** Populate `rec.error` from a v2 record's error object, if well-formed. */
function applyRecordError(rec: LedgerWatchRecord, raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const e = raw as Record<string, unknown>;
  if (typeof e.message !== "string") return;
  rec.error = {
    message: e.message,
    ...(typeof e.code === "string" ? { code: e.code } : {}),
    ...(Array.isArray(e.gates)
      ? { gates: e.gates.filter((g): g is string => typeof g === "string") }
      : {}),
  };
}

/** Normalize a v2 line; the caller has already checked msg/ts. */
function normalizeV2(r: Record<string, unknown>): LedgerWatchRecord | null {
  if (typeof r.agent !== "string" || typeof r.state !== "string" || typeof r.seq !== "number") {
    return null;
  }
  const rec: LedgerWatchRecord = {
    v: 2,
    ts: r.ts as string,
    pid: typeof r.pid === "number" ? r.pid : 0,
    cmd: typeof r.cmd === "string" ? r.cmd : "",
    branch: typeof r.branch === "string" ? r.branch : "",
    msg: r.msg as string,
    agent: r.agent,
    state: r.state as LedgerWatchRecord["state"],
    seq: r.seq,
  };
  applyRecordError(rec, r.error);
  return rec;
}

/** Normalize a v1 line; the caller has already checked msg/ts. */
function normalizeV1(r: Record<string, unknown>, pid: number): LedgerWatchRecord {
  return {
    v: 2,
    ts: r.ts as string,
    pid,
    cmd: typeof r.cmd === "string" ? r.cmd : "",
    branch: typeof r.branch === "string" ? r.branch : "",
    msg: r.msg as string,
    agent: `pid:${pid}`,
    state: "observed",
    seq: 0,
  };
}

/** Normalize one parsed JSON line to the v2 view; null when unrecognizable. */
export function normalizeRecord(parsed: unknown): LedgerWatchRecord | null {
  if (!parsed || typeof parsed !== "object") return null;
  const r = parsed as Record<string, unknown>;
  if (typeof r.msg !== "string" || typeof r.ts !== "string") return null;
  if (r.v === 2) return normalizeV2(r);
  if (r.v === 1 && typeof r.pid === "number") return normalizeV1(r, r.pid);
  return null;
}

/**
 * Parse the complete lines of `buf`. Returns the parsed records plus the
 * byte length consumed — the first incomplete trailing line is excluded so
 * callers can resume reading at the new offset once it completes. Complete
 * but unparseable lines are skipped (offset still advances past them).
 */
export function parseCompleteLines(buf: Buffer): {
  records: LedgerWatchRecord[];
  consumed: number;
} {
  // Byte-safe cut: only consume up to (and including) the last newline.
  const lastNewline = buf.lastIndexOf(0x0a);
  if (lastNewline < 0) return { records: [], consumed: 0 };
  const text = buf.subarray(0, lastNewline + 1).toString("utf8");
  const records: LedgerWatchRecord[] = [];
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const rec = normalizeRecord(JSON.parse(line));
      if (rec) records.push(rec);
    } catch {
      // skip corrupt line
    }
  }
  return { records, consumed: lastNewline + 1 };
}

/** Read up to EOF starting at byte `start` of `path`. */
export function readRange(path: string, start: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const len = Math.max(0, fstatSync(fd).size - start);
    const out = Buffer.alloc(len);
    if (len > 0) readSync(fd, out, 0, len, start);
    return out;
  } finally {
    closeSync(fd);
  }
}

/**
 * Incremental read from `offset`: returns the newly appended records, the
 * advanced offset, the held partial tail, and rewrite/vanish signals so
 * callers can fix caches. `pendingTail` is the `pending` Buffer from the
 * previous call: when non-empty, the file at `offset` must still begin
 * with those bytes, or the file was pruned/rewritten while a torn final
 * line was pending and a full re-read resolves it instead of skipping it.
 */
export function readNewRecords(
  path: string,
  offset: number,
  pendingTail?: Buffer,
): LedgerReadResult {
  let buf: Buffer;
  let rewrote = false;
  try {
    if (statSync(path).size < offset) {
      offset = 0; // rewritten/pruned
      rewrote = true;
    }
    buf = readRange(path, offset);
    if (
      !rewrote &&
      pendingTail !== undefined &&
      pendingTail.length > 0 &&
      !buf.subarray(0, pendingTail.length).equals(pendingTail)
    ) {
      // The held tail is gone from `offset`: the file was pruned/rewritten
      // while the torn line it starts was pending. Re-read everything so
      // the record that tail resolves into is not skipped.
      offset = 0;
      rewrote = true;
      buf = readRange(path, 0);
    }
  } catch {
    // Missing or unreadable: treat as rewrite so a recreated file re-reads.
    offset = 0;
    rewrote = true;
    try {
      buf = readRange(path, 0);
    } catch {
      // File gone entirely.
      return { records: [], offset, rewrote, vanished: true, pending: Buffer.alloc(0) };
    }
  }
  const { records, consumed } = parseCompleteLines(buf);
  return {
    records,
    offset: offset + consumed,
    rewrote,
    vanished: false,
    pending: buf.subarray(consumed),
  };
}
