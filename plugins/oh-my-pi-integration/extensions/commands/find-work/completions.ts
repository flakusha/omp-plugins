/**
 * `/find-work` argument completion: a pure `string[]` producer — the
 * shared adapter in ../completions.ts knows the TUI item shape and renders
 * the per-token hints from ./flags. The vocabulary comes from the parser's
 * own tables (mode words, the canonical sugar suffixes — each also a bare
 * keyword — and the flag specs); the combination state comes from parsing
 * the completed tokens, so only tokens that can still legally combine at
 * the cursor are suggested.
 *
 * Region model (mirrors taskCompletions): mode words complete only as the
 * first token (a later one starts the directive); the option region
 * completes keywords plus still-available flags — repeats only overwrite,
 * so slots already filled are not re-suggested; a pending flag value or a
 * usage error silences completion (free-text and integer values have no
 * enumerable vocabulary); once the completed tokens form the free-text
 * directive region completion stops entirely (flags stay parser-accepted
 * there, but suggesting them would fight free typing — /task parity).
 */

import { findWorkFlagTokensAvailable } from "./flags";
import { LIST_SUGAR_SUFFIXES, MODE_KEYWORDS } from "./keywords";
import { parseFindWorkArgs } from "./parse-args";

/** Hints live beside the flag/keyword vocabulary in ./flags; re-exported
 * here so the completion surface has one import site (task precedent:
 * task.ts re-exports taskCompletionHints from ./task/completions). */
export { findWorkCompletionHints } from "./flags";

/** `list-*` sugar variants advertised to users (derived from the parser table). */
export const FIND_WORK_SUGAR = LIST_SUGAR_SUFFIXES.map(
  (s) => `list-${s}`,
) as readonly `list-${string}`[];

/** Tab completion for `/find-work …`. */
export function findWorkCompletions(argPrefix: string): string[] {
  const endsWithSpace = /\s$/.test(argPrefix);
  const all = argPrefix.trim().split(/\s+/).filter(Boolean);
  const partial =
    endsWithSpace || all.length === 0 ? "" : (all[all.length - 1] ?? "").toLowerCase();
  const complete = endsWithSpace ? all : all.slice(0, -1);
  const { args, error } = parseFindWorkArgs(complete);
  if (error || args.query !== "") return [];
  // Mode words count only as the first token; flags already used only
  // overwrite their slot, so only unfilled ones can still combine.
  const modes = complete.length === 0 ? ["list"] : [];
  const flags = findWorkFlagTokensAvailable(args);
  const vocab =
    partial === "list" || partial.startsWith("list-")
      ? [...modes, ...FIND_WORK_SUGAR]
      : [
          ...(complete.length === 0 ? (MODE_KEYWORDS as readonly string[]) : []),
          ...(LIST_SUGAR_SUFFIXES as readonly string[]),
          ...flags,
        ];
  return vocab.filter((word) => word.startsWith(partial));
}
