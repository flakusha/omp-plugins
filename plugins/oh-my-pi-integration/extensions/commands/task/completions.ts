/**
 * `/task` argument completion: the flag vocabulary as TUI autocomplete
 * suggestions. Pure `string[]` producer — the shared adapter in
 * ../completions.ts knows the `{ value, label }` item shape.
 *
 * Region model (mirrors findWorkCompletions): suggestions stop once the
 * completed tokens form a directive region (positional/-m task text or a
 * `--` terminator) or on a usage error, so typos don't fight the user.
 * While a flag value is pending, only enumerable vocabularies complete
 * (`-s/--skills`, `-g/--gates` presets); numeric and free-text values get
 * no suggestions. `-w/--worktree` takes an optional value (a dash-leading
 * next token stays a flag per parse.ts), so it falls through to the flag
 * vocabulary.
 */

import { FLAG_HINTS, FLAG_TOKENS } from "./flags";
import { parseTaskArgs, TaskArgError } from "./parse";

/** Flags that never consume the next token (boolean, or optional-value). */
const NON_VALUE_FLAGS = new Set(["--strict", "--shallow", "--deep", "-w", "--worktree"]);

const SKILLS_VALUES = ["min", "max", "reasonable"] as const;
const GATES_PRESETS = ["all", "none"] as const;

/** Enumerable flag-value vocabularies; absent = numeric or free text. */
const VALUE_VOCABS: Record<string, readonly string[]> = {
  "-s": SKILLS_VALUES,
  "--skills": SKILLS_VALUES,
  "-g": GATES_PRESETS,
  "--gates": GATES_PRESETS,
};

/** Suggestions while `last`'s value is pending; undefined = not a
 * value-pending flag (fall through to the flag vocabulary). */
function pendingValueSuggestions(last: string, partial: string): string[] | undefined {
  if (FLAG_TOKENS[last] !== true || NON_VALUE_FLAGS.has(last)) return undefined;
  return (VALUE_VOCABS[last] ?? []).filter((v) => v.startsWith(partial));
}

/** Suggestions for the `--flag=value` inline form: the enumerable value
 * vocab re-prefixed with `flag=`. Non-enumerable or unknown flags yield
 * [] (a value region stays silent); undefined = no `=` in the token. */
function inlineValueSuggestions(candidate: string): string[] | undefined {
  const eq = candidate.indexOf("=");
  if (eq <= 0) return undefined;
  const vocab = VALUE_VOCABS[candidate.slice(0, eq)] ?? [];
  const valuePartial = candidate.slice(eq + 1);
  return vocab
    .filter((v) => v.startsWith(valuePartial))
    .map((v) => `${candidate.slice(0, eq)}=${v}`);
}

/** Tab completion for `/task …`. */
export function taskCompletions(argPrefix: string): string[] {
  const endsWithSpace = /\s$/.test(argPrefix);
  const all = argPrefix.trim().split(/\s+/).filter(Boolean);
  const partial =
    endsWithSpace || all.length === 0 ? "" : (all[all.length - 1] ?? "").toLowerCase();
  const complete = endsWithSpace ? all : all.slice(0, -1);
  if (complete.includes("--")) return [];
  const inline = inlineValueSuggestions(partial);
  if (inline !== undefined && !endsWithSpace) return inline;
  const last = complete[complete.length - 1];
  if (last !== undefined) {
    const pending = pendingValueSuggestions(last, partial);
    if (pending !== undefined) return pending;
  }
  try {
    if (parseTaskArgs(complete).directive.trim().length > 0) return [];
  } catch (e) {
    if (e instanceof TaskArgError) return [];
    throw e;
  }
  return Object.keys(FLAG_TOKENS).filter((f) => f.startsWith(partial));
}

/** Flag tokens with their `--flag [input shape]` TUI preview. Pure. */
export function taskCompletionHints(): Record<string, string> {
  return { ...FLAG_HINTS };
}
