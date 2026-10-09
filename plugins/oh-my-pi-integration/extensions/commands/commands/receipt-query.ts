/**
 * `/receipt query <filter>` — pure filter grammar over the parsed receipt
 * rows (receipt-parse.ts): tokenizing the filter string, matching entries,
 * and rendering the result lines. No fs and no command plumbing — receipt-cmd
 * reads the ledger and notifies; this module stays unit-testable on fixture
 * TOML alone. Scope: receipt.toml entries only, never .ledger.jsonl rows.
 */

import {
  DEFAULT_STATE,
  RECEIPT_MAX_LINES,
  type ReceiptDoc,
  type ReceiptEntry,
  renderEntry,
} from "../../receipt/receipt-doc";

/** One resolved query filter; every term must match (AND). */
export type QueryTerm =
  | { kind: "open" }
  | { kind: "state"; state: string }
  | { kind: "blocker" }
  | { kind: "keyPrefix"; prefix: string }
  | { kind: "doneAt"; present?: boolean; min?: number; max?: number }
  | { kind: "text"; needle: string };

export interface ReceiptQuery {
  terms: QueryTerm[];
  /** `--last <n>`: show only the last n matches, in document order. */
  last?: number;
}

export type QueryParse = { query: ReceiptQuery } | { error: string };

/** Filter-key vocabulary for `/receipt query` tab completion. */
export const QUERY_TOKENS = [
  "open",
  "done",
  "finished",
  "postponed",
  "blocker",
  "state:",
  "done_at:",
  "key:",
  "id:",
  "--last",
];

/** Value completions offered after the `state:` prefix. */
const STATE_VALUE_TOKENS = [
  "state:open",
  "state:done",
  "state:finished",
  "state:postponed",
  "state:in-progress",
];

/** Bare keywords → structured terms (everything else is free text). */
const STATE_WORDS: Record<string, QueryTerm> = {
  open: { kind: "open" },
  done: { kind: "state", state: "finished" },
  finished: { kind: "state", state: "finished" },
  postponed: { kind: "state", state: "postponed" },
  blocker: { kind: "blocker" },
};

/** The `/receipt` usage: both subcommands plus the query filter grammar. */
export const RECEIPT_USAGE = `usage: /receipt [done <id>]
       /receipt query <filter>... [--last <n>]
  query filters (all must match):
    open | done | finished | postponed    state keywords (open = active, excludes finished and postponed)
    blocker                               entries flagged '# Blocker'
    state:<name>                          exact state; - or _ means a space (state:in-progress)
    done_at:present|missing|<n>|<a>..<b>  done_at set/absent, exact receipt n, or inclusive range
    key:<prefix> | id:<prefix>            entry-id prefix, case-insensitive
    <text>                                free text over the entry's lines (values, keys, comments)
  --last <n> shows only the last n matches; output caps at ${RECEIPT_MAX_LINES} lines`;

/** Lowercase + hyphen/underscore → space, so `state:in-progress` matches "in progress". */
function normalizeStateValue(value: string): string {
  return value.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

/** `done_at:` value → term; a string back is the parse error. */
function parseDoneAt(value: string): QueryTerm | string {
  const v = value.toLowerCase();
  if (v === "present") return { kind: "doneAt", present: true };
  if (v === "missing") return { kind: "doneAt", present: false };
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    return { kind: "doneAt", min: n, max: n };
  }
  const range = /^(\d*)\.\.(\d*)$/.exec(v);
  const min = range?.[1] ? Number(range[1]) : undefined;
  const max = range?.[2] ? Number(range[2]) : undefined;
  if (range && (min !== undefined || max !== undefined)) {
    return {
      kind: "doneAt",
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
    };
  }
  return `bad done_at filter '${value}' (present|missing|<n>|<a>..<b>)`;
}

/** One whitespace token → term; a string back is the parse error. */
function parseToken(token: string): QueryTerm | string {
  const word = STATE_WORDS[token.toLowerCase()];
  if (word) return word;
  const colon = token.indexOf(":");
  if (colon > 0) {
    const key = token.slice(0, colon).toLowerCase();
    const value = token.slice(colon + 1);
    if (key === "state") {
      if (value === "") return "state: needs a value";
      return { kind: "state", state: normalizeStateValue(value) };
    }
    if (key === "done_at") return parseDoneAt(value);
    if (key === "key" || key === "id") {
      if (value === "") return `${key}: needs a prefix`;
      return { kind: "keyPrefix", prefix: value.toLowerCase() };
    }
  }
  return { kind: "text", needle: token.toLowerCase() };
}

/** `--last` token at `i` → its numeric cap and the index of the last token it consumed. */
function parseLast(
  token: string,
  tokens: string[],
  i: number,
): { value: number; index: number } | string {
  const inline = token.includes("=");
  const raw = inline ? token.slice("--last=".length) : tokens[i + 1];
  if (raw === undefined || !/^\d+$/.test(raw)) {
    return `--last needs a number, got '${raw ?? ""}'`;
  }
  return { value: Number(raw), index: inline ? i : i + 1 };
}

/** Parse a `/receipt query` argument string into terms + `--last` cap. */
export function parseReceiptQuery(argstr: string): QueryParse {
  const tokens = argstr.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { error: "query needs a filter" };
  const terms: QueryTerm[] = [];
  let last: number | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    if (token === "--last" || token.startsWith("--last=")) {
      const cap = parseLast(token, tokens, i);
      if (typeof cap === "string") return { error: cap };
      last = cap.value;
      i = cap.index;
      continue;
    }
    if (token.startsWith("--")) return { error: `unknown query option '${token}'` };
    const term = parseToken(token);
    if (typeof term === "string") return { error: term };
    terms.push(term);
  }
  return { query: { terms, ...(last !== undefined ? { last } : {}) } };
}

function matchesDoneAt(entry: ReceiptEntry, term: QueryTerm & { kind: "doneAt" }): boolean {
  const done = entry.doneAt;
  if (term.present !== undefined) return term.present ? done !== undefined : done === undefined;
  if (done === undefined) return false;
  if (term.min !== undefined && done < term.min) return false;
  if (term.max !== undefined && done > term.max) return false;
  return true;
}

function matchesTerm(doc: ReceiptDoc, entry: ReceiptEntry, term: QueryTerm): boolean {
  if (term.kind === "doneAt") return matchesDoneAt(entry, term);
  if (term.kind === "text") {
    const haystack = doc.lines
      .slice(entry.start + 1, entry.end + 1)
      .join("\n")
      .toLowerCase();
    return haystack.includes(term.needle);
  }
  if (term.kind === "keyPrefix")
    return (entry.firstKey ?? "").toLowerCase().startsWith(term.prefix);
  if (term.kind === "blocker") return entry.blocker;
  if (term.kind === "state")
    return normalizeStateValue(entry.state ?? DEFAULT_STATE) === term.state;
  const state = normalizeStateValue(entry.state ?? DEFAULT_STATE);
  return state !== "finished" && state !== "postponed";
}

/** All entries with an id where every term matches (terms AND together). */
export function queryEntries(doc: ReceiptDoc, query: ReceiptQuery): ReceiptEntry[] {
  return doc.entries.filter(
    (entry) =>
      entry.firstKey !== undefined && query.terms.every((term) => matchesTerm(doc, entry, term)),
  );
}

/** Result lines: count header + one compact line per shown entry, capped. */
export function renderQuery(
  doc: ReceiptDoc,
  query: ReceiptQuery,
  matched: readonly ReceiptEntry[],
): string[] {
  let shown = matched;
  if (query.last !== undefined) {
    shown = query.last === 0 ? [] : matched.slice(-query.last);
  }
  const body = shown.map((entry) => {
    const base = renderEntry(doc, entry) ?? `${entry.table} ${entry.firstKey ?? ""}`;
    return entry.doneAt !== undefined ? `${base} (done_at=${entry.doneAt})` : base;
  });
  const head = `[receipt query] ${shown.length} of ${matched.length} entries`;
  const budget = RECEIPT_MAX_LINES - 2;
  if (body.length > budget) {
    return [head, ...body.slice(0, budget), `…(${body.length - budget} more)`];
  }
  return [head, ...body];
}

/** Tab completion for the token after `/receipt query `. */
export function queryCompletions(partial: string, ids: readonly string[] = []): string[] {
  const p = partial.toLowerCase();
  const idMatch = /^(key|id):(.*)$/.exec(p);
  if (idMatch) {
    const prefix = idMatch[1] ?? "";
    const rest = idMatch[2] ?? "";
    return ids.filter((id) => id.toLowerCase().startsWith(rest)).map((id) => `${prefix}:${id}`);
  }
  if (p.startsWith("done_at:")) {
    return ["done_at:present", "done_at:missing"].filter((token) => token.startsWith(p));
  }
  if (p.startsWith("state:")) return STATE_VALUE_TOKENS.filter((token) => token.startsWith(p));
  return QUERY_TOKENS.filter((token) => token.startsWith(p));
}
