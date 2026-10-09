// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

/**
 * Receipt document model and footer rendering — parsing lives in
 * `receipt-parse.ts`; see `receipt.ts` for the carriage overview.
 */

/** Finished jobs are carried at most this many receipts before pruning. */
export const RECEIPT_KEEP = 3;

/** Hard cap on rendered footer lines (context-budget guard). */
export const RECEIPT_MAX_LINES = 30;

/** State assumed when a job carries no `state = "…"` line. */
export const DEFAULT_STATE = "in progress";

type EntryTable = "job" | "issue";

export interface ReceiptEntry {
  table: EntryTable;
  /** Inclusive line range of the entry block (header line .. last body line). */
  start: number;
  end: number;
  /** First `key =` in the block (the id, e.g. `F-01`); undefined for empty blocks. */
  firstKey?: string;
  state?: string;
  doneAt?: number;
  /** A `# … Blocker …` comment inside the block. */
  blocker: boolean;
  /** The block contains any `key = value`-shaped line, even one this parser rejects. */
  sawKeyLine: boolean;
}

export interface ReceiptDoc {
  lines: string[];
  /** `[carriage] n` value; 0 when absent. */
  n: number;
  /** Line index of the `n =` line inside `[carriage]`, or -1 when absent. */
  nLine: number;
  /** Line index of a `[carriage]` header, or -1 when absent. */
  carriageLine: number;
  /** `session_artifacts = […]` values (`.tmp/…` paths), carried verbatim. */
  sessionArtifacts: string[];
  /** Line index of the `session_artifacts =` line, or -1 when absent. */
  artifactsLine: number;
  entries: ReceiptEntry[];
}

/** Rendered footer body: kept lines plus the count of entries the renderer cut. */
export interface FooterRender {
  /** Kept lines, `[receipt n=…]` header first. Never includes a marker line. */
  lines: string[];
  /** Entries this renderer dropped under its own cap (blocker-first policy). */
  dropped: number;
}

export interface CarryResult {
  /** Updated document text (chores applied). */
  text: string;
  /** Rendered footer to carry; the caller owns the `…(N more)` marker. */
  footer: FooterRender;
  n: number;
  /** Entries surviving this carry's chores (guards the no-churn path). */
  entryCount: number;
}

import { KEY_RE, normalizeKey, unquote } from "./receipt-parse";

export { parseReceipt } from "./receipt-parse";

export function isFinished(entry: ReceiptEntry): boolean {
  return (entry.state ?? DEFAULT_STATE).trim().toLowerCase() === "finished";
}

/** Width guard for the artifacts footer line; the count always survives. */
const ARTIFACTS_LINE_MAX = 120;

/** Render one entry as a compact footer line; null when it carries nothing. */
export function renderEntry(doc: ReceiptDoc, entry: ReceiptEntry): string | null {
  if (entry.firstKey === undefined) return null; // empty block
  const payload: string[] = [];
  for (const line of doc.lines.slice(entry.start + 1, entry.end + 1)) {
    const kv = KEY_RE.exec(line);
    if (!kv?.[1]) continue; // comments/blanks are context, not payload
    const key = normalizeKey(kv[1]);
    if (key === "state" || key === "done_at") continue; // carried via the label
    payload.push(`${key}: ${unquote(kv[2] ?? "")}`);
  }
  if (payload.length === 0) return null;
  const label =
    entry.table === "job"
      ? isFinished(entry)
        ? "job finished"
        : `job (${entry.state ?? DEFAULT_STATE})`
      : "issue";
  const flag = entry.blocker ? " [blocker]" : "";
  return `${label}${flag} ${payload.join("; ")}`;
}

/**
 * Render the one-line artifacts summary: exact count plus as many paths as
 * fit within ARTIFACTS_LINE_MAX (`, …` when the list is cut short).
 */
function renderArtifactsLine(artifacts: string[]): string {
  const head = `artifacts: ${artifacts.length} (`;
  const budget = ARTIFACTS_LINE_MAX - head.length - 2; // room for `)` and a possible `…`
  const shown: string[] = [];
  let used = 0;
  let truncated = false;
  for (const path of artifacts) {
    const cost = (shown.length > 0 ? 2 : 0) + path.length;
    if (used + cost > budget) {
      truncated = true;
      break;
    }
    shown.push(path);
    used += cost;
  }
  if (!truncated) return `${head}${shown.join(", ")})`;
  const joined = shown.join(", ");
  return `${head}${joined ? `${joined}, …` : "…"})`;
}

/** Pick which rendered entries survive the line cap: blockers first, then earliest. */
function capEntryLines(
  items: { line: string; blocker: boolean }[],
  budget: number,
): { lines: string[]; dropped: number } {
  if (items.length <= budget) return { lines: items.map((i) => i.line), dropped: 0 };
  const keep = new Set<number>();
  for (const [i, item] of items.entries()) {
    if (item.blocker && keep.size < budget) keep.add(i);
  }
  for (let i = 0; i < items.length && keep.size < budget; i++) {
    if (!items[i]?.blocker) keep.add(i);
  }
  return {
    lines: items.filter((_, i) => keep.has(i)).map((i) => i.line),
    dropped: items.length - keep.size,
  };
}

/**
 * Render the compact footer body lines. When entries alone overflow
 * RECEIPT_MAX_LINES, blocker entries are retained ahead of non-blockers and
 * the surplus is reported as `dropped` — the caller emits the single
 * `…(N more)` marker, so the count survives any further truncation upstream.
 * The artifacts line stays the lowest-priority line: it is dropped first,
 * never the jobs.
 */
export function renderFooter(doc: ReceiptDoc): FooterRender {
  const rendered: { line: string; blocker: boolean }[] = [];
  for (const entry of doc.entries) {
    const line = renderEntry(doc, entry);
    if (line !== null) rendered.push({ line, blocker: entry.blocker });
  }
  const out: string[] = [`[receipt n=${doc.n}]`];
  if (1 + rendered.length > RECEIPT_MAX_LINES) {
    // Entry lines alone overflow the cap: keep blockers ahead of non-blockers
    // and report how many entries were cut; the caller adds the marker.
    const { lines, dropped } = capEntryLines(rendered, RECEIPT_MAX_LINES - 2);
    return { lines: [...out, ...lines], dropped };
  }
  out.push(...rendered.map((r) => r.line));
  // The artifacts line is the lowest-priority footer line: keep the whole
  // footer within RECEIPT_MAX_LINES by dropping it first, never the jobs.
  if (doc.sessionArtifacts.length > 0 && out.length + 1 <= RECEIPT_MAX_LINES) {
    out.push(renderArtifactsLine(doc.sessionArtifacts));
  }
  return { lines: out, dropped: 0 };
}
