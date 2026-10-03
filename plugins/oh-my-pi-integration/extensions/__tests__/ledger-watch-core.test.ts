// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readNewRecords } from "../receipt/ledger-watch-core";

let tmpDir: string | undefined;

afterEach(() => {
  if (tmpDir !== undefined) {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
    tmpDir = undefined;
  }
});

/** Fresh ledger path in a tmp dir. */
function makeLedger(): string {
  const dir = mkdtempSync(join(tmpdir(), "omp-ledger-core-"));
  tmpDir = dir;
  const ledgerPath = join(dir, ".ledger.jsonl");
  writeFileSync(ledgerPath, "");
  return ledgerPath;
}

function v1Line(n: number): string {
  return (
    JSON.stringify({
      v: 1,
      ts: `2026-10-03T10:${String(n).padStart(2, "0")}:00Z`,
      pid: 42,
      cmd: "run",
      branch: "main",
      msg: `m${n}`,
    }) + "\n"
  );
}

describe("readNewRecords torn-tail handling", () => {
  test("torn write then prune that does not shrink below offset re-reads, no record skipped", () => {
    const ledgerPath = makeLedger();

    // Poll 1: two complete records, third record torn mid-write.
    const torn = v1Line(2).slice(0, Math.floor(v1Line(2).length / 2));
    writeFileSync(ledgerPath, v1Line(0) + v1Line(1) + torn);
    const first = readNewRecords(ledgerPath, 0);
    expect(first.records.map((r) => r.msg)).toEqual(["m0", "m1"]);
    expect(first.rewrote).toBe(false);
    expect(first.pending.length).toBeGreaterThan(0);
    expect(first.pending.toString()).toBe(torn);

    // The prune/rewrite completes record 2 while the tail is pending but
    // drops record 0 (keep-last-N), leaving the file exactly as long as
    // the consumed offset — plain size < offset detection would miss the
    // rewrite and reading from `offset` would land past m2's new position.
    const pruned = v1Line(1) + v1Line(2);
    writeFileSync(ledgerPath, pruned);
    const second = readNewRecords(ledgerPath, first.offset, first.pending);

    expect(second.rewrote).toBe(true); // held tail mismatch -> full re-read
    expect(second.records.map((r) => r.msg)).toEqual(["m1", "m2"]);
    expect(second.pending.length).toBe(0);
    expect(second.offset).toBe(pruned.length);
  });

  test("held tail continues seamlessly when the file stays append-only", () => {
    const ledgerPath = makeLedger();

    // Poll 1: record 0 complete, record 1 torn.
    const line1 = v1Line(1);
    writeFileSync(ledgerPath, v1Line(0) + line1.slice(0, 10));
    const first = readNewRecords(ledgerPath, 0);
    expect(first.records.map((r) => r.msg)).toEqual(["m0"]);
    expect(first.pending.toString()).toBe(line1.slice(0, 10));

    // Poll 2: the torn line completes (same bytes at the same offset) and
    // record 2 appends — no rewrite signal, no duplicate m1.
    writeFileSync(ledgerPath, v1Line(0) + line1 + v1Line(2));
    const second = readNewRecords(ledgerPath, first.offset, first.pending);

    expect(second.rewrote).toBe(false);
    expect(second.records.map((r) => r.msg)).toEqual(["m1", "m2"]);
    expect(second.pending.length).toBe(0);
    expect(second.offset).toBe((v1Line(0) + line1 + v1Line(2)).length);
  });

  test("no pending tail: a shrink-prune still triggers the full re-read", () => {
    const ledgerPath = makeLedger();
    writeFileSync(ledgerPath, v1Line(0) + v1Line(1));
    const first = readNewRecords(ledgerPath, 0);
    expect(first.pending.length).toBe(0);

    writeFileSync(ledgerPath, v1Line(9));
    const second = readNewRecords(ledgerPath, first.offset, first.pending);
    expect(second.rewrote).toBe(true);
    expect(second.records.map((r) => r.msg)).toEqual(["m9"]);
  });
});
