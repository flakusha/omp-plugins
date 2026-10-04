import { describe, expect, test } from "bun:test";
import {
  countContentLines,
  exceedsSizeAllow,
  findOverBudget,
  formatSizeReport,
  runSizeGate,
  sizeAllowFor,
} from "../check-file-size";

/** Build a newline-terminated file body of exactly `n` content lines. */
function fileOf(n: number): string {
  return `${Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n")}\n`;
}

describe("countContentLines", () => {
  test("trailing newline terminates the last line, it does not start a new one", () => {
    expect(countContentLines(fileOf(250))).toBe(250);
  });

  test("counts the final partial line of a file with no trailing newline", () => {
    expect(countContentLines("a\nb")).toBe(2);
  });

  test("single line without a trailing newline", () => {
    expect(countContentLines("a")).toBe(1);
  });

  test("empty file has no content lines", () => {
    expect(countContentLines("")).toBe(0);
  });

  test("blank and whitespace-only lines are excluded", () => {
    expect(countContentLines("a\n\nb\n   \nc\n")).toBe(3);
    expect(countContentLines("\n\n   \n")).toBe(0);
  });
});

describe("exceedsSizeAllow", () => {
  test("exactly at the limit passes", () => {
    expect(exceedsSizeAllow(fileOf(250), 250)).toBe(false);
  });

  test("one line over the limit fails", () => {
    expect(exceedsSizeAllow(fileOf(251), 250)).toBe(true);
  });

  test("blank lines never tip the budget", () => {
    expect(exceedsSizeAllow("a\n\nb\n", 2)).toBe(false);
  });

  test("size-allow directive is respected", () => {
    const text = `// size-allow: 300\n${fileOf(260)}`;
    expect(exceedsSizeAllow(text, sizeAllowFor(text, 250))).toBe(false);
  });
});

describe("findOverBudget", () => {
  test("honors the explicit file list: dedupes, skips tests, respects size-allow", () => {
    const files: Record<string, string> = {
      "src/ok.ts": fileOf(10),
      "src/big.ts": fileOf(251),
      "src/big.test.ts": fileOf(999),
      "src/allowed.ts": `// size-allow: 300\n${fileOf(260)}`,
    };
    const names = [...Object.keys(files), "src/big.ts"];
    expect(findOverBudget(250, names, (f) => files[f] ?? "")).toEqual([
      { file: "src/big.ts", lines: 251, limit: 250 },
    ]);
  });

  test("formatSizeReport: strict errors exit 1; warn nudges exit 0; clean silent", () => {
    const f = [{ file: "a.ts", lines: 260, limit: 250 }];
    expect(formatSizeReport(f, 250, true)).toEqual({
      lines: [
        ["err", "[size] a.ts: 260L exceeds 250L limit \u2014 must split"],
        ["err", "[size] 1 file(s) over 250L \u2014 gate failed."],
      ],
      exit: 1,
    });
    expect(formatSizeReport(f, 250, false)).toEqual({
      lines: [
        ["warn", "[size] a.ts: 260L exceeds 250L limit \u2014 consider splitting"],
        ["warn", "[size] 1 file(s) over 250L. Non-blocking \u2014 split when convenient."],
      ],
      exit: 0,
    });
    expect(formatSizeReport([], 250, true)).toEqual({ lines: [], exit: 0 });
  });

  test("runSizeGate: emits formatted lines and returns the exit code (roots walked)", () => {
    const emitted: Array<[string, string]> = [];
    // scripts/ root exists in the repo; files there are fixtures, not inputs:
    // walk only proves root plumbing, the readFile stub decides content.
    const exit = runSizeGate(
      1_000_000,
      true,
      ["scripts"],
      () => fileOf(5),
      (k, m) => emitted.push([k, m]),
    );
    expect(exit).toBe(0);
    expect(emitted).toEqual([]);
  });
});

describe("sizeAllowFor", () => {
  test("uses the file's own size-allow directive", () => {
    expect(sizeAllowFor("// size-allow: 300\nconst x = 1;\n", 250)).toBe(300);
  });

  test("falls back to the default when no directive is present", () => {
    expect(sizeAllowFor("const x = 1;\n", 250)).toBe(250);
  });

  test("ignores a directive past the 512-byte header window", () => {
    const body = `${Array.from({ length: 80 }, () => "// filler").join("\n")}// size-allow: 900\n`;
    expect(sizeAllowFor(body, 250)).toBe(250);
  });
});
