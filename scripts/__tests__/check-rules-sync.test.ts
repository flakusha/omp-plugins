import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkRulesSchema,
  checkSchemaEntries,
  compareInstalledRules,
  extractFrontmatter,
  parseFrontmatterFields,
  schemaSummary,
  scopeItemsOf,
  validateRule,
} from "../check-rules-sync";
import { runCli } from "./cli";

const VALID_RULE = `---
name: sample-rule
description: Keeps sample rules deterministic
condition: "some condition text"
scope: [text, "thinking", tool:git(status)]
---
body text
`;

/** Rule text whose `name:` field defaults to the filename stem, per the contract. */
const ruleText = (stem: string, overrides: Record<string, string> = {}): string => {
  const fields = {
    name: stem,
    description: "Keeps sample rules deterministic",
    condition: "some condition",
    scope: "[text]",
    ...overrides,
  };
  const body = Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  return `---\n${body}\n---\nbody text\n`;
};

describe("extractFrontmatter", () => {
  test("returns the body between the fences", () => {
    expect(extractFrontmatter(VALID_RULE)).toBe(
      `name: sample-rule\ndescription: Keeps sample rules deterministic\ncondition: "some condition text"\nscope: [text, "thinking", tool:git(status)]`,
    );
  });

  test("returns undefined when the file does not start with a frontmatter block", () => {
    expect(extractFrontmatter("no fences here\n")).toBeUndefined();
    expect(extractFrontmatter(`---\n---\n`)).toBeUndefined(); // no body line between fences
    expect(extractFrontmatter(`\n---\nx: 1\n---\n`)).toBeUndefined(); // must start at offset 0
  });
});

describe("parseFrontmatterFields", () => {
  test("first occurrence wins and values are trimmed and unquoted", () => {
    expect(parseFrontmatterFields(`name: a\nname: b\ndescription: "quoted"`)).toEqual({
      name: "a",
      description: "quoted",
    });
  });

  test("skips lines without a colon", () => {
    expect(parseFrontmatterFields("just text\nname: a")).toEqual({ name: "a" });
  });
});

describe("scopeItemsOf", () => {
  test("parses bare, quoted and bracketed lists", () => {
    expect(scopeItemsOf(`[text, "thinking"]`)).toEqual(["text", "thinking"]);
    expect(scopeItemsOf(`text, thinking`)).toEqual(["text", "thinking"]);
    expect(scopeItemsOf(`[[text]]`)).toEqual(["text"]);
  });

  test("drops empty entries but keeps quote-only entries (python strip parity)", () => {
    expect(scopeItemsOf(`[text,,thinking]`)).toEqual(["text", "thinking"]);
    expect(scopeItemsOf(`[""]`)).toEqual([""]);
  });
});

describe("validateRule", () => {
  test("accepts a fully-formed rule", () => {
    expect(validateRule("sample-rule.md", VALID_RULE)).toEqual([]);
  });

  test("flags missing frontmatter", () => {
    expect(validateRule("sample-rule.md", "no fences here\n")).toEqual([
      "FAIL sample-rule.md: missing frontmatter",
    ]);
  });

  test("flags a name that differs from the filename stem", () => {
    expect(validateRule("sample-rule.md", ruleText("sample-rule", { name: "other" }))).toEqual([
      "FAIL sample-rule.md: frontmatter name 'other' != filename stem 'sample-rule'",
    ]);
  });

  test("renders an absent name python-style as None", () => {
    const text = `---\ndescription: d\ncondition: c\nscope: [text]\n---\nbody\n`;
    expect(validateRule("sample-rule.md", text)).toEqual([
      "FAIL sample-rule.md: frontmatter name None != filename stem 'sample-rule'",
    ]);
  });

  test("flags missing description, condition and scope", () => {
    expect(validateRule("s.md", ruleText("s", { description: "" }))).toEqual([
      "FAIL s.md: missing description",
    ]);
    expect(validateRule("s.md", ruleText("s", { condition: "" }))).toEqual([
      "FAIL s.md: missing condition",
    ]);
    expect(validateRule("s.md", ruleText("s", { scope: "[]" }))).toEqual([
      "FAIL s.md: missing/empty scope",
    ]);
  });

  test("accepts tool scopes with optional patterns and rejects the rest", () => {
    expect(validateRule("s.md", ruleText("s", { scope: "[tool:bash, tool:git(rm -rf)]" }))).toEqual(
      [],
    );
    expect(validateRule("s.md", ruleText("s", { scope: "[audio]" }))).toEqual([
      "FAIL s.md: invalid scope entry 'audio'",
    ]);
    expect(validateRule("s.md", ruleText("s", { scope: "[tool:Bash]" }))).toEqual([
      "FAIL s.md: invalid scope entry 'tool:Bash'",
    ]);
    expect(validateRule("s.md", ruleText("s", { scope: "[tool:1bash]" }))).toEqual([
      "FAIL s.md: invalid scope entry 'tool:1bash'",
    ]);
    expect(validateRule("s.md", ruleText("s", { scope: "[tool:bash(o]" }))).toEqual([
      "FAIL s.md: invalid scope entry 'tool:bash(o'",
    ]);
  });

  test("emits failures in the .sh check order", () => {
    const text = `---\nname: other\nscope: []\n---\nbody\n`;
    expect(validateRule("x.md", text)).toEqual([
      "FAIL x.md: frontmatter name 'other' != filename stem 'x'",
      "FAIL x.md: missing description",
      "FAIL x.md: missing condition",
      "FAIL x.md: missing/empty scope",
    ]);
  });

  test("flags a condition that does not compile as regex", () => {
    const text = ruleText("s", { condition: "(unclosed" });
    const failures = validateRule("s.md", text);
    expect(failures.some((f) => f.includes("does not compile as regex"))).toBe(true);
  });

  test("accepts a condition with bare .* (valid regex)", () => {
    const text = ruleText("s", { condition: ".*dangerous" });
    expect(validateRule("s.md", text)).toEqual([]);
  });

  test("accepts a condition with unanchored lookahead (valid regex)", () => {
    const text = ruleText("s", { condition: "(?=foo)" });
    expect(validateRule("s.md", text)).toEqual([]);
  });

  test("accepts a condition with greedy [\\s\\S]* lead (valid regex)", () => {
    const text = ruleText("s", { condition: "(?=[\\s\\S]*foo)" });
    expect(validateRule("s.md", text)).toEqual([]);
  });

  test("flags an empty rule body after frontmatter", () => {
    const text = `---\nname: s\ndescription: d\ncondition: c\nscope: [text]\n---\n\n`;
    const failures = validateRule("s.md", text);
    expect(failures.some((f) => f.includes("empty rule body"))).toBe(true);
  });

  test("accepts a well-formed condition", () => {
    const text = ruleText("s", { condition: "^foo\\d+$" });
    expect(validateRule("s.md", text)).toEqual([]);
  });

  test("accepts a JSON array of valid regex patterns", () => {
    const text = ruleText("s", { condition: '["^foo", "bar$"]' });
    expect(validateRule("s.md", text)).toEqual([]);
  });

  test("flags an invalid pattern inside a JSON array condition", () => {
    const text = ruleText("s", { condition: '["^foo", "(unclosed"]' });
    const failures = validateRule("s.md", text);
    expect(failures.some((f) => f.includes("does not compile as regex"))).toBe(true);
  });

  test("accepts a JSON array condition whose elements carry regex escapes", () => {
    const condition = String.raw`["user\\.name=", "--author=", "commit\\.gpgsign\\s*=\\s*false"]`;
    expect(validateRule("s.md", ruleText("s", { condition }))).toEqual([]);
  });

  test("accepts a single-quoted YAML array condition with literal regex escapes", () => {
    const condition = String.raw`['^(?=[\s\S]*foo)', 'commit\.gpgsign\s*=\s*false']`;
    expect(validateRule("s.md", ruleText("s", { condition }))).toEqual([]);
  });

  test("flags an invalid pattern inside a single-quoted YAML array condition", () => {
    const condition = String.raw`['^foo', '(unclosed']`;
    const failures = validateRule("s.md", ruleText("s", { condition }));
    expect(failures.some((f) => f.includes("does not compile as regex"))).toBe(true);
  });
});

describe("checkSchemaEntries / schemaSummary", () => {
  test("counts every .md, skips other files, reports failures", () => {
    const result = checkSchemaEntries([
      { name: "sample-rule.md", text: VALID_RULE },
      { name: "README.txt", text: "garbage" },
      { name: "b.md", text: "no frontmatter" },
    ]);
    expect(result.checked).toBe(2);
    expect(result.failures).toEqual(["FAIL b.md: missing frontmatter"]);
    expect(schemaSummary(result)).toBe("checked 2 rules, 1 failures");
  });
});

describe("compareInstalledRules", () => {
  /** Fixture: a shipped dir plus both laydown destinations, initially empty. */
  const fixture = (): {
    root: string;
    shipped: string;
    agentDest: string;
    rootDest: string;
    dests: ReadonlyArray<readonly [string, string]>;
  } => {
    const root = mkdtempSync(join(tmpdir(), "rules-content-test-"));
    const shipped = join(root, "shipped");
    const agentDest = join(root, "agent", "rules");
    const rootDest = join(root, "rules");
    mkdirSync(shipped, { recursive: true });
    mkdirSync(agentDest, { recursive: true });
    mkdirSync(rootDest, { recursive: true });
    return {
      root,
      shipped,
      agentDest,
      rootDest,
      dests: [
        ["agent/rules", agentDest],
        ["rules", rootDest],
      ],
    };
  };

  test("matching copies at both destinations pass", () => {
    const { root, shipped, agentDest, rootDest, dests } = fixture();
    try {
      writeFileSync(join(shipped, "a.md"), "alpha");
      writeFileSync(join(agentDest, "a.md"), "alpha");
      writeFileSync(join(rootDest, "a.md"), "alpha");
      expect(compareInstalledRules(shipped, dests)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("stale installed content fails, naming the file and destination", () => {
    const { root, shipped, agentDest, rootDest, dests } = fixture();
    try {
      writeFileSync(join(shipped, "a.md"), "alpha");
      writeFileSync(join(agentDest, "a.md"), "alpha");
      writeFileSync(join(rootDest, "a.md"), "STALE");
      expect(compareInstalledRules(shipped, dests)).toEqual([
        "ERROR: installed rule content stale: rules/a.md",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a missing destination directory fails", () => {
    const { root, shipped, agentDest, rootDest, dests } = fixture();
    try {
      writeFileSync(join(shipped, "a.md"), "alpha");
      writeFileSync(join(agentDest, "a.md"), "alpha");
      rmSync(rootDest, { recursive: true, force: true });
      expect(compareInstalledRules(shipped, dests)).toEqual([
        "ERROR: installed rule missing: rules/a.md",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("an extra stale file in a destination fails", () => {
    const { root, shipped, agentDest, rootDest, dests } = fixture();
    try {
      writeFileSync(join(shipped, "a.md"), "alpha");
      writeFileSync(join(agentDest, "a.md"), "alpha");
      writeFileSync(join(rootDest, "a.md"), "alpha");
      writeFileSync(join(agentDest, "removed-rule.md"), "stale");
      expect(compareInstalledRules(shipped, dests)).toEqual([
        "ERROR: extra installed rule: agent/rules/removed-rule.md",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("check-rules-sync CLI", () => {
  test("schema-only passes on the real repo", async () => {
    const r = await runCli("check-rules-sync.ts", ["--schema-only"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/checked \d+ rules, 0 failures/);
    expect(r.stdout).toContain("==> rules schema check (");
    expect(r.stdout).toContain("==> rules bundle OK");
    expect(r.stderr).toBe("");
  });

  test("reports schema failures and exits 1 on a fixture repo", async () => {
    const root = mkdtempSync(join(tmpdir(), "rules-sync-test-"));
    try {
      const rules = join(root, "plugins", "oh-my-pi-integration", "rules");
      mkdirSync(rules, { recursive: true });
      writeFileSync(join(rules, "good.md"), ruleText("good"));
      writeFileSync(join(rules, "bad.md"), ruleText("bad", { name: "mismatch" }));
      const r = await runCli("check-rules-sync.ts", ["--schema-only"], { root });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("ERROR: rules schema broken");
      expect(r.stdout).toContain("FAIL bad.md: frontmatter name 'mismatch' != filename stem 'bad'");
      expect(r.stdout).toContain("checked 2 rules, 1 failures");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("accepts a YAML array condition with regex escapes on a fixture repo", async () => {
    const root = mkdtempSync(join(tmpdir(), "rules-sync-test-"));
    try {
      const rules = join(root, "plugins", "oh-my-pi-integration", "rules");
      mkdirSync(rules, { recursive: true });
      writeFileSync(
        join(rules, "yaml-array.md"),
        ruleText("yaml-array", {
          condition: String.raw`['^(?=[\s\S]*foo)', 'commit\.gpgsign\s*=\s*false']`,
        }),
      );
      const r = await runCli("check-rules-sync.ts", ["--schema-only"], { root });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("checked 1 rules, 0 failures");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("skips the laydown half with an explicit SKIP line when install.ts is absent", async () => {
    const root = mkdtempSync(join(tmpdir(), "rules-sync-test-"));
    try {
      const rules = join(root, "plugins", "oh-my-pi-integration", "rules");
      mkdirSync(rules, { recursive: true });
      writeFileSync(join(rules, "good.md"), ruleText("good"));
      const r = await runCli("check-rules-sync.ts", [], { root });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("==> rules laydown sync (installer dry-run)");
      expect(r.stdout).toContain("SKIP: scripts/install.ts not present");
      expect(r.stdout).toContain("==> rules bundle OK");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.skipIf(!existsSync(join(import.meta.dir, "..", "..", "scripts", "install.ts")))(
    "laydown half matches shipped count x2 on the real repo",
    async () => {
      const r = await runCli("check-rules-sync.ts");
      expect(r.code).toBe(0);
      const m = /shipped: (\d+) {3}laid: (\d+) \(expected: (\d+)\)/.exec(r.stdout);
      expect(m).toBeDefined();
      const [, shipped, laid, expected] = m as RegExpExecArray;
      expect(Number(laid)).toBe(Number(expected));
      expect(Number(expected)).toBe(Number(shipped) * 2);
    },
    120_000,
  );
});

describe("check-rules-sync --json / installer paths", () => {
  // Resource contract: each test owns a unique mkdtemp root and any fake installer written into it;
  // every root is removed in finally, so tests are order-independent and parallel-safe.
  const makeRulesRoot = (prefix: string, rules: Record<string, string>): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    const dir = join(root, "plugins", "oh-my-pi-integration", "rules");
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(rules)) writeFileSync(join(dir, name), text);
    return root;
  };

  const installInstaller = (root: string, body: string): void => {
    const dir = join(root, "scripts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "install.ts"), body);
  };

  /** Stands in for scripts/install.ts: dry-run prints one line per laid rule, real install copies them. */
  const fakeInstaller = (laidDirs: readonly string[], content: "copy" | "stale"): string => `
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const target = argv[argv.indexOf("--target") + 1] ?? "";
const rulesSrc = join(process.env.OMP_CHECKS_ROOT ?? "", "plugins", "oh-my-pi-integration", "rules");
const laidDirs = ${JSON.stringify(laidDirs)};
if (argv.includes("--dry-run")) {
  for (const d of laidDirs) {
    for (const f of readdirSync(rulesSrc)) console.log("lay " + join(target, ".omp", d, f));
  }
  process.exit(0);
}
for (const d of ["agent/rules", "rules"]) {
  const dst = join(target, ".omp", d);
  mkdirSync(dst, { recursive: true });
  for (const f of readdirSync(rulesSrc)) {
    writeFileSync(join(dst, f), "${content}" === "stale" ? "STALE" : readFileSync(join(rulesSrc, f)));
  }
}
process.exit(0);
`;

  test("checkRulesSchema reads and validates a rules directory", () => {
    const root = makeRulesRoot("rules-schema-dir-", {
      "a.md": ruleText("a"),
      "b.md": ruleText("b", { name: "oops" }),
    });
    try {
      const dir = join(root, "plugins", "oh-my-pi-integration", "rules");
      expect(checkRulesSchema(dir)).toEqual({
        checked: 2,
        failures: ["FAIL b.md: frontmatter name 'oops' != filename stem 'b'"],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("--schema-only --json aggregates rule failures without stderr noise", async () => {
    const root = makeRulesRoot("rules-json-fail-", {
      "good.md": ruleText("good"),
      "bad.md": ruleText("bad", { name: "mismatch", condition: "(unclosed" }),
    });
    try {
      const r = await runCli("check-rules-sync.ts", ["--schema-only", "--json"], { root });
      expect(r.code).toBe(1);
      expect(r.stderr).toBe("");
      const out = JSON.parse(r.stdout);
      expect(out.ok).toBe(false);
      expect(out.checked).toBe(2);
      expect(out.error).toBe("ERROR: rules schema broken");
      expect(out.failures).toHaveLength(2);
      expect(out.failures[0]).toContain("frontmatter name 'mismatch' != filename stem 'bad'");
      expect(out.failures[1]).toContain("condition does not compile as regex");
      expect(r.stdout).not.toContain("checked 2 rules");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a missing rules dir fails the schema check in text and JSON modes", async () => {
    const root = mkdtempSync(join(tmpdir(), "rules-schema-catch-"));
    try {
      const text = await runCli("check-rules-sync.ts", ["--schema-only"], { root });
      expect(text.code).toBe(1);
      expect(text.stderr).toContain("ERROR: rules schema broken");

      const json = await runCli("check-rules-sync.ts", ["--schema-only", "--json"], { root });
      expect(json.code).toBe(1);
      expect(json.stderr).toBe("");
      expect(JSON.parse(json.stdout)).toEqual({
        ok: false,
        checked: 0,
        failures: [],
        error: "ERROR: rules schema broken",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a laydown count mismatch reports details in JSON and stderr", async () => {
    const root = makeRulesRoot("rules-laid-", { "good.md": ruleText("good") });
    try {
      // Only one destination laid: expected is shipped x2.
      installInstaller(root, fakeInstaller(["rules"], "copy"));
      const json = await runCli("check-rules-sync.ts", ["--json"], { root });
      expect(json.code).toBe(1);
      expect(json.stderr).toBe("");
      const out = JSON.parse(json.stdout);
      expect(out.ok).toBe(false);
      expect(out.error).toContain("laid (1) != expected (2)");
      expect(out.laid).toBe(1);
      expect(out.expected).toBe(2);

      const text = await runCli("check-rules-sync.ts", [], { root });
      expect(text.code).toBe(1);
      expect(text.stderr).toContain("laid (1) != expected (2)");
      expect(text.stdout).toContain("shipped: 1   laid: 1 (expected: 2)");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("stale installed contents fail with JSON details and stderr lines", async () => {
    const root = makeRulesRoot("rules-stale-", { "good.md": ruleText("good") });
    try {
      installInstaller(root, fakeInstaller(["agent/rules", "rules"], "stale"));
      const json = await runCli("check-rules-sync.ts", ["--json"], { root });
      expect(json.code).toBe(1);
      expect(json.stderr).toBe("");
      const out = JSON.parse(json.stdout);
      expect(out.ok).toBe(false);
      expect(out.error).toBe("ERROR: installed rule contents out of sync");
      expect(out.laid).toBe(2);
      expect(out.expected).toBe(2);
      expect(out.contentFailures).toEqual([
        "ERROR: installed rule content stale: agent/rules/good.md",
        "ERROR: installed rule content stale: rules/good.md",
      ]);

      const text = await runCli("check-rules-sync.ts", [], { root });
      expect(text.code).toBe(1);
      expect(text.stderr).toContain("ERROR: installed rule content stale: agent/rules/good.md");
      expect(text.stderr).toContain("ERROR: installed rule content stale: rules/good.md");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a clean fake install passes in both modes and emits a JSON success report", async () => {
    const root = makeRulesRoot("rules-ok-", { "good.md": ruleText("good") });
    try {
      installInstaller(root, fakeInstaller(["agent/rules", "rules"], "copy"));
      const json = await runCli("check-rules-sync.ts", ["--json"], { root });
      expect(json.code).toBe(0);
      expect(json.stderr).toBe("");
      expect(JSON.parse(json.stdout)).toEqual({
        ok: true,
        checked: 1,
        failures: [],
        laid: 2,
        expected: 2,
        contentFailures: [],
      });

      const text = await runCli("check-rules-sync.ts", [], { root });
      expect(text.code).toBe(0);
      expect(text.stdout).toContain("==> rules bundle OK");
      expect(text.stderr).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
