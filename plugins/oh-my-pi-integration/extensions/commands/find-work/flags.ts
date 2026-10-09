/**
 * `/find-work` flag vocabulary and TUI hints: the spec table mapping each
 * parser flag regex (the exact `keywords.ts` objects `parse-args` matches
 * with) to its canonical spellings, the `FindWorkArgs` slot it fills, the
 * value grammar it consumes, and its `--flag [input shape]` preview. Parser
 * and tab completion both classify flags through `findWorkFlagSpecFor`, so
 * the accepted set, the suggested set, and the hints cannot drift apart.
 * Split out of keywords.ts to stay under the file-size gate; keyword/sugar
 * hints live here too so every completable token has one hint record.
 */

import {
  DIRECTIVE_FLAG_RE,
  FAST_FLAG_RE,
  JSON_FLAG_RE,
  LIST_SUGAR_SUFFIXES,
  MAX_FLAG_RE,
  type MODE_KEYWORDS,
  PAGE_FLAG_RE,
  PRIORITY_FLAG_RE,
  SEARCH_FLAG_RE,
  SOURCE_FLAG_RE,
} from "./keywords";
import type { FindWorkArgs } from "./types";

/** The `FindWorkArgs` field one flag controls. The slot also fixes the
 * value shape: search/directive consume free text until the next flag,
 * max/page need a positive integer, source/priority take enum values,
 * fast/json are boolean toggles. */
export type FindWorkFlagSlot =
  | "search"
  | "directive"
  | "fast"
  | "max"
  | "page"
  | "source"
  | "priority"
  | "json";

/** Value grammar a flag consumes; drives parse dispatch and the
 * pending-value completion vocabulary. "text": free text until the next
 * flag (-s/-m); "int": positive integer (--max/--page); "enum": closed
 * vocabulary from `vocab` (--source/--priority); null: boolean toggle
 * (--fast/--json). */
export type FindWorkFlagValue = "text" | "int" | "enum" | null;

/** One parser flag: its named regex, canonical spellings, args slot, value
 * grammar, optional enum vocabulary, combinability exclusions, and TUI
 * hint. Repeats never error — text/int/boolean slots overwrite (last one
 * wins), enum slots accumulate — so a filled overwrite-slot cannot combine
 * further and its tokens stop being suggested. */
export interface FindWorkFlagSpec {
  /** Named regex from keywords.ts — the same object the parser tests with. */
  re: RegExp;
  /** Canonical spellings advertised in completion (aliases stay unadvertised). */
  tokens: readonly string[];
  /** FindWorkArgs field the flag fills. */
  slot: FindWorkFlagSlot;
  /** Value grammar consumed after the token (null = boolean toggle). */
  value: FindWorkFlagValue;
  /** Closed value vocabulary for "enum" flags; drives completion + validation. */
  vocab?: readonly string[];
  /** Slots that retire this flag from suggestions: once any listed slot is
   * filled the combination is redundant or inert, so the spec table — not
   * ad-hoc string checks — decides what still combines at the cursor. */
  excludedBy?: readonly FindWorkFlagSlot[];
  /** `--flag [expected input shape]` preview rendered next to the token. */
  hint: string;
}

/** Canonical roster source keys — the `WorkTicket.source` vocabulary the
 * `--source` filter and its completion enumerate. Keep in sync with the
 * `source:` literals across find-work roster sources. */
export const FIND_WORK_SOURCE_KEYS = [
  "github",
  "git-issue",
  ".plan",
  "receipt",
  "giwt-ledger",
  "giwt-run",
  "todo",
  "merges",
  "patch",
  "lint",
  "typecheck",
  "tests",
  "knip",
  "jscpd",
] as const;

/** The P0–P6 priority ladder `--priority` filters on (classifyPriority output). */
export const FIND_WORK_PRIORITIES = ["P0", "P1", "P2", "P3", "P4", "P5", "P6"] as const;

export const FIND_WORK_FLAG_SPECS: readonly FindWorkFlagSpec[] = [
  {
    re: SEARCH_FLAG_RE,
    tokens: ["-s", "--search"],
    slot: "search",
    value: "text",
    hint: "<terms> tiered search: tags, candidates, connections (implies --fast)",
  },
  {
    re: DIRECTIVE_FLAG_RE,
    tokens: ["-m", "-d", "--directive"],
    slot: "directive",
    value: "text",
    hint: "<text> explicit directive + approach recommendation",
  },
  {
    re: FAST_FLAG_RE,
    tokens: ["--fast"],
    slot: "fast",
    value: null,
    excludedBy: ["search"],
    hint: "[flag] skip live tool findings (full repo check; implied by -s)",
  },
  {
    re: MAX_FLAG_RE,
    tokens: ["--max"],
    slot: "max",
    value: "int",
    hint: "<n> ticket pool cap (integer >= 1)",
  },
  {
    re: PAGE_FLAG_RE,
    tokens: ["--page"],
    slot: "page",
    value: "int",
    excludedBy: ["json"],
    hint: "<n> ask-dialog page size (integer >= 1; inert under --json)",
  },
  {
    re: SOURCE_FLAG_RE,
    tokens: ["--source"],
    slot: "source",
    value: "enum",
    vocab: FIND_WORK_SOURCE_KEYS,
    hint: "<key> keep these roster sources (repeatable; e.g. .plan, receipt)",
  },
  {
    re: PRIORITY_FLAG_RE,
    tokens: ["--priority"],
    slot: "priority",
    value: "enum",
    vocab: FIND_WORK_PRIORITIES,
    hint: "<P0-P6> keep these priorities (repeatable)",
  },
  {
    re: JSON_FLAG_RE,
    tokens: ["--json"],
    slot: "json",
    value: null,
    hint: "[flag] emit the roster as JSON (suppresses the ask dialog)",
  },
];

/** Canonical flag spellings, in spec order. */
export const FIND_WORK_FLAG_TOKENS: readonly string[] = FIND_WORK_FLAG_SPECS.flatMap((spec) => [
  ...spec.tokens,
]);

/** The spec whose regex matches `token`; null when not a flag. The single
 * flag classifier — parse-args and completion both resolve through it. */
export function findWorkFlagSpecFor(token: string): FindWorkFlagSpec | null {
  return FIND_WORK_FLAG_SPECS.find((spec) => spec.re.test(token)) ?? null;
}

/** Whether `slot` currently holds a value: overwrite slots are `undefined`
 * until set; the accumulate slots (`sources`/`priorities`) are always
 * initialized to [] by the parser, so emptiness means unset. */
function slotFilled(args: FindWorkArgs, slot: FindWorkFlagSlot): boolean {
  if (slot === "source") return args.sources.length > 0;
  if (slot === "priority") return args.priorities.length > 0;
  return args[slot] !== undefined;
}

/** Flag tokens still combinable at the cursor: the slot is unfilled AND no
 * `excludedBy` slot is filled (search implies --fast; --json suppresses the
 * dialog --page sizes) — the spec table is the single source of truth for
 * what combines with what. Overwrite-slot repeats retire their tokens,
 * aliases included; enum slots accumulate, so they always combine. */
export function findWorkFlagTokensAvailable(args: FindWorkArgs): string[] {
  return FIND_WORK_FLAG_SPECS.filter(
    (spec) =>
      (spec.value === "enum" || !slotFilled(args, spec.slot)) &&
      (spec.excludedBy ?? []).every((slot) => !slotFilled(args, slot)),
  ).flatMap((spec) => [...spec.tokens]);
}

/** Enum value validation for `--source`/`--priority`: case-insensitive
 * lookup in the spec vocabulary, canonical spelling returned; null when the
 * value is missing or not in the vocabulary. */
export function parseEnumFlagValue(raw: string, vocab: readonly string[]): string | null {
  const needle = raw.toLowerCase();
  return vocab.find((v) => v.toLowerCase() === needle) ?? null;
}

/** Mode-word hints (mode words complete only as the first token). Typed so a
 * new MODE_KEYWORDS entry without a hint fails typecheck. */
const MODE_HINTS: Record<(typeof MODE_KEYWORDS)[number], string> = {
  list: "[mode] flat numbered roster (default)",
  table: "[mode] markdown table view",
  ask: "[mode] interactive selection dialog",
  orchestrate: "[mode] auto-delegate batches to parallel subagents",
};

/** Bare option-keyword hints. LIST_SUGAR_SUFFIXES is the canonical bare set:
 * every suffix doubles as a keyword the parser consumes (scheme/group/kind).
 * Typed so a new suffix without a hint fails typecheck. */
const KEYWORD_HINTS: Record<(typeof LIST_SUGAR_SUFFIXES)[number], string> = {
  order: "[scheme] numbered 1,2,3 labels (default)",
  letters: "[scheme] A,B,C labels",
  priorities: "[scheme] P0..P6 priority labels",
  types: "[scheme] B1,F1,E1,T1 kind labels",
  batches: "[group] group items into batches",
  bugs: "[kind] keep bug items",
  features: "[kind] keep feature items",
  epics: "[kind] keep epic items",
  tasks: "[kind] keep task items",
};

/** Token → TUI description for EVERY completable token: modes, bare
 * keywords, `list-*` sugar, and flags. Wired into `getArgumentCompletions`
 * via `argumentItems(..., findWorkCompletionHints())`; the sync test
 * asserts vocabulary ↔ hints stay 1:1. */
export const FIND_WORK_HINTS: Record<string, string> = {
  ...MODE_HINTS,
  ...KEYWORD_HINTS,
  ...Object.fromEntries(
    LIST_SUGAR_SUFFIXES.map((s) => [`list-${s}`, `sugar for '${s}' — ${KEYWORD_HINTS[s]}`]),
  ),
  ...Object.fromEntries(
    FIND_WORK_FLAG_SPECS.flatMap((spec) => spec.tokens.map((t) => [t, spec.hint])),
  ),
};

/** Hints accessor mirroring `taskCompletionHints`: a copy per call, pure. */
export function findWorkCompletionHints(): Record<string, string> {
  return { ...FIND_WORK_HINTS };
}
