#!/usr/bin/env bun
// size-allow: 400
// check-rules-sync.ts — validate the universal rules bundle (schema + laydown).
//
// TS port of scripts/check-rules-sync.sh (bun >= 1.4; node: builtins + `yaml`).
//
//   1. Schema: every plugins/oh-my-pi-integration/rules/*.md carries the
//      frontmatter contract — `name` equals the filename stem, non-empty
//      `description`, non-empty `condition`, and a `scope` limited to
//      text | thinking | tool:<name>[(pattern)].
//   2. Sync: the installer's dry-run lays exactly as many rules as ship —
//      catches renamed/removed rules that a stale target would keep, and
//      laydown regressions (a rule that stopped being laid down).
//   3. Content: a real install into an isolated temp target, then every shipped
//      rule is byte-compared with its copy at both laydown destinations —
//      catches stale/mismatched/extra installed rules a count alone cannot.
//
// Usage:
//   bun scripts/check-rules-sync.ts [--schema-only] [--json]
//     --schema-only: skip the installer checks; --json: one JSON result on stdout
//
// Deliberate differences from the bash original:
//   - shells out to `bun scripts/install.ts` instead of `bash scripts/install.sh`;
//   - if scripts/install.ts is absent, the laydown half is skipped with an
//     explicit SKIP line and the script exits 0 (the .sh would fail hard);
//   - env `OMP_CHECKS_ROOT` overrides the repo root (test fixture support).

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { formatTimeoutMessage, spawnWithTimeout } from "./spawn-timeout";

const REPO_ROOT = process.env.OMP_CHECKS_ROOT ?? join(import.meta.dir, "..");
const VALID_SCOPES: ReadonlySet<string> = new Set(["text", "thinking"]);
const TOOL_SCOPE_RE = /^tool:[a-z_][a-z0-9_-]*(\([^)]*\))?$/; // mirrors harness ttsr.ts #parseToolScopeToken minus digit-led names; underscores allowed (MCP names carry them)
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---\n/;

/** Python repr()-style rendering for failure messages: strings single-quoted, absent fields None. */
function repr(value: string | undefined): string {
  return value === undefined ? "None" : `'${value}'`;
}

/** Python str.strip('"') semantics: strips ALL leading/trailing double quotes. */
function stripQuotes(value: string): string {
  return value.replace(/^"+/, "").replace(/"+$/, "");
}

/** Frontmatter body between the opening and closing `---` fences, or undefined when absent. */
export function extractFrontmatter(text: string): string | undefined {
  const m = FRONTMATTER_RE.exec(text);
  return m ? (m[1] ?? "") : undefined;
}

/** First-occurrence-wins `key: value` field map; values are trimmed and unquoted. */
export function parseFrontmatterFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of body.split("\n")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    if (key !== "" && !Object.hasOwn(fields, key)) {
      fields[key] = stripQuotes(line.slice(idx + 1).trim());
    }
  }
  return fields;
}

/** Scope list parsing: `a, b` / `[a, "b"]` -> ["a", "b"] (empty entries dropped). */
export function scopeItemsOf(scopeRaw: string): string[] {
  const stripped = scopeRaw.replace(/^[[\]]+/, "").replace(/[[\]]+$/, "");
  const items: string[] = [];
  for (const x of stripped.split(",")) {
    if (x.trim() === "") continue;
    items.push(stripQuotes(x.trim()));
  }
  return items;
}

/** Parse a condition field: YAML/JSON array of regex strings or a single regex string. */
function parseConditionField(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try {
      // YAML is a superset of JSON, so JSON arrays and YAML-only forms
      // (single-quoted strings, plain flow scalars) both parse here. A value
      // that is not a YAML flow sequence falls through and is validated as
      // one regex, exactly like a scalar condition.
      const parsed = parseYaml(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((x: unknown) => typeof x === "string") as string[];
      }
    } catch {
      // Not parseable as YAML — treat as plain string
    }
  }
  return [trimmed];
}

/** Condition validation: each pattern must compile as a valid regex. */
function validateCondition(fileName: string, cond: string): string[] {
  const failures: string[] = [];
  const patterns = parseConditionField(cond);
  for (const pattern of patterns) {
    try {
      new RegExp(pattern);
    } catch (e) {
      failures.push(
        `FAIL ${fileName}: condition does not compile as regex: ${(e as Error).message}`,
      );
    }
  }
  return failures;
}

/** All schema failures for one rule file, in the .sh's check order. */
export function validateRule(fileName: string, text: string): string[] {
  const stem = fileName.slice(0, -".md".length);
  const body = extractFrontmatter(text);
  if (body === undefined) return [`FAIL ${fileName}: missing frontmatter`];
  const failures: string[] = [];
  const fields = parseFrontmatterFields(body);
  if (fields.name !== stem) {
    failures.push(
      `FAIL ${fileName}: frontmatter name ${repr(fields.name)} != filename stem ${repr(stem)}`,
    );
  }
  if (!fields.description) failures.push(`FAIL ${fileName}: missing description`);
  if (!fields.condition) {
    failures.push(`FAIL ${fileName}: missing condition`);
  } else {
    failures.push(...validateCondition(fileName, fields.condition));
  }
  const postFm = text.replace(FRONTMATTER_RE, "").trim();
  if (postFm.length === 0) {
    failures.push(`FAIL ${fileName}: empty rule body after frontmatter`);
  }
  const items = scopeItemsOf(fields.scope ?? "");
  if (items.length === 0) {
    failures.push(`FAIL ${fileName}: missing/empty scope`);
  } else {
    for (const it of items) {
      if (!VALID_SCOPES.has(it) && !TOOL_SCOPE_RE.test(it)) {
        failures.push(`FAIL ${fileName}: invalid scope entry ${repr(it)}`);
      }
    }
  }
  return failures;
}

export interface SchemaResult {
  failures: string[];
  checked: number;
}

export function checkSchemaEntries(
  entries: ReadonlyArray<{ name: string; text: string }>,
): SchemaResult {
  const failures: string[] = [];
  let checked = 0;
  for (const { name, text } of entries) {
    if (!name.endsWith(".md")) continue;
    checked += 1;
    failures.push(...validateRule(name, text));
  }
  return { failures, checked };
}

export function checkRulesSchema(rulesDir: string): SchemaResult {
  const entries = readdirSync(rulesDir)
    .sort()
    .map((name) => ({ name, text: readFileSync(join(rulesDir, name), "utf8") }));
  return checkSchemaEntries(entries);
}

export function schemaSummary(result: SchemaResult): string {
  return `checked ${result.checked} rules, ${result.failures.length} failures`;
}

/**
 * Lines the installer dry-run prints mentioning `.omp/(agent/)?rules/` — one per
 * laid rule destination (dual install: agent/rules/ + rules/). Returns undefined
 * when scripts/install.ts does not exist yet, meaning: skip the laydown half.
 */
export async function countLaidDownRules(): Promise<number | undefined> {
  const installer = join(REPO_ROOT, "scripts", "install.ts");
  if (!existsSync(installer)) return undefined;
  const tmp = mkdtempSync(join(tmpdir(), "rules-check-"));
  try {
    const run = await spawnWithTimeout(
      [process.execPath, installer, "--dry-run", "--target", tmp],
      {
        cwd: REPO_ROOT,
        stdout: "pipe",
        stderr: "pipe",
        gate: "check-rules-sync (installer --dry-run)",
      },
    );
    // A timed-out installer laid down nothing worth counting, and the caller
    // ignores the exit code — returning a count here would read as a pass.
    if (!run.ok) throw new Error(formatTimeoutMessage(run.gate, run.timeoutMs));
    // The .sh pipes combined output through `grep -cE` (with `|| true`), so a
    // failed installer still has its partial output counted; the laid/expected
    // comparison below is what surfaces the failure.
    const laidLine = /\.omp\/(agent\/)?rules\//;
    return `${run.stdout}\n${run.stderr}`.split("\n").filter((line) => laidLine.test(line)).length;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Regular `.md` files directly under `dir`, sorted; [] when the dir is absent.
 * The installer only lays `.md` rules, so non-rule files are ignored on both
 * sides — an unshipped README in the rules dir is not a laydown regression.
 */
function listMdFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Byte-compare every shipped rule with its installed copy at each destination.
 * `destinations` pairs a human label (used in ERROR messages) with the path.
 * Returns one ERROR line per missing, stale or extra file; [] when in sync.
 */
export function compareInstalledRules(
  shippedDir: string,
  destinations: ReadonlyArray<readonly [label: string, dir: string]>,
): string[] {
  const shipped = listMdFiles(shippedDir);
  const shippedSet = new Set(shipped);
  const failures: string[] = [];
  for (const [label, dir] of destinations) {
    const installed = listMdFiles(dir);
    const installedSet = new Set(installed);
    for (const name of shipped) {
      const where = `${label}/${name}`;
      if (!installedSet.has(name)) {
        failures.push(`ERROR: installed rule missing: ${where}`);
      } else if (!readFileSync(join(shippedDir, name)).equals(readFileSync(join(dir, name)))) {
        failures.push(`ERROR: installed rule content stale: ${where}`);
      }
    }
    for (const name of installed) {
      if (!shippedSet.has(name)) {
        failures.push(`ERROR: extra installed rule: ${label}/${name}`);
      }
    }
  }
  return failures;
}

/**
 * Real-install the bundle into an isolated temp target, then byte-compare the
 * shipped rules with both laydown destinations. Returns ERROR lines, or
 * undefined when scripts/install.ts is absent (skip the content half).
 */
export async function checkInstalledRuleContents(): Promise<string[] | undefined> {
  const installer = join(REPO_ROOT, "scripts", "install.ts");
  if (!existsSync(installer)) return undefined;
  const tmp = mkdtempSync(join(tmpdir(), "rules-sync-content-"));
  try {
    const run = await spawnWithTimeout([process.execPath, installer, "--target", tmp], {
      cwd: REPO_ROOT,
      stdout: "ignore",
      stderr: "pipe",
      gate: "check-rules-sync (installer real install)",
    });
    if (!run.ok) throw new Error(formatTimeoutMessage(run.gate, run.timeoutMs));
    if (run.code !== 0) throw new Error(`installer exited ${run.code}: ${run.stderr.trim()}`);
    const omp = join(tmp, ".omp");
    return compareInstalledRules(join(REPO_ROOT, "plugins", "oh-my-pi-integration", "rules"), [
      ["agent/rules", join(omp, "agent", "rules")],
      ["rules", join(omp, "rules")],
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export async function main(argv: readonly string[] = []): Promise<number> {
  const json = argv.includes("--json");
  const schemaOnly = argv.includes("--schema-only");
  const rulesDir = join(REPO_ROOT, "plugins", "oh-my-pi-integration", "rules");
  let checked = 0;
  const say = (line: string): void => {
    if (!json) console.log(line);
  };
  const fail = (message: string, extra: Record<string, unknown> = {}): number => {
    if (json) {
      console.log(JSON.stringify({ ok: false, checked, failures: [], ...extra, error: message }));
    } else {
      console.error(message);
    }
    return 1;
  };
  say(`==> rules schema check (${rulesDir})`);
  let schema: SchemaResult;
  try {
    schema = checkRulesSchema(rulesDir);
  } catch {
    return fail("ERROR: rules schema broken");
  }
  checked = schema.checked;
  if (!json) {
    for (const failure of schema.failures) console.log(failure);
    console.log(schemaSummary(schema));
  }
  if (schema.failures.length > 0) {
    return fail("ERROR: rules schema broken", { failures: schema.failures });
  }

  let laid: number | undefined;
  let contentFailures: string[] | undefined;
  const expected = checked * 2;
  if (!schemaOnly) {
    say("==> rules laydown sync (installer dry-run)");
    try {
      laid = await countLaidDownRules();
    } catch (e) {
      return fail(`ERROR: ${e instanceof Error ? e.message : String(e)}`, { laid: null, expected });
    }
    if (laid === undefined) {
      say("    SKIP: scripts/install.ts not present yet — skipping laydown sync check");
    } else {
      say(`    shipped: ${checked}   laid: ${laid} (expected: ${expected})`);
      if (laid !== expected) {
        return fail(
          `ERROR: laid (${laid}) != expected (${expected}) — rules may not be dual-installed correctly`,
          { laid, expected },
        );
      }
    }
    say("==> installed rule contents (real install into temp target)");
    try {
      contentFailures = await checkInstalledRuleContents();
    } catch (e) {
      return fail(`ERROR: ${e instanceof Error ? e.message : String(e)}`, {
        laid: laid ?? null,
        expected,
      });
    }
    if (contentFailures === undefined) {
      say("    SKIP: scripts/install.ts not present yet — skipping installed-content check");
    } else {
      say(`    compared ${checked} rules at 2 destinations`);
      if (contentFailures.length > 0) {
        if (json) {
          return fail("ERROR: installed rule contents out of sync", {
            laid: laid ?? null,
            expected,
            contentFailures,
          });
        }
        for (const failure of contentFailures) console.error(failure);
        return 1;
      }
    }
  }
  if (json) {
    console.log(
      JSON.stringify({
        ok: true,
        checked,
        failures: [],
        laid: schemaOnly ? null : (laid ?? null),
        expected: schemaOnly ? null : expected,
        contentFailures: schemaOnly ? null : (contentFailures ?? []),
      }),
    );
    return 0;
  }
  console.log("==> rules bundle OK");
  return 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
