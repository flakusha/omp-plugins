#!/usr/bin/env bun
/**
 * Line-count guard for extension/script sources (loop-lore convention).
 *
 * Surfaces source files exceeding the 250L soft ceiling so agents split them
 * before they become god-modules (sample: loop-lore scripts/check-file-size.ts,
 * mirroring its 04-code-organization convention: <200L target, 250L ceiling).
 *
 * Exclusions:
 * - Test files (`*.test.ts`) may legitimately be large.
 * - Per-file override: a top-of-file `// size-allow: N` directive (within the
 *   first 5 lines) sets a larger line budget for that one file. Use sparingly.
 *
 * Modes:
 * - Default: warns, exits 0 — non-blocking nudge
 * - `--strict`: exits 1 for any file over the limit — CI gate
 * - `--limit N`: override the 250L threshold
 *
 * Usage: `bun scripts/check-file-size.ts [--strict] [--limit N]`
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const STRICT = args.includes("--strict");
const LIMIT_ARG = args.find((a) => a.startsWith("--limit="));
const LIMIT = LIMIT_ARG ? Number.parseInt(LIMIT_ARG.split("=")[1] ?? "", 10) : 250;
const ROOTS = ["plugins/oh-my-pi-integration/extensions", "scripts"];
const SIZE_ALLOW_RE = /^\/\/\s*size-allow:\s*(\d+)\s*$/m;
const HEADER_BYTES = 512;

/**
 * Count non-blank content lines.
 *
 * Blank lines (empty or whitespace-only) are separators, not content. A
 * trailing newline TERMINATES the last line; it does not begin a new one, so
 * the single trailing newline is stripped before counting. A file with no
 * trailing newline still has its final partial line counted.
 *
 * @param text - full file contents
 * @returns number of non-blank lines of content
 */
export function countContentLines(text: string): number {
  if (text === "") {
    return 0;
  }
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  return body.split("\n").filter((line) => line.trim() !== "").length;
}

/**
 * Whether a file's content lines exceed its budget. A file sitting exactly at
 * its limit is compliant; only going over fails.
 *
 * @param text - full file contents
 * @param limit - the line budget to compare against
 * @returns true when the file is over budget
 */
export function exceedsSizeAllow(text: string, limit: number): boolean {
  return countContentLines(text) > limit;
}

/**
 * Effective line budget for a file: its `// size-allow: N` header directive
 * when present within the first 512 characters, else `limit`.
 *
 * @param text - full file contents
 * @param limit - default budget when the file declares none
 * @returns the budget to compare against
 */
export function sizeAllowFor(text: string, limit: number): number {
  const allowMatch = text.slice(0, HEADER_BYTES).match(SIZE_ALLOW_RE);
  return allowMatch ? Number.parseInt(allowMatch[1] ?? "", 10) : limit;
}

/** One over-budget file. */
export interface SizeFinding {
  file: string;
  lines: number;
  limit: number;
}

/**
 * Scan files and collect the over-budget ones. Test-named files are always
 * skipped and repeats deduped; the CLI wrapper adds console output + exit
 * codes.
 *
 * @param limit - default line budget per file
 * @param files - candidate file paths
 * @param readFile - read one file's full text
 * @returns over-budget findings
 */
export function findOverBudget(
  limit: number,
  files: Iterable<string>,
  readFile: (file: string) => string,
): SizeFinding[] {
  const findings: SizeFinding[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (file.includes(".test.")) continue;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFile(file);
    const fileLimit = sizeAllowFor(text, limit);
    if (exceedsSizeAllow(text, fileLimit)) {
      findings.push({ file, lines: countContentLines(text), limit: fileLimit });
    }
  }
  return findings;
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(abs);
    else if (entry.name.endsWith(".ts") && !entry.name.includes(".test.")) yield abs;
  }
}

/**
 * Format over-budget findings into report lines + exit code (no I/O).
 *
 * @param findings - files over budget
 * @param limit - configured budget (echoed in the summary lines)
 * @param strict - exit 1 when any file is over; else warn-only
 * @returns console-bound lines (["err", msg] | ["warn", msg]) + exit code
 */
export function formatSizeReport(
  findings: readonly SizeFinding[],
  limit: number,
  strict: boolean,
): { lines: Array<["err" | "warn", string]>; exit: number } {
  const lines: Array<["err" | "warn", string]> = [];
  let errors = 0;
  let warnings = 0;
  for (const f of findings) {
    const msg = `[size] ${f.file}: ${f.lines}L exceeds ${f.limit}L limit`;
    if (strict) {
      lines.push(["err", `${msg} \u2014 must split`]);
      errors++;
    } else {
      lines.push(["warn", `${msg} \u2014 consider splitting`]);
      warnings++;
    }
  }
  if (strict && errors > 0) {
    lines.push(["err", `[size] ${errors} file(s) over ${limit}L \u2014 gate failed.`]);
  }
  if (warnings > 0) {
    lines.push([
      "warn",
      `[size] ${warnings} file(s) over ${limit}L. Non-blocking \u2014 split when convenient.`,
    ]);
  }
  return { lines, exit: strict && errors > 0 ? 1 : 0 };
}

/**
 * Run the gate end-to-end: walk roots, scan, format, emit.
 * The `import.meta.main` block is a thin wrapper so the whole CLI path
 * is unit-covered (the coverage ratchet counts the file).
 *
 * @param limit - default line budget per file
 * @param strict - exit 1 when any file is over; else warn-only
 * @param roots - directories to walk
 * @param readFile - read one file's full text
 * @param emit - sink for report lines (console in production)
 * @returns process exit code
 */
export function runSizeGate(
  limit: number,
  strict: boolean,
  roots: readonly string[],
  readFile: (file: string) => string,
  emit: (kind: "err" | "warn", msg: string) => void,
): number {
  const files = roots.flatMap((root) => [...walk(root)]);
  const findings = findOverBudget(limit, files, readFile);
  const report = formatSizeReport(findings, limit, strict);
  for (const [kind, msg] of report.lines) emit(kind, msg);
  return report.exit;
}

if (import.meta.main) {
  process.exit(
    runSizeGate(
      LIMIT,
      STRICT,
      ROOTS,
      (f) => readFileSync(f, "utf8"),
      (kind, msg) => (kind === "err" ? console.error(msg) : console.warn(msg)),
    ),
  );
}
