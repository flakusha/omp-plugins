import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

const RULES_DIR = join(import.meta.dir, "../../plugins/oh-my-pi-integration/rules");

function conditionsFor(file: string): string[] {
  const source = readFileSync(join(RULES_DIR, file), "utf8");
  const frontmatter = source.split("---")[1] ?? "";
  const parsed = parseYaml(frontmatter) as { condition?: string | string[] };
  return typeof parsed.condition === "string" ? [parsed.condition] : (parsed.condition ?? []);
}

function fires(patterns: string[], buffer: string): boolean {
  return patterns.some((pattern) => {
    const regex = new RegExp(pattern, "y");
    regex.lastIndex = 0;
    return regex.test(buffer);
  });
}

const CASES: Array<[string, string, string]> = [
  ["premature-task-complete.md", "Done.", "Working on it"],
  ["stop-on-external-blockage.md", "rm -f stale.lock", "run bun test"],
  ["no-git-state-investigation.md", "git status", "bun run verify"],
  ["no-redundant-cwd-routing.md", "git -C /repo status", "bun test"],
  ["repo-tooling-scoped-usage.md", "I'll just run tsc", "all checks green"],
  ["prefer-repo-scratchpad.md", "mktemp -d", "use .tmp scratch"],
  [
    "harness-tooling-discipline.md",
    'lean-ctx -c "lean-ctx -c \\"git status\\""',
    'lean-ctx -c "rtk git status"',
  ],
];

describe("rewritten rule conditions", () => {
  for (const [file, positive, negative] of CASES) {
    test(`${file} fires on its trigger and not on unrelated text`, () => {
      const patterns = conditionsFor(file);
      expect(patterns.length).toBeGreaterThan(0);
      expect(fires(patterns, positive)).toBe(true);
      expect(fires(patterns, negative)).toBe(false);
    });
  }
});
