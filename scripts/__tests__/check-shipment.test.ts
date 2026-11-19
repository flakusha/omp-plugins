import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkPayloadCompleteness,
  countDirsNamed,
  countLeftoverFiles,
  listTopLevelTs,
  topLevelTsError,
  unresolvedImports,
} from "../check-shipment";
import { runCli } from "./cli";

const installerLanded = existsSync(join(import.meta.dir, "..", "..", "scripts", "install.ts"));

describe("countDirsNamed", () => {
  test("counts matching dirs recursively and tolerates a missing root", () => {
    const root = mkdtempSync(join(tmpdir(), "shipment-test-"));
    try {
      mkdirSync(join(root, "a", "__tests__"), { recursive: true });
      mkdirSync(join(root, "__tests__", "deeper"), { recursive: true });
      mkdirSync(join(root, "plain"), { recursive: true });
      expect(countDirsNamed(root, "__tests__")).toBe(2);
      expect(countDirsNamed(join(root, "missing"), "__tests__")).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("countLeftoverFiles", () => {
  test("counts *.bak and *.original files only", () => {
    const root = mkdtempSync(join(tmpdir(), "shipment-test-"));
    try {
      mkdirSync(join(root, "sub"), { recursive: true });
      writeFileSync(join(root, "x.bak"), "");
      writeFileSync(join(root, "sub", "y.original"), "");
      writeFileSync(join(root, "keep.ts"), "");
      writeFileSync(join(root, "notes.backup"), "");
      expect(countLeftoverFiles(root)).toBe(2);
      expect(countLeftoverFiles(join(root, "missing"))).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("listTopLevelTs", () => {
  test("lists only top-level .ts files, sorted; empty for a missing dir", () => {
    const root = mkdtempSync(join(tmpdir(), "shipment-test-"));
    try {
      mkdirSync(join(root, "sub"), { recursive: true });
      writeFileSync(join(root, "b.ts"), "");
      writeFileSync(join(root, "a.ts"), "");
      writeFileSync(join(root, "sub", "c.ts"), "");
      writeFileSync(join(root, "d.md"), "");
      expect(listTopLevelTs(root)).toBe("a.ts\nb.ts");
      expect(listTopLevelTs(join(root, "missing"))).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("topLevelTsError", () => {
  test("accepts only the index.ts factory listing", () => {
    expect(topLevelTsError("index.ts")).toBeUndefined();
    expect(topLevelTsError("")).toContain("non-factory .ts at top of agent/extensions");
    expect(topLevelTsError("helper.ts\nindex.ts")).toContain("helper.ts");
  });
});

describe("unresolvedImports", () => {
  // Resource contract: each test owns a unique mkdtempSync dir, removed in
  // finally — parallel-safe, no shared state, no ordering dependence.
  test("resolves extensionless, .ts, and index targets; ignores bare and node: specifiers", () => {
    const root = mkdtempSync(join(tmpdir(), "ship-closure-ok-"));
    try {
      mkdirSync(join(root, "sub"), { recursive: true });
      writeFileSync(
        join(root, "a.ts"),
        'import { b } from "./b";\nimport "./c";\nimport { d } from "./d.ts";\nimport x from "bare-pkg";\nimport fs from "node:fs";\n',
      );
      writeFileSync(join(root, "b.ts"), "");
      mkdirSync(join(root, "c"), { recursive: true });
      writeFileSync(join(root, "c", "index.ts"), "");
      writeFileSync(join(root, "d.ts"), "");
      expect(unresolvedImports(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("lists dangling static and dynamic relative imports, mtime suffix stripped", () => {
    const root = mkdtempSync(join(tmpdir(), "ship-closure-bad-"));
    try {
      writeFileSync(
        join(root, "a.ts"),
        'import { g } from "./gone";\nconst m = await import("./alsogone?mtime=1");\n',
      );
      writeFileSync(join(root, "deep.ts"), 'import "../missing";\n');
      expect(unresolvedImports(root)).toEqual([
        "a.ts -> ./alsogone",
        "a.ts -> ./gone",
        "deep.ts -> ../missing",
      ]);
      expect(unresolvedImports(join(root, "missing-dir"))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("detects dangling imports in nested subdirs (hooks/pre scope)", () => {
    const root = mkdtempSync(join(tmpdir(), "ship-closure-hooks-"));
    try {
      // Simulate the plugin package layout: hooks/pre/*.ts with a dangling import
      const hooksDir = join(root, "hooks", "pre");
      mkdirSync(hooksDir, { recursive: true });
      writeFileSync(
        join(hooksDir, "git-giwt-reroute.ts"),
        'import { resolveGiwtConfig } from "../../extensions/util/giwt-resolve";\n',
      );
      // The import target doesn't exist — this is the G2 scenario
      expect(unresolvedImports(root)).toEqual([
        "hooks/pre/git-giwt-reroute.ts -> ../../extensions/util/giwt-resolve",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("checkPayloadCompleteness", () => {
  test("fails when a source file is missing from AGENT_PAYLOADS", () => {
    const root = mkdtempSync(join(tmpdir(), "payload-test-"));
    try {
      const extDir = join(root, "plugins", "oh-my-pi-integration", "extensions");
      mkdirSync(extDir, { recursive: true });
      writeFileSync(join(extDir, "new-file.ts"), "export {};\n");
      const failures = checkPayloadCompleteness(root);
      expect(failures.some((f) => f.includes("new-file.ts"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("fails when AGENT_PAYLOADS entries point at non-existent sources", () => {
    const root = mkdtempSync(join(tmpdir(), "payload-test-"));
    try {
      const extDir = join(root, "plugins", "oh-my-pi-integration", "extensions");
      mkdirSync(extDir, { recursive: true });
      // Create only one file — all other AGENT_PAYLOADS entries will be dangling
      writeFileSync(join(extDir, "index.ts"), "export {};\n");
      const failures = checkPayloadCompleteness(root);
      expect(failures.length).toBeGreaterThan(0);
      expect(failures.some((f) => f.includes("non-existent source"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("passes on the real repo (all sources listed, all entries exist)", () => {
    const failures = checkPayloadCompleteness();
    expect(failures).toEqual([]);
  });
});

describe("check-shipment CLI", () => {
  test("errors clearly when the installer is missing", async () => {
    const root = mkdtempSync(join(tmpdir(), "shipment-cli-test-"));
    try {
      const r = await runCli("check-shipment.ts", [], { root });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("ERROR: scripts/install.ts not found");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.skipIf(!installerLanded)(
    "installs into a temp target from the real repo and ships a clean profile",
    async () => {
      const r = await runCli("check-shipment.ts");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("    __tests__ dirs shipped: 0");
      expect(r.stdout).toContain("    .bak/.original shipped: 0");
      expect(r.stdout).toContain("    top-level agent/extensions .ts: index.ts");
      expect(r.stdout).toContain("==> shipment check OK");
    },
    180_000,
  );
});

describe("check-shipment --dry-run / --json", () => {
  const makeSourceRoot = (): string => {
    const root = mkdtempSync(join(tmpdir(), "shipment-flags-"));
    const ext = join(root, "plugins", "oh-my-pi-integration", "extensions");
    mkdirSync(ext, { recursive: true });
    writeFileSync(join(ext, "index.ts"), "export {};\n");
    return root;
  };

  test("dry-run inspects the source tree without requiring an installer", async () => {
    const root = makeSourceRoot();
    try {
      // No scripts/install.ts under root — a real install would fail here.
      const r = await runCli("check-shipment.ts", ["--dry-run"], { root });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("DRY RUN");
      expect(r.stdout).toContain("    __tests__ dirs shipped: 0");
      expect(r.stdout).toContain("    .bak/.original shipped: 0");
      expect(r.stdout).toContain("    top-level agent/extensions .ts: index.ts");
      expect(r.stdout).toContain("==> shipment check OK (dry run)");
      expect(r.stderr).not.toContain("install.ts not found");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("dry-run exits nonzero on source-tree findings", async () => {
    const root = makeSourceRoot();
    try {
      const backup = join(root, "plugins", "oh-my-pi-integration", "index.ts.bak");
      writeFileSync(backup, "export {};\n");
      const r = await runCli("check-shipment.ts", ["--dry-run"], { root });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("backup/leftover files shipped");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("--json emits one parseable report with ok/fail and per-check fields", async () => {
    const root = makeSourceRoot();
    try {
      const okRun = await runCli("check-shipment.ts", ["--dry-run", "--json"], { root });
      expect(okRun.code).toBe(0);
      const ok = JSON.parse(okRun.stdout);
      expect(ok.ok).toBe(true);
      expect(ok.dryRun).toBe(true);
      expect(ok.testsDirs).toBe(0);
      expect(ok.leftoverFiles).toBe(0);
      expect(ok.topLevelTs).toEqual(["index.ts"]);
      expect(ok.danglingImports).toEqual([]);
      expect(ok.errors).toEqual([]);

      writeFileSync(
        join(root, "plugins", "oh-my-pi-integration", "extensions", "index.ts"),
        'import "./missing";\n',
      );
      const badRun = await runCli("check-shipment.ts", ["--dry-run", "--json"], { root });
      expect(badRun.code).toBe(1);
      const bad = JSON.parse(badRun.stdout);
      expect(bad.ok).toBe(false);
      expect(bad.dryRun).toBe(true);
      expect(bad.danglingImports).toContain("index.ts -> ./missing");
      expect(bad.errors.length).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("--json reports installer errors as a JSON object", async () => {
    const root = mkdtempSync(join(tmpdir(), "shipment-json-err-"));
    try {
      const r = await runCli("check-shipment.ts", ["--json"], { root });
      expect(r.code).toBe(1);
      const report = JSON.parse(r.stdout);
      expect(report.ok).toBe(false);
      expect(report.dryRun).toBe(false);
      expect(report.errors.join(" ")).toContain("install.ts not found");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.skipIf(!installerLanded)(
    "--json on the real repo emits a single ok report after the install",
    async () => {
      const r = await runCli("check-shipment.ts", ["--json"]);
      expect(r.code).toBe(0);
      const report = JSON.parse(r.stdout);
      expect(report.ok).toBe(true);
      expect(report.dryRun).toBe(false);
      expect(report.testsDirs).toBe(0);
      expect(report.errors).toEqual([]);
    },
    180_000,
  );
});

describe("check-shipment main() install paths and error aggregation", () => {
  // Resource contract: each test owns a unique mkdtemp root and its fake installer; roots are
  // removed in finally. No shared state, so any test passes alone or in any parallel order.
  /** Fixture installer that lays a minimal shipped tree plus one custom setup snippet. */
  const shipmentInstaller = (setup: string): string => `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const target = argv[argv.indexOf("--target") + 1] ?? "";
const omp = join(target, ".omp");
const instPkg = join(omp, "plugins", "node_modules", "oh-my-pi-integration");
const instExt = join(omp, "agent", "extensions");
mkdirSync(instPkg, { recursive: true });
mkdirSync(instExt, { recursive: true });
writeFileSync(join(instExt, "index.ts"), "export {};");
${setup}
process.exit(0);
`;

  const withInstaller = (root: string, body: string): void => {
    const dir = join(root, "scripts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "install.ts"), body);
  };

  test("dry-run ignores source __tests__ dirs but aggregates every real finding in JSON", async () => {
    const root = mkdtempSync(join(tmpdir(), "ship-dry-agg-"));
    try {
      const plugin = join(root, "plugins", "oh-my-pi-integration");
      const ext = join(plugin, "extensions");
      mkdirSync(ext, { recursive: true });
      writeFileSync(join(ext, "index.ts"), "export {};");
      mkdirSync(join(ext, "__tests__"), { recursive: true });
      writeFileSync(join(ext, "__tests__", "index.test.ts"), "test();");
      mkdirSync(join(plugin, "__tests__"), { recursive: true });
      writeFileSync(join(plugin, "__tests__", "x.ts"), "export {};");

      const clean = await runCli("check-shipment.ts", ["--dry-run", "--json"], { root });
      expect(clean.code).toBe(0);
      const cleanReport = JSON.parse(clean.stdout);
      expect(cleanReport.ok).toBe(true);
      expect(cleanReport.testsDirs).toBe(0);
      expect(cleanReport.errors).toEqual([]);

      writeFileSync(join(plugin, "leftover.ts.bak"), "export {};");
      writeFileSync(join(ext, "helper.ts"), "export {};");
      writeFileSync(join(ext, "index.ts"), 'import "./missing";');

      const bad = await runCli("check-shipment.ts", ["--dry-run", "--json"], { root });
      expect(bad.code).toBe(1);
      const report = JSON.parse(bad.stdout);
      expect(report.ok).toBe(false);
      expect(report.testsDirs).toBe(0);
      expect(report.leftoverFiles).toBe(1);
      expect(report.topLevelTs).toEqual(["helper.ts", "index.ts"]);
      expect(report.danglingImports).toContain("index.ts -> ./missing");
      expect(report.errors).toHaveLength(3);
      expect(report.errors[0]).toContain("backup/leftover files shipped");
      expect(report.errors[1]).toContain("non-factory .ts at top of agent/extensions");
      expect(report.errors[2]).toContain("dangling relative import(s)");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("dry-run flags a missing extensions/ directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "ship-noext-"));
    try {
      const r = await runCli("check-shipment.ts", ["--dry-run", "--json"], { root });
      expect(r.code).toBe(1);
      const report = JSON.parse(r.stdout);
      expect(report.ok).toBe(false);
      expect(report.topLevelTs).toEqual([]);
      expect(report.errors.join(" ")).toContain("non-factory .ts at top of agent/extensions");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("install mode reports each shipped-tree finding via fail()", async () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      [
        "tests",
        shipmentInstaller(`mkdirSync(join(omp, "__tests__"), { recursive: true });`),
        "dev unit tests shipped into profile",
      ],
      [
        "leftover",
        shipmentInstaller(`writeFileSync(join(instPkg, "old.bak"), "x");`),
        "backup/leftover files shipped",
      ],
      [
        "top",
        shipmentInstaller(`writeFileSync(join(instExt, "helper.ts"), "export {};");`),
        "non-factory .ts at top",
      ],
      [
        "dangling",
        shipmentInstaller(`writeFileSync(join(instExt, "index.ts"), 'import "./gone";');`),
        "dangling relative import(s)",
      ],
    ];
    for (const [name, body, expected] of cases) {
      const root = mkdtempSync(join(tmpdir(), `ship-fail-${name}-`));
      try {
        withInstaller(root, body);
        const r = await runCli("check-shipment.ts", [], { root });
        expect(r.code, name).toBe(1);
        expect(r.stderr, name).toContain(expected);
        expect(r.stdout, name).toContain("__tests__ dirs shipped:");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 60_000);

  test("install mode fails clearly when the plugin package was not installed", async () => {
    const root = mkdtempSync(join(tmpdir(), "ship-nopkg-"));
    try {
      withInstaller(root, "process.exit(0);");
      const r = await runCli("check-shipment.ts", [], { root });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("plugin package not installed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a failing installer is reported as JSON and by its exit code in text mode", async () => {
    const root = mkdtempSync(join(tmpdir(), "ship-badinstall-"));
    try {
      withInstaller(root, 'console.error("boom"); process.exit(3);');
      const json = await runCli("check-shipment.ts", ["--json"], { root });
      expect(json.code).toBe(1);
      const report = JSON.parse(json.stdout);
      expect(report.ok).toBe(false);
      expect(report.testsDirs).toBe(0);
      expect(report.errors.join(" ")).toContain("installer exited 3");

      const text = await runCli("check-shipment.ts", [], { root });
      expect(text.code).toBe(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a real install aggregates AGENT_PAYLOADS failures in JSON and text", async () => {
    const root = mkdtempSync(join(tmpdir(), "ship-payload-"));
    try {
      withInstaller(root, shipmentInstaller(""));
      const json = await runCli("check-shipment.ts", ["--json"], { root });
      expect(json.code).toBe(1);
      const report = JSON.parse(json.stdout);
      expect(report.ok).toBe(false);
      expect(report.dryRun).toBe(false);
      expect(report.payloadFailures.length).toBeGreaterThan(0);
      expect(report.errors.join(" ")).toContain("AGENT_PAYLOADS incomplete");

      const text = await runCli("check-shipment.ts", [], { root });
      expect(text.code).toBe(1);
      expect(text.stderr).toContain("AGENT_PAYLOADS incomplete");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
