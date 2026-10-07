// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

/**
 * Receipt TOML parsing — line-preserving, tolerant. Split out of
 * `receipt-doc.ts`; see that file for the doc model and footer rendering.
 */

import type { ReceiptDoc, ReceiptEntry } from "./receipt-doc";

type EntryTable = "job" | "issue";

const HEADER_RE = /^\s*\[\[(job|issue)\]\]\s*$/;
const CARRIAGE_RE = /^\s*\[carriage\]\s*$/;
const OTHER_TABLE_RE = /^\s*\[[^[]/;
/** One TOML key segment: bare (`F-01`) or basic-string quoted (`"F-02"`). */
const KEY_SEGMENT_SRC = '(?:[A-Za-z0-9_-]+|"(?:[^"\\\\]|\\\\.)*")';
/** A `key = value` line: dotted key paths (quoted segments allowed), anchored. */
export const KEY_RE = new RegExp(
  `^\\s*(${KEY_SEGMENT_SRC}(?:\\s*\\.\\s*${KEY_SEGMENT_SRC})*)\\s*=\\s*(.*?)\\s*$`,
);
/** Individual segments of a parsed key path (used to unquote each dotted part). */
const KEY_SEGMENT_RE = new RegExp(KEY_SEGMENT_SRC, "g");
/** A line that looks like `key = value` even when KEY_RE rejects its key syntax. */
const KEYISH_LINE_RE = /^\s*[^#[\]]+?=/;
const BASIC_STRING_RE = /^"((?:[^"\\]|\\.)*)"\s*$/;

function isEntryTable(value: string | undefined): value is EntryTable {
  return value === "job" || value === "issue";
}

/** Strip one layer of TOML basic-string quoting; other values pass through. */
export function unquote(raw: string): string {
  const m = BASIC_STRING_RE.exec(raw);
  if (!m?.[1]) return raw;
  return m[1].replace(/\\(.)/g, "$1");
}

/** Normalize a parsed key path: unquote every dotted segment (`"F-02"` → `F-02`). */
export function normalizeKey(raw: string): string {
  KEY_SEGMENT_RE.lastIndex = 0;
  return [...raw.matchAll(KEY_SEGMENT_RE)].map((m) => unquote(m[0])).join(".");
}

/** Matches one TOML basic string inside an array value (tolerant). */
const ARRAY_STRING_RE = /"((?:[^"\\]|\\.)*)"/g;

/** Tolerantly parse a TOML string-array value (`[".tmp/a", …]`); malformed → []. */
function parseArtifactArray(raw: string): string[] {
  if (!raw.trim().startsWith("[")) return [];
  const out: string[] = [];
  for (const match of raw.matchAll(ARRAY_STRING_RE)) {
    const inner = match[1];
    if (inner === undefined) continue;
    out.push(inner.replace(/\\(.)/g, "$1"));
  }
  return out;
}

/** Record a `session_artifacts = […]` line onto the doc (carriage-level metadata). */
function applyArtifactsLine(doc: ReceiptDoc, rawValue: string, index: number): void {
  doc.sessionArtifacts = parseArtifactArray(rawValue);
  doc.artifactsLine = index;
}

/** Classify one `key = value` body line against the entry/carriage state. */
function applyKeyLine(
  doc: ReceiptDoc,
  current: ReceiptEntry | null,
  inCarriage: boolean,
  line: string,
  index: number,
): void {
  const kv = KEY_RE.exec(line);
  if (!kv?.[1]) return;
  const key = normalizeKey(kv[1]);
  const rawValue = kv[2] ?? "";
  if (inCarriage) {
    if (key === "n" && /^\d+$/.test(rawValue)) {
      doc.n = Number(rawValue);
      doc.nLine = index;
    } else if (key === "session_artifacts") {
      applyArtifactsLine(doc, rawValue, index);
    }
    return;
  }
  if (!current) {
    // Outside every [[job]]/[[issue]] block: `session_artifacts` is doc-owned
    // metadata (like `n`), never entry payload.
    if (key === "session_artifacts") applyArtifactsLine(doc, rawValue, index);
    return;
  }
  if (current.firstKey === undefined) current.firstKey = key;
  if (key === "state") current.state = unquote(rawValue);
  else if (key === "done_at" && /^\d+$/.test(rawValue)) current.doneAt = Number(rawValue);
}

/** Matches a `# … Blocker …` comment line (case-insensitive). */
const BLOCKER_LINE_RE = /(^|\s)#\s*blocker\b/i;

/** Record body-line signals onto the current entry: blocker flag, block extent, key-line presence. */
function applyBodyLine(current: ReceiptEntry | null, line: string, index: number): void {
  if (!current) return;
  if (BLOCKER_LINE_RE.test(line)) current.blocker = true;
  if (line.trim() !== "") current.end = index;
  if (KEYISH_LINE_RE.test(line)) current.sawKeyLine = true;
}

/** Parse receipt TOML text into a line-preserving doc model. Malformed input is tolerated. */
export function parseReceipt(text: string): ReceiptDoc {
  const lines = text.split("\n");
  const doc: ReceiptDoc = {
    lines,
    n: 0,
    nLine: -1,
    carriageLine: -1,
    sessionArtifacts: [],
    artifactsLine: -1,
    entries: [],
  };
  let current: ReceiptEntry | null = null;
  let inCarriage = false;

  for (const [index, line] of lines.entries()) {
    const header = HEADER_RE.exec(line);
    if (header && isEntryTable(header[1])) {
      current = { table: header[1], start: index, end: index, blocker: false, sawKeyLine: false };
      doc.entries.push(current);
      inCarriage = false;
      continue;
    }
    if (CARRIAGE_RE.test(line)) {
      inCarriage = true;
      doc.carriageLine = index;
      current = null;
      continue;
    }
    if (OTHER_TABLE_RE.test(line)) {
      // Any other `[table]` ends the current block without opening an entry.
      inCarriage = false;
      current = null;
      continue;
    }
    applyBodyLine(current, line, index);
    applyKeyLine(doc, current, inCarriage, line, index);
  }
  return doc;
}
