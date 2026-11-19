#!/usr/bin/env bun
// size-allow: 350
// check-shipment.ts — guard against shipping dev-only / non-runtime files into a
// profile. omp walks the plugin package tree and tries to load any *.ts it finds
// (hooks/pre, top-level agent/extensions). Shipping the unit tests
// (`__tests__/`) or leftover `.bak`/`.original` files breaks the profile:
//   * a test loaded as a hook/extension -> "Cannot use describe outside of the
//     test runner";
//   * a helper .ts at the top of agent/extensions (non-factory) -> "Extension
//     does not export a valid factory function".
//
// By default performs a real install into an isolated temp target via
// `bun scripts/install.ts --target <tmp>` and asserts the shipped tree contains
// no `__tests__` dirs, no `.bak`/`.original` files, and that the only
// top-level .ts under .omp/agent/extensions/ is the index.ts factory.
// `--dry-run` runs the same inspections against the source tree with no temp
// install; `--json` emits one machine-readable result object instead of text.
//
// TS port of scripts/check-shipment.sh. Deliberate differences from the .sh:
//   - invokes `bun scripts/install.ts` instead of `bash scripts/install.sh`;
//   - exits 1 with a clear ERROR when scripts/install.ts is missing (the .sh
//     relied on raw shell exit-127 noise);
//   - env `OMP_CHECKS_ROOT` overrides the repo root (test fixture support).

import {
  type Dirent,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { AGENT_PAYLOADS } from "./agent-payloads";
import { formatTimeoutMessage, spawnWithTimeout } from "./spawn-timeout";

const REPO_ROOT = process.env.OMP_CHECKS_ROOT ?? join(import.meta.dir, "..");

/** Recursive count of directories named `name` under root (find -type d -name). */
export function countDirsNamed(root: string, name: string): number {
  if (!existsSync(root)) return 0;
  let count = 0;
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (ent.name === name) count += 1;
      walk(join(dir, ent.name));
    }
  };
  walk(root);
  return count;
}

/** Recursive count of `*.bak` / `*.original` files under root (find -name tests). */
export function countLeftoverFiles(root: string): number {
  if (!existsSync(root)) return 0;
  let count = 0;
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) walk(join(dir, ent.name));
      else if (ent.isFile() && (ent.name.endsWith(".bak") || ent.name.endsWith(".original"))) {
        count += 1;
      }
    }
  };
  walk(root);
  return count;
}

/** Newline-joined sorted names of top-level `*.ts` files in dir (find -maxdepth 1). */
export function listTopLevelTs(dir: string): string {
  if (!existsSync(dir)) return "";
  return readdirSync(dir, { withFileTypes: true })
    .filter((ent) => ent.isFile() && ent.name.endsWith(".ts"))
    .map((ent) => ent.name)
    .sort()
    .join("\n");
}

/**
 * The only acceptable top-level .ts under .omp/agent/extensions/ is the index.ts
 * factory — anything else fails to load as an extension. Returns the .sh's
 * failure message, or undefined when the listing is clean.
 */
export function topLevelTsError(tops: string): string | undefined {
  if (tops === "index.ts") return undefined;
  return `non-factory .ts at top of agent/extensions (would fail to load): ${tops}`;
}

/**
 * Relative imports in *.ts under root that do not resolve to a shipped file
 * (exact, +".ts", or +"/index.ts"). Catches payload-manifest drift: a module
 * imported by a shipped file but missing from the installer's AGENT_PAYLOADS
 * fails omp's extension load at runtime ("Cannot find module ... imported
 * from ..."), killing every extension behind the entry. Bare and node:
 * specifiers are ignored — only the relative graph is checked. `?mtime=`
 * cache-bust suffixes are stripped before resolution.
 */
export function unresolvedImports(root: string): string[] {
  if (!existsSync(root)) return [];
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && ent.name.endsWith(".ts")) files.push(p);
    }
  };
  walk(root);
  const IMPORT_RE =
    /\bfrom\s+["'](\.[^"']+)["']|\bimport\s*\(\s*["'](\.[^"']+)["']|\bimport\s+["'](\.[^"']+)["']/g;
  const unresolved: string[] = [];
  for (const file of files) {
    const rel = relative(root, file);
    for (const m of readFileSync(file, "utf8").matchAll(IMPORT_RE)) {
      const spec = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\?.*$/, "");
      const base = resolve(dirname(file), spec);
      const resolved = [base, `${base}.ts`, join(base, "index.ts")].some(
        (c) => existsSync(c) && statSync(c).isFile(),
      );
      if (!resolved) unresolved.push(`${rel} -> ${spec}`);
    }
  }
  return unresolved.sort();
}

function fail(message: string): number {
  console.error(`ERROR: ${message}`);
  return 1;
}

/** Collect .ts files from one directory, skipping __tests__ subdirs. */
function collectTsFiles(dir: string, results: string[]): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "__tests__") continue;
      collectTsFiles(full, results);
    } else if (ent.isFile() && ent.name.endsWith(".ts")) {
      results.push(full);
    }
  }
}

/** Walk a directory tree for .ts files, excluding __tests__ dirs. */
function walkTsFiles(root: string): string[] {
  const results: string[] = [];
  collectTsFiles(root, results);
  return results;
}

/**
 * Verify AGENT_PAYLOADS completeness: every .ts source under the plugin's
 * extensions/ tree must be listed, and every listed entry must point at an
 * existing source file.
 */
export function checkPayloadCompleteness(root: string = REPO_ROOT): string[] {
  const failures: string[] = [];
  const pluginDir = join(root, "plugins", "oh-my-pi-integration");
  const extDir = join(pluginDir, "extensions");
  if (!existsSync(extDir)) {
    return [`extensions/ directory not found at ${extDir}`];
  }

  const srcFiles = walkTsFiles(extDir).sort();
  const listedSrcs = new Set(AGENT_PAYLOADS.map(([src]) => src));

  // 1) Every source file must be listed in AGENT_PAYLOADS
  for (const absPath of srcFiles) {
    const rel = relative(pluginDir, absPath).replace(/\\/g, "/");
    if (!listedSrcs.has(rel)) {
      failures.push(`source file not in AGENT_PAYLOADS: ${rel}`);
    }
  }

  // 2) Every listed entry must point at an existing source
  for (const [src] of AGENT_PAYLOADS) {
    const absPath = join(pluginDir, src);
    if (!existsSync(absPath)) {
      failures.push(`AGENT_PAYLOADS entry points at non-existent source: ${src}`);
    }
  }

  return failures;
}

/** Machine-readable result emitted by `--json`. */
export interface ShipmentJson {
  ok: boolean;
  dryRun: boolean;
  testsDirs: number;
  leftoverFiles: number;
  topLevelTs: string[];
  danglingImports: string[];
  payloadFailures: string[];
  errors: string[];
}

interface Findings {
  testsDirs: number;
  leftoverFiles: number;
  topLevelTs: string;
  danglingImports: string[];
}

function emptyFindings(): Findings {
  return { testsDirs: 0, leftoverFiles: 0, topLevelTs: "", danglingImports: [] };
}

/** Run the four shipped-tree inspections over one set of source/install paths. */
function inspectShipment(testsRoot: string, pkgDir: string, extDir: string): Findings {
  return {
    testsDirs: countDirsNamed(testsRoot, "__tests__"),
    leftoverFiles: countLeftoverFiles(pkgDir),
    topLevelTs: listTopLevelTs(extDir),
    danglingImports: [
      ...new Set([...unresolvedImports(extDir), ...unresolvedImports(pkgDir)]),
    ].sort(),
  };
}

function printFindings(f: Findings): void {
  console.log(`    __tests__ dirs shipped: ${f.testsDirs}`);
  console.log(`    .bak/.original shipped: ${f.leftoverFiles}`);
  console.log(
    `    top-level agent/extensions .ts: ${f.topLevelTs === "" ? "<none>" : f.topLevelTs}`,
  );
  console.log(`    unresolved relative imports: ${f.danglingImports.length}`);
}

/** Build the single JSON object and the human-readable failure reasons. */
function buildReport(
  f: Findings,
  dryRun: boolean,
  payloadFailures: string[],
  hardError?: string,
): ShipmentJson {
  const errors: string[] = [];
  if (hardError !== undefined) errors.push(hardError);
  if (f.testsDirs !== 0) {
    errors.push(`dev unit tests shipped into profile (${f.testsDirs} __tests__ dirs)`);
  }
  if (f.leftoverFiles !== 0) errors.push("backup/leftover files shipped into plugin package");
  const topError = topLevelTsError(f.topLevelTs);
  if (topError !== undefined) errors.push(topError);
  if (f.danglingImports.length !== 0) {
    errors.push(
      `dangling relative import(s) in shipped trees:\n      ${f.danglingImports.join("\n      ")}`,
    );
  }
  if (payloadFailures.length !== 0) {
    errors.push(`AGENT_PAYLOADS incomplete:\n      ${payloadFailures.join("\n      ")}`);
  }
  return {
    ok: errors.length === 0,
    dryRun,
    testsDirs: f.testsDirs,
    leftoverFiles: f.leftoverFiles,
    topLevelTs: f.topLevelTs === "" ? [] : f.topLevelTs.split("\n"),
    danglingImports: f.danglingImports,
    payloadFailures,
    errors,
  };
}

function emitJson(report: ShipmentJson): number {
  console.log(JSON.stringify(report));
  return report.ok ? 0 : 1;
}

export async function main(argv: readonly string[] = []): Promise<number> {
  const dryRun = argv.includes("--dry-run");
  const json = argv.includes("--json");
  const pluginSrc = join(REPO_ROOT, "plugins", "oh-my-pi-integration");
  const extSrc = join(pluginSrc, "extensions");

  // Dry run: inspect the source tree directly — no temp target, no installer.
  if (dryRun) {
    const f = inspectShipment(pluginSrc, pluginSrc, extSrc);
    // The installer prunes __tests__ dirs during laydown; dry-run emulates the
    // shipped tree, so dev tests in the source tree are not a finding here.
    f.testsDirs = 0;
    const report = buildReport(f, true, []);
    if (json) return emitJson(report);
    console.log("==> shipment check (DRY RUN — source tree, no install)");
    printFindings(f);
    if (!report.ok) {
      for (const e of report.errors) console.error(`ERROR: ${e}`);
      return 1;
    }
    console.log("==> shipment check OK (dry run)");
    return 0;
  }

  const tmp = mkdtempSync(join(tmpdir(), "ship-check-"));
  try {
    if (!json) console.log(`==> shipment check (install into ${tmp})`);
    const installer = join(REPO_ROOT, "scripts", "install.ts");
    if (!existsSync(installer)) {
      const msg = "scripts/install.ts not found — cannot run the shipment check";
      if (json) return emitJson(buildReport(emptyFindings(), false, [], msg));
      return fail(msg);
    }
    const run = await spawnWithTimeout([process.execPath, installer, "--target", tmp], {
      cwd: REPO_ROOT,
      stdout: "ignore",
      stderr: "inherit",
      gate: "check-shipment (installer)",
    });
    if (!run.ok) {
      const msg = formatTimeoutMessage(run.gate, run.timeoutMs);
      if (json) return emitJson(buildReport(emptyFindings(), false, [], msg));
      return fail(msg);
    }
    if (run.code !== 0) {
      if (json) {
        return emitJson(buildReport(emptyFindings(), false, [], `installer exited ${run.code}`));
      }
      return run.code;
    }

    const ompDir = join(tmp, ".omp");
    const instPkg = join(ompDir, "plugins", "node_modules", "oh-my-pi-integration");
    const instExt = join(ompDir, "agent", "extensions");
    const f = inspectShipment(ompDir, instPkg, instExt);
    const payloadFailures = checkPayloadCompleteness();
    const report = buildReport(f, false, payloadFailures);

    if (json) return emitJson(report);
    printFindings(f);
    if (f.testsDirs !== 0) {
      return fail(`dev unit tests shipped into profile (${f.testsDirs} __tests__ dirs)`);
    }
    if (!existsSync(instPkg)) return fail(`plugin package not installed at ${instPkg}`);
    if (f.leftoverFiles !== 0) return fail("backup/leftover files shipped into plugin package");
    const topsError = topLevelTsError(f.topLevelTs);
    if (topsError !== undefined) return fail(topsError);
    if (f.danglingImports.length !== 0) {
      return fail(
        `dangling relative import(s) in shipped trees:\n      ${f.danglingImports.join("\n      ")}`,
      );
    }
    if (payloadFailures.length !== 0) {
      return fail(`AGENT_PAYLOADS incomplete:\n      ${payloadFailures.join("\n      ")}`);
    }
    console.log("==> shipment check OK");
    return 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
