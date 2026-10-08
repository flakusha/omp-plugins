// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

/**
 * Combined-footer budget assembly — split from `receipt.ts` (receipt-parse /
 * giwt-footer precedent). This is where TOML entry lines and giwt activity
 * lines compete for ONE accounted RECEIPT_MAX_LINES budget, with a final
 * `…(N more)` marker that counts every invisible entry: render-level drops,
 * join-level drops, and folded nested markers alike.
 */

import { type FooterRender, RECEIPT_MAX_LINES } from "./receipt-doc";

/** Section header lines (`[receipt n=…]`, `[giwt ledger]`) — droppable when orphaned. */
const FOOTER_HEADER_RE = /^\[(receipt n=|giwt ledger)/;

/** Truncation marker lines (`…(N more)`) — droppable, never counted as entries. */
const FOOTER_MARKER_RE = /^\s*…\(/;

/** Invisible entries named by a dropped truncation marker (`…(N more)`). */
function markerCount(line: string): number {
  return Number(/…\((\d+) more\)/.exec(line)?.[1] ?? 0);
}

/** Any entry line (non-header, non-marker) of `combined[lo..hi)` that survived. */
function hasKeptEntry(combined: string[], keep: Set<number>, lo: number, hi: number): boolean {
  for (let j = lo; j < hi; j++) {
    const line = combined[j] ?? "";
    if (FOOTER_HEADER_RE.test(line) || FOOTER_MARKER_RE.test(line)) continue;
    if (keep.has(j)) return true;
  }
  return false;
}

/** Unkeep section headers whose whole section was cut — no stranded headers. */
function dropOrphanedHeaders(combined: string[], keep: Set<number>): void {
  const giwtStart = combined.indexOf("[giwt ledger]");
  for (const [i, line] of combined.entries()) {
    if (!keep.has(i) || !FOOTER_HEADER_RE.test(line)) continue;
    const isGiwt = line === "[giwt ledger]";
    const lo = i + 1;
    const hi = isGiwt || giwtStart === -1 ? combined.length : giwtStart;
    if (!hasKeptEntry(combined, keep, lo, hi)) keep.delete(i);
  }
}

/** Budgeted keep-set: section headers, then blockers, then earliest entries. */
function fillKeep(combined: string[], budget: number): Set<number> {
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
  return keep;
}

/** Kept lines plus the number of entries cut (headers and nested markers accounted). */
function collectKept(
  combined: string[],
  keep: Set<number>,
): { kept: string[]; droppedEntries: number } {
  const kept: string[] = [];
  let droppedEntries = 0;
  for (const [i, line] of combined.entries()) {
    if (keep.has(i)) {
      kept.push(line);
    } else if (!FOOTER_HEADER_RE.test(line)) {
      // Headers are not entries; dropped nested markers fold their counts in.
      droppedEntries += FOOTER_MARKER_RE.test(line) ? markerCount(line) : 1;
    }
  }
  return { kept, droppedEntries };
}

/**
 * Select which combined lines survive the shared budget: blockers first, then
 * earliest. A section header survives only while at least one entry line of
 * its section survives, so `[giwt ledger]` can never strand headerless, nor
 * spend budget when all of its entries are dropped. Dropped nested markers
 * fold their counts into the returned total, keeping one authoritative
 * `…(N more)` at the end of the joined footer.
 */
export function selectBudgetedLines(combined: string[]): {
  kept: string[];
  droppedEntries: number;
} {
  const budget = RECEIPT_MAX_LINES - 1; // reserve the marker line
  const keep = fillKeep(combined, budget);
  dropOrphanedHeaders(combined, keep);
  return collectKept(combined, keep);
}

/**
 * Join the rendered TOML footer and the giwt ledger footer under the shared
 * budget (see module doc). When nothing must drop, the lines join verbatim;
 * otherwise the final marker counts render drops plus join drops.
 */
export function joinFooterLines(tomlFooter: FooterRender, giwtFooter: string[]): string {
  const combined = [...tomlFooter.lines, ...giwtFooter];
  if (tomlFooter.dropped === 0 && combined.length <= RECEIPT_MAX_LINES) {
    return combined.join("\n");
  }
  const { kept, droppedEntries } = selectBudgetedLines(combined);
  const dropped = tomlFooter.dropped + droppedEntries;
  return dropped > 0 ? [...kept, `…(${dropped} more)`].join("\n") : kept.join("\n");
}
