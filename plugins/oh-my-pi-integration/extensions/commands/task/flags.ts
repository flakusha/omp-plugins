/**
 * `/task` flag vocabulary and shared value helpers: the accepted token
 * table, the TaskArgError usage-error type, and the small validators the
 * parser applies. Split out of parse.ts to stay under the file-size gate;
 * parse.ts re-exports the public names.
 */

export class TaskArgError extends Error {
  constructor(message: string) {
    super(message);
  }
}

/**
 * Flag tokens `/task` accepts. Static table per repo convention.
 *
 * `FLAG_HINTS` is the `--flag [description]` preview surface the TUI
 * renders next to each flag: one line per token naming the expected input
 * shape (flat string? integer? csv? enum?). Keep in sync with parse.ts —
 * every FLAG_TOKENS key MUST have a hint entry.
 */
export const FLAG_TOKENS: Record<string, true> = {
  "-m": true,
  "-d": true,
  "--message": true,
  "--directive": true,
  "-j": true,
  "--jobs": true,
  "-a": true,
  "--agents": true,
  "--good": true,
  "--fast": true,
  "-g": true,
  "--gates": true,
  "--strict": true,
  "--shallow": true,
  "--deep": true,
  "-s": true,
  "--skills": true,
  "-w": true,
  "--worktree": true,
  "--base": true,
  "--tickets": true,
  "--follow": true,
  "--careful": true,
  "--docs": true,
};

/** Per-flag TUI preview: `--flag [expected input shape]`. Wired into
 * `getArgumentCompletions` via `argumentItems(..., FLAG_HINTS)` and reused
 * by TASK_USAGE so the two surfaces cannot drift.
 *
 * Shapes: `<text>` flat string (one token, space-joins when repeated),
 * `<n>` integer, `<csv>` comma-separated list, `<enum>` fixed vocabulary
 * (completed inline), `[=x]` optional value.
 */
export const FLAG_HINTS: Record<string, string> = {
  "-m": "<text> explicit task text (conflicts with positional)",
  "-d": "<text> explicit task text (conflicts with positional)",
  "--message": "<text> explicit task text (conflicts with positional)",
  "--directive": "<text> explicit task text (conflicts with positional)",
  "-j": "<n>=0 finalization jobs; 0 = do not finalize",
  "--jobs": "<n>=0 finalization jobs; 0 = do not finalize",
  "-a": "<n> subagent budget: 0 none, -1 unbounded, N cap",
  "--agents": "<n> subagent budget: 0 none, -1 unbounded, N cap",
  "--good": "<n> good-subagent count (complex work; conflicts -a 0)",
  "--fast": "<n> fast-subagent count (mechanical work; conflicts -a 0)",
  "-g": "<all|none|csv|prose> gates to ignore (csv = skip list, prose = verbatim directive)",
  "--gates": "<all|none|csv|prose> gates to ignore (csv = skip list, prose = verbatim directive)",
  "--strict": "[flag] run the full gate suite (conflicts -g)",
  "--shallow": "[flag] research depth: jump straight in",
  "--deep": "[flag] research depth: study repo state first",
  "-s": "<min|max|reasonable> skills/docs reading mode",
  "--skills": "<min|max|reasonable> skills/docs reading mode",
  "-w": "[=name] open a new worktree first; bare derives a slug",
  "--worktree": "[=name] open a new worktree first; bare derives a slug",
  "--base": "<ref> worktree base ref (implies -w)",
  "--tickets": "<csv> ticket ids to attach (implies -w)",
  "--follow": "<text> appended 'follow patterns' line (repeatable)",
  "--careful": "<text> appended 'be careful about' line (repeatable)",
  "--docs": "<text> appended 'check repo docs' line (repeatable)",
};

export function parseCount(token: string, value: string | undefined, min: number): number {
  const n = value === undefined ? NaN : Number(value);
  if (!Number.isInteger(n) || n < min) {
    throw new TaskArgError(
      `invalid count for ${token}: ${value ?? "<missing>"} (integer >= ${min})`,
    );
  }
  return n;
}

export type SkillsMode = "min" | "max" | "reasonable";

export function parseSkills(token: string, value: string | undefined): SkillsMode {
  if (value === "min" || value === "max" || value === "reasonable") return value;
  throw new TaskArgError(`invalid ${token} value: ${value ?? "<missing>"} (min|max|reasonable)`);
}

export function requireValue(token: string, value: string | undefined): string {
  if (value === undefined) throw new TaskArgError(`missing value for ${token}`);
  return value;
}

/** A csv like "lint,format" selects finalize --skip-gates; anything with
 * prose spacing is forwarded as a verbatim gates directive. */
export function isGateCsv(value: string): boolean {
  return /^[\w.*-]+(,[\w.*-]+)*$/.test(value);
}

/** kebab slug from task text, for bare -w/--worktree branch naming. */
export function taskSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}
