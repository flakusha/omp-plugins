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

/** Flag tokens `/task` accepts. Static table per repo convention. */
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
