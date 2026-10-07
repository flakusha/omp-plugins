// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

/**
 * Ledger watcher — stream giwt's `.ledger.jsonl` changes incrementally.
 *
 * stdlib-only: `fs.watch` on the directory containing each ledger file,
 * filtered by filename (dir watches survive the delete/rename phases of
 * atomic rewrites that file watches miss). A per-path byte offset plus
 * held partial tail (driven by the pure reader in ledger-watch-core.ts)
 * makes reads incremental;
 * a trailing debounce coalesces write bursts into one callback batch per
 * path. When `fs.watch` cannot be armed (throw or "error" event, e.g.
 * ENOSPC), delivery falls back to a `setInterval` poll that keeps the same
 * offset reader and re-arms the watch once a poll succeeds. Best-effort
 * by construction.
 */

import { type FSWatcher, statSync, watch } from "node:fs";
import { dirname } from "node:path";
import { MAX_LEDGER_ENTRIES, resolveGiwtLedgerPath } from "./giwt-bridge";
import { type LedgerWatchRecord, readNewRecords } from "./ledger-watch-core";

export type { LedgerWatchRecord } from "./ledger-watch-core";

/** Ledger filename (single, giwt-owned). */
const LEDGER_FILENAME = ".ledger.jsonl";

/** Watcher handle. All methods safe to call from any state. */
export interface LedgerWatcher {
  start(): void;
  stop(): void;
  onChange(cb: (batch: LedgerWatchRecord[], repo: string) => void): () => void;
  snapshot(): LedgerWatchRecord[];
  /** Ledger paths being watched (same order as construction). */
  readonly paths: readonly string[];
}

export interface LedgerWatchOptions {
  /** Trailing debounce window (ms) that coalesces write bursts into one batch. */
  debounceMs?: number;
  /** Fallback poll interval (ms) when fs.watch is unavailable. */
  pollMs?: number;
}

/** Per-ledger-file tracking: offset, cached records, live watch/poll. */
interface PathState {
  path: string;
  dir: string;
  offset: number;
  /** Unconsumed partial last line (ledger-watch-core `pending`). */
  pending: Buffer;
  records: LedgerWatchRecord[]; // append order
  watcher: FSWatcher | undefined;
  poller: NodeJS.Timeout | undefined;
}

/** Injectable fs.watch seam for tests only (see __setWatchFnForTests). */
type WatchFn = typeof watch;
let watchFn: WatchFn = watch;

/** Test-only injection point for a failing fs.watch. Not for production use. */
export function __setWatchFnForTests(fn: WatchFn): void {
  watchFn = fn;
}

/**
 * Create a ledger watcher over one or more `.ledger.jsonl` paths.
 * Reading starts at `start()`; existing file contents are cached as the
 * initial snapshot (no callback fires for them).
 */
export function createLedgerWatcher(
  ledgerPaths: string[],
  opts?: LedgerWatchOptions,
): LedgerWatcher {
  const debounceMs = opts?.debounceMs ?? 150;
  const pollMs = opts?.pollMs ?? 2000;

  const states: PathState[] = ledgerPaths.map((p) => ({
    path: p,
    dir: dirname(p),
    offset: 0,
    pending: Buffer.alloc(0),
    records: [],
    watcher: undefined,
    poller: undefined,
  }));

  const callbacks = new Set<(batch: LedgerWatchRecord[], repo: string) => void>();
  let running = false;
  let debounceTimer: NodeJS.Timeout | undefined;
  const dirty = new Set<PathState>();

  /** Incremental read for one path; returns newly appended records. */
  function readNew(state: PathState): LedgerWatchRecord[] {
    const res = readNewRecords(state.path, state.offset, state.pending);
    state.offset = res.offset;
    state.pending = res.pending;
    if (res.vanished)
      state.records = []; // file gone: drop the stale cache
    else if (res.rewrote)
      state.records = res.records; // snapshot mirrors the new file
    else if (res.records.length > 0) state.records.push(...res.records);
    // Bound the cache: keep only the newest MAX_LEDGER_ENTRIES so a long
    // session cannot grow memory without limit.
    if (state.records.length > MAX_LEDGER_ENTRIES)
      state.records = state.records.slice(-MAX_LEDGER_ENTRIES);
    return res.records;
  }

  /** Debounce flush: one callback batch per dirty path per burst. */
  function flush(): void {
    debounceTimer = undefined;
    if (!running) return;
    for (const state of dirty) {
      const fresh = readNew(state);
      if (fresh.length > 0) {
        for (const cb of callbacks) cb(fresh, state.dir);
      }
    }
    dirty.clear();
  }

  function schedule(state: PathState): void {
    dirty.add(state);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flush, debounceMs);
  }

  function armWatch(state: PathState): boolean {
    try {
      const w = watchFn(state.dir, { recursive: false }, (_eventType, filename) => {
        if (String(filename ?? "") !== LEDGER_FILENAME) return;
        schedule(state);
      });
      w.on("error", () => fallbackToPolling(state));
      state.watcher = w;
      return true;
    } catch {
      return false;
    }
  }

  /** fs.watch failed (arm throw or error event): poll, re-arm when healthy. */
  function fallbackToPolling(state: PathState): void {
    if (state.watcher !== undefined) {
      try {
        state.watcher.close();
      } catch {
        /* already closed */
      }
      state.watcher = undefined;
    }
    if (!running || state.poller !== undefined) return;
    state.poller = setInterval(() => {
      if (!running) return;
      let statOk = false;
      try {
        statSync(state.path);
        statOk = true;
      } catch {
        /* still gone */
      }
      schedule(state); // poll delivers through the same debounced flush
      if (statOk && armWatch(state) && state.poller !== undefined) {
        clearInterval(state.poller);
        state.poller = undefined;
      }
    }, pollMs);
  }

  return {
    paths: ledgerPaths.slice(),
    start(): void {
      if (running) return; // second start while running: no-op
      running = true;
      for (const state of states) {
        // Cache existing contents fully; no callbacks for the initial read.
        readNew(state);
        if (!armWatch(state)) fallbackToPolling(state);
      }
    },

    stop(): void {
      running = false;
      clearTimeout(debounceTimer);
      dirty.clear();
      for (const state of states) {
        if (state.watcher !== undefined) {
          try {
            state.watcher.close();
          } catch {
            /* already closed */
          }
          state.watcher = undefined;
        }
        if (state.poller !== undefined) {
          clearInterval(state.poller);
          state.poller = undefined;
        }
      }
    },

    onChange(cb: (batch: LedgerWatchRecord[], repo: string) => void): () => void {
      callbacks.add(cb);
      return () => {
        callbacks.delete(cb);
      };
    },

    snapshot(): LedgerWatchRecord[] {
      // Newest-first, matching readGiwtLedger's ordering contract.
      const all: LedgerWatchRecord[] = [];
      for (const state of states) all.push(...state.records.slice().reverse());
      return all;
    },
  };
}

// ---- module-level default watcher ------------------------------------------

let defaultWatcher: LedgerWatcher | undefined;

/**
 * Install the process-wide ledger watcher from session cwd. Resolves the
 * ledger path via the giwt bridge; returns undefined (and installs nothing)
 * when giwt is not configured. Repeated calls return the existing watcher.
 */
export function installDefaultLedgerWatcher(cwd: string | undefined): LedgerWatcher | undefined {
  const ledgerPath = resolveGiwtLedgerPath(cwd);
  if (ledgerPath === undefined) return undefined;
  if (defaultWatcher !== undefined) return defaultWatcher;
  defaultWatcher = createLedgerWatcher([ledgerPath]);
  defaultWatcher.start();
  return defaultWatcher;
}

/** The installed process-wide watcher, if any. */
export function activeLedgerWatcher(): LedgerWatcher | undefined {
  return defaultWatcher;
}

/** Stop and drop the process-wide watcher (session end, tests). */
export function stopDefaultLedgerWatcher(): void {
  defaultWatcher?.stop();
  defaultWatcher = undefined;
}
