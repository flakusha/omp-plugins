/**
 * `/find-work` argument parsing: the mode keyword counts only as the FIRST
 * token; scheme/group/filter keywords are consumed until the first free-text
 * token, which starts the directive. `list-<canonical>` is a sugar that
 * implies the option region; any other `list-*` is rejected as a typo so the
 * parser never silently diverges from the advertised sugar set.
 */

import { findWorkFlagSpecFor } from "./flags";
import {
  GROUP_KEYWORDS,
  isCanonicalListSugar,
  KIND_KEYWORDS,
  LIST_SUGAR_RE,
  LIST_SUGAR_SUFFIXES,
  MODE_KEYWORDS,
  SCHEME_KEYWORDS,
} from "./keywords";
import type { FindWorkArgs, WorkMode } from "./types";

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function normToken(token: string): string {
  return token.replace(/^--/, "").toLowerCase();
}

/** Apply a non-sugar option-region keyword (scheme/group/kind). */
function applyKeyword(word: string, args: FindWorkArgs): boolean {
  const scheme = SCHEME_KEYWORDS[word];
  if (scheme) {
    args.scheme = scheme;
    return true;
  }
  if ((GROUP_KEYWORDS as readonly string[]).includes(word)) {
    args.batches = true;
    return true;
  }
  const kind = KIND_KEYWORDS[word];
  if (kind) {
    if (!args.kinds.includes(kind)) args.kinds.push(kind);
    return true;
  }
  return false;
}

/** Canonical `list-<suffix>` variants advertised to users (typo guard). */
const CANONICAL_LIST_SUGAR_HINT = LIST_SUGAR_SUFFIXES.map((s) => `list-${s}`).join(", ");

/**
 * Parse the option region. Mode keywords count only as the FIRST token, so a
 * directive that happens to start with a keyword-rich sentence after the mode
 * (`ask List bug items and propose…`) keeps its mode and treats the rest as
 * directive. Scheme/group/filter keywords are consumed until the first token
 * that matches none; everything from there is the directive. `list-*` is
 * canonical-suffix-only: tab completion and the unknown-sugar error text
 * enumerate the same set, so invented or near-miss suffixes (`list-bug`,
 * `list-task`, `list-priority`) error out at any position rather than
 * silently consuming via the older recursion.
 *
 * Flags are recognized anywhere (before or after free text starts):
 *   -s / --search <text...>          fuzzy search request (implies fast mode)
 *   -m / -d / --directive <text...>  user directive + approach recommendation
 *   --fast                           skip live tool findings (full repo check)
 * A value flag consumes tokens until the next flag token, so multi-word
 * values need no quoting; flag values are raw text (keywords inside a value
 * are never applied).
 */
/**
 * Handle one flag token (`-s`/`-m`/`-d`/`--search`/`--directive`/`--fast`/
 * `--max`/`--page`), dispatched on the slot its spec fills — the same
 * `findWorkFlagSpecFor` classifier tab completion resolves through.
 * Returns null when `token` is not a flag; otherwise the consumed token
 * count plus an optional error (value flags require a value).
 */

function isFlagToken(token: string): boolean {
  return findWorkFlagSpecFor(token) !== null;
}

/** `--max` / `--page`: positive-integer value flags; `error` set on a
 *  missing or invalid value. */
function applyCountFlag(
  token: string,
  raw: string,
  slot: "max" | "page",
  args: FindWorkArgs,
): { consumed: number; error?: string } {
  const n = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : 0;
  if (n <= 0) {
    return {
      consumed: raw === "" || raw.startsWith("-") ? 1 : 2,
      error: `'${token}' requires a positive integer — e.g. ${
        slot === "max" ? "--max 100" : "--page 20"
      }`,
    };
  }
  args[slot] = n;
  return { consumed: 2 };
}

/** `-s` / `-m`/`-d`/`--directive`: text-value flags. Consumes tokens until
 * the next flag token, so multi-word values need no quoting; flag values
 * are raw text (keywords inside a value are never applied). */
function applyTextFlag(
  argv: string[],
  index: number,
  token: string,
  slot: "search" | "directive",
  args: FindWorkArgs,
): { consumed: number; error?: string } {
  const value: string[] = [];
  let next = index + 1;
  while (next < argv.length && !isFlagToken(argv[next] ?? "")) {
    value.push(argv[next] ?? "");
    next++;
  }
  if (value.length === 0) {
    return {
      consumed: 1,
      error: `'${token}' requires a value — e.g. ${
        slot === "search" ? "-s perf audit" : "-m fix the parser, tests first"
      }`,
    };
  }
  args[slot] = value.join(" ");
  return { consumed: next - index };
}

function applyFlagToken(
  argv: string[],
  index: number,
  args: FindWorkArgs,
): { consumed: number; error?: string } | null {
  const token = argv[index] ?? "";
  const spec = findWorkFlagSpecFor(token);
  if (!spec) return null;
  switch (spec.slot) {
    case "fast":
      args.fast = true;
      return { consumed: 1 };
    case "max":
    case "page":
      return applyCountFlag(token, argv[index + 1] ?? "", spec.slot, args);
    case "search":
    case "directive":
      return applyTextFlag(argv, index, token, spec.slot, args);
  }
}

/**
 * Apply one option-region token (sugar/scheme/group/kind). Returns whether
 * the token was consumed; `error` set means the caller must fail parsing.
 */
function applyOptionToken(word: string, args: FindWorkArgs): { consumed: boolean; error?: string } {
  const sugarSuffix = LIST_SUGAR_RE.exec(word)?.[1];
  if (sugarSuffix !== undefined) {
    if (!isCanonicalListSugar(word)) {
      return {
        consumed: true,
        error: `unknown option 'list-${sugarSuffix}' — valid variants: ${CANONICAL_LIST_SUGAR_HINT}`,
      };
    }
    applyKeyword(sugarSuffix, args);
    return { consumed: true };
  }
  return { consumed: applyKeyword(word, args) };
}

/** Apply a leading mode keyword to `args` if `argv[0]` is one; advance the cursor on match. */
function consumeLeadingMode(argv: string[], args: FindWorkArgs): number {
  const head = normToken(argv[0] ?? "");
  if (!(MODE_KEYWORDS as readonly string[]).includes(head)) return 0;
  args.mode = head as WorkMode;
  return 1;
}

/** Try to consume argv[i] as an option-region keyword; null when not consumed. */
function consumeOption(
  argv: string[],
  i: number,
  args: FindWorkArgs,
): { consumed: true } | { error: string } | null {
  const applied = applyOptionToken(normToken(argv[i] ?? ""), args);
  if (applied.error) return { error: applied.error };
  if (applied.consumed) return { consumed: true };
  return null;
}

/** Apply one argv slot as either a flag, an option-region keyword, or directive text. */
function advanceToken(
  argv: string[],
  i: number,
  args: FindWorkArgs,
  queryParts: string[],
  inDirective: boolean,
): { i: number; inDirective: boolean; error?: string } {
  const flag = applyFlagToken(argv, i, args);
  if (flag) {
    if (flag.error) return { i, inDirective, error: flag.error };
    return { i: i + flag.consumed, inDirective };
  }
  if (!inDirective) {
    const option = consumeOption(argv, i, args);
    if (option && "error" in option) return { i, inDirective, error: option.error };
    if (option) return { i: i + 1, inDirective };
    // A later mode word (or any unrecognized token) starts the directive —
    // e.g. `ask List bug items and propose…` keeps mode=ask.
    inDirective = true;
  }
  queryParts.push(argv[i] ?? "");
  return { i: i + 1, inDirective };
}

export function parseFindWorkArgs(argv: string[]): { args: FindWorkArgs; error?: string } {
  const args: FindWorkArgs = {
    mode: "list",
    scheme: "order",
    batches: false,
    kinds: [],
    query: "",
  };
  if (argv.length === 0) return { args };

  let i = consumeLeadingMode(argv, args);

  const queryParts: string[] = [];
  let inDirective = false;
  while (i < argv.length) {
    const step = advanceToken(argv, i, args, queryParts, inDirective);
    if (step.error) return { args, error: step.error };
    i = step.i;
    inDirective = step.inDirective;
  }
  args.query = queryParts.join(" ");
  return { args };
}
