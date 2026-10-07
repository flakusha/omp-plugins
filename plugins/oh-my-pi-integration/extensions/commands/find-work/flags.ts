/**
 * `/find-work` flag vocabulary and TUI hints: the spec table mapping each
 * parser flag regex (the exact `keywords.ts` objects `parse-args` matches
 * with) to its canonical spellings, the `FindWorkArgs` slot it fills, and
 * its `--flag [input shape]` preview. Parser and tab completion both
 * classify flags through `findWorkFlagSpecFor`, so the accepted set, the
 * suggested set, and the hints cannot drift apart. Split out of
 * keywords.ts to stay under the file-size gate; keyword/sugar hints live
 * here too so every completable token has one hint record.
 */

import {
  DIRECTIVE_FLAG_RE,
  FAST_FLAG_RE,
  LIST_SUGAR_SUFFIXES,
  MAX_FLAG_RE,
  type MODE_KEYWORDS,
  PAGE_FLAG_RE,
  SEARCH_FLAG_RE,
} from "./keywords";
import type { FindWorkArgs } from "./types";

/** The `FindWorkArgs` field one flag controls. The slot also fixes the
 * value shape: search/directive consume free text until the next flag,
 * max/page need a positive integer, fast is a boolean toggle. */
export type FindWorkFlagSlot = "search" | "directive" | "fast" | "max" | "page";

/** One parser flag: its named regex, canonical spellings, args slot, and
 * TUI hint. Repeats never error — they overwrite (last one wins) — so a
 * filled slot cannot combine further and its tokens stop being suggested. */
export interface FindWorkFlagSpec {
  /** Named regex from keywords.ts — the same object the parser tests with. */
  re: RegExp;
  /** Canonical spellings advertised in completion (aliases stay unadvertised). */
  tokens: readonly string[];
  /** FindWorkArgs field the flag fills. */
  slot: FindWorkFlagSlot;
  /** `--flag [expected input shape]` preview rendered next to the token. */
  hint: string;
}

export const FIND_WORK_FLAG_SPECS: readonly FindWorkFlagSpec[] = [
  {
    re: SEARCH_FLAG_RE,
    tokens: ["-s", "--search"],
    slot: "search",
    hint: "<terms> tiered search: tags, candidates, connections (implies --fast)",
  },
  {
    re: DIRECTIVE_FLAG_RE,
    tokens: ["-m", "-d", "--directive"],
    slot: "directive",
    hint: "<text> explicit directive + approach recommendation",
  },
  {
    re: FAST_FLAG_RE,
    tokens: ["--fast"],
    slot: "fast",
    hint: "[flag] skip live tool findings (full repo check)",
  },
  {
    re: MAX_FLAG_RE,
    tokens: ["--max"],
    slot: "max",
    hint: "<n> ticket pool cap (integer >= 1)",
  },
  {
    re: PAGE_FLAG_RE,
    tokens: ["--page"],
    slot: "page",
    hint: "<n> ask-dialog page size (integer >= 1)",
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

/** Flag tokens whose slot is still unfilled — repeats only overwrite, so an
 * already-consumed flag (including its aliases) cannot combine further. */
export function findWorkFlagTokensAvailable(args: FindWorkArgs): string[] {
  return FIND_WORK_FLAG_SPECS.filter((spec) => args[spec.slot] === undefined).flatMap((spec) => [
    ...spec.tokens,
  ]);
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
