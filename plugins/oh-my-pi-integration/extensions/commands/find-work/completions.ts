/**
 * `/find-work` argument completion: a pure `string[]` producer — the
 * shared adapter in ../completions.ts knows the TUI item shape and renders
 * the per-token hints from ./flags. The vocabulary comes from the parser's
 * own tables (mode words, the canonical sugar suffixes — each also a bare
 * keyword — and the flag specs, including their enum value vocabularies);
 * the combination state comes from parsing the completed tokens, so only
 * tokens that can still legally combine at the cursor are suggested.
 */

import {
  FIND_WORK_FLAG_SPECS,
  type FindWorkFlagSpec,
  findWorkFlagSpecFor,
  findWorkFlagTokensAvailable,
} from "./flags";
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

/** Enum flag-value vocabularies per token, derived from the spec table
 * (task VALUE_VOCABS precedent: while a value is pending, only enumerable
 * vocabularies complete; free-text and integer values get no suggestions).
 * The spec table is the single source of truth — new enum flags join the
 * completion surface without edits here. */
const VALUE_VOCABS: Record<string, readonly string[] | undefined> = Object.fromEntries(
  FIND_WORK_FLAG_SPECS.filter((spec) => spec.vocab !== undefined).flatMap((spec) =>
    spec.tokens.map((t) => [t, spec.vocab]),
  ),
);

/** Suggestions while `last`'s value is pending; undefined = not a
 * value-pending flag (fall through to the vocabulary). */
function pendingValueSuggestions(last: string, partial: string): string[] | undefined {
  const spec: FindWorkFlagSpec | null = findWorkFlagSpecFor(last);
  if (!spec || spec.value === null) return undefined;
  return (VALUE_VOCABS[last] ?? []).filter((v) => v.toLowerCase().startsWith(partial));
}

/** Tab completion for `/find-work …`. Region model (mirrors taskCompletions):
 * mode words complete only as the first token (a later one starts the
 * directive); the option region completes keywords plus still-combinable
 * flags per the spec table (`findWorkFlagTokensAvailable` — filled
 * overwrite-slots retire with their aliases, `excludedBy` edges retire
 * inert combinations, enum filters always recombine); a pending enum-flag
 * value completes from its spec vocabulary (`--source`, `--priority`) while
 * free-text and integer values stay silent; a usage error silences
 * completion so typos don't fight the user. In the free-text directive
 * region only combinable FLAGS are still offered — keywords/modes/sugar
 * would parse as directive text there, but flags stay parser-accepted
 * (advanceToken classifies before the directive check), so `/find <words>
 * --fast ` completes like the option region. */
export function findWorkCompletions(argPrefix: string): string[] {
  const endsWithSpace = /\s$/.test(argPrefix);
  const all = argPrefix.trim().split(/\s+/).filter(Boolean);
  const partial =
    endsWithSpace || all.length === 0 ? "" : (all[all.length - 1] ?? "").toLowerCase();
  const complete = endsWithSpace ? all : all.slice(0, -1);
  // While a flag value is pending, only enumerable vocabularies complete;
  // undefined = the last token is not a value-taking flag.
  const last = complete[complete.length - 1];
  if (last !== undefined) {
    const pending = pendingValueSuggestions(last, partial);
    if (pending !== undefined) return pending;
  }
  const { args, error } = parseFindWorkArgs(complete);
  if (error) return [];
  const flags = findWorkFlagTokensAvailable(args);
  if (args.query !== "") return flags.filter((word) => word.startsWith(partial));
  // Mode words count only as the first token.
  const modes = complete.length === 0 ? ["list"] : [];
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
