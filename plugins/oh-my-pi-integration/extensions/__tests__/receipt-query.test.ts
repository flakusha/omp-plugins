// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

import { describe, expect, test } from "bun:test";
import {
  parseReceiptQuery,
  QUERY_TOKENS,
  queryCompletions,
  queryEntries,
  RECEIPT_USAGE,
  renderQuery,
} from "../commands/commands/receipt-query";
import { parseReceipt } from "../receipt/receipt";

const EXAMPLE = `[[job]]
# Feature
F-01 = "feature: make the cicd happy"
state = "finished"
done_at = 3
[[job]]
F-02 = "improve database performance"
state = "in progress"
[[job]]
F-03 = "introduce e2e testing"
state = "postponed"
[[job]]
# Blocker
B-00 = "access to live db was restricted"
done_at = 1

[[issue]]
tooling = "failed to access report.json"
[[issue]]
`;

const doc = parseReceipt(EXAMPLE);

/** Parse a filter (throwing on errors) and return the matching entry ids in document order. */
function idsFor(filter: string): string[] {
  const parsed = parseReceiptQuery(filter);
  if ("error" in parsed) throw new Error(parsed.error);
  return queryEntries(doc, parsed.query).map((e) => e.firstKey);
}

describe("parseReceiptQuery", () => {
  test("maps bare keywords to structured terms and keeps the rest as free text", () => {
    const parsed = parseReceiptQuery("finished blocker db");
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.query.terms).toEqual([
      { kind: "state", state: "finished" },
      { kind: "blocker" },
      { kind: "text", needle: "db" },
    ]);
    expect(parsed.query.last).toBeUndefined();
  });

  test("aliases done to finished and normalizes state values", () => {
    const parsed = parseReceiptQuery("done state:in-progress");
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.query.terms).toEqual([
      { kind: "state", state: "finished" },
      { kind: "state", state: "in progress" },
    ]);
  });

  test("accepts --last N and --last=N caps", () => {
    for (const filter of ["open --last 2", "--last=2 open"]) {
      const parsed = parseReceiptQuery(filter);
      if ("error" in parsed) throw new Error(parsed.error);
      expect(parsed.query.last).toBe(2);
    }
  });

  test("rejects malformed filters with actionable errors", () => {
    expect(parseReceiptQuery("")).toEqual({ error: "query needs a filter" });
    expect(parseReceiptQuery("done_at:soon")).toEqual({
      error: "bad done_at filter 'soon' (present|missing|<n>|<a>..<b>)",
    });
    expect(parseReceiptQuery("open --last")).toEqual({
      error: "--last needs a number, got ''",
    });
    expect(parseReceiptQuery("open --last=x")).toEqual({
      error: "--last needs a number, got 'x'",
    });
    expect(parseReceiptQuery("open --wat")).toEqual({
      error: "unknown query option '--wat'",
    });
    expect(parseReceiptQuery("state:")).toEqual({ error: "state: needs a value" });
    expect(parseReceiptQuery("key:")).toEqual({ error: "key: needs a prefix" });
  });
});

describe("queryEntries", () => {
  test("state keywords match finished, postponed, and open partitions", () => {
    expect(idsFor("finished")).toEqual(["F-01"]);
    expect(idsFor("done")).toEqual(["F-01"]);
    expect(idsFor("postponed")).toEqual(["F-03"]);
    // open = not finished and not postponed (default-state entries included).
    expect(idsFor("open")).toEqual(["F-02", "B-00", "tooling"]);
    expect(idsFor("state:in-progress")).toEqual(["F-02", "B-00", "tooling"]);
  });

  test("blocker matches only # Blocker flagged entries", () => {
    expect(idsFor("blocker")).toEqual(["B-00"]);
  });

  test("done_at filters presence, exact value, and inclusive ranges", () => {
    expect(idsFor("done_at:present")).toEqual(["F-01", "B-00"]);
    expect(idsFor("done_at:missing")).toEqual(["F-02", "F-03", "tooling"]);
    expect(idsFor("done_at:3")).toEqual(["F-01"]);
    expect(idsFor("done_at:1..3")).toEqual(["F-01", "B-00"]);
    expect(idsFor("done_at:2..")).toEqual(["F-01"]);
    expect(idsFor("done_at:..1")).toEqual(["B-00"]);
  });

  test("key/id prefixes match case-insensitively", () => {
    expect(idsFor("key:f")).toEqual(["F-01", "F-02", "F-03"]);
    expect(idsFor("key:F-0")).toEqual(["F-01", "F-02", "F-03"]);
    expect(idsFor("id:b-00")).toEqual(["B-00"]);
  });

  test("free text scans values, keys, and comments within the entry block", () => {
    expect(idsFor("database")).toEqual(["F-02"]);
    expect(idsFor("happy")).toEqual(["F-01"]);
    expect(idsFor("feature")).toEqual(["F-01"]); // comment line inside the block
    expect(idsFor("tooling")).toEqual(["tooling"]); // key line
    expect(idsFor("report.json")).toEqual(["tooling"]);
  });

  test("multiple filters AND together", () => {
    expect(idsFor("open key:f")).toEqual(["F-02"]);
    expect(idsFor("state:in-progress done_at:missing")).toEqual(["F-02", "tooling"]); // B-00 has done_at=1
    expect(idsFor("finished done_at:missing")).toEqual([]);
    expect(idsFor("blocker text-nothing")).toEqual([]);
  });

  test("entries without an id (empty table blocks) never match", () => {
    expect(queryEntries(doc, { terms: [] })).toHaveLength(5); // trailing [[issue]] excluded
    expect(idsFor("--last 10")).toHaveLength(5);
  });
});

describe("renderQuery", () => {
  test("headers the count and appends done_at to matching lines", () => {
    const parsed = parseReceiptQuery("done_at:present");
    if ("error" in parsed) throw new Error(parsed.error);
    const matched = queryEntries(doc, parsed.query);
    const lines = renderQuery(doc, parsed.query, matched);
    expect(lines[0]).toBe("[receipt query] 2 of 2 entries");
    expect(lines[1]).toContain("F-01");
    expect(lines[1]).toContain("(done_at=3)");
    expect(lines[2]).toContain("(done_at=1)");
  });

  test("--last N shows only the trailing N matches, keeping the full total", () => {
    const parsed = parseReceiptQuery("--last 2");
    if ("error" in parsed) throw new Error(parsed.error);
    const matched = queryEntries(doc, parsed.query);
    const lines = renderQuery(doc, parsed.query, matched);
    expect(lines[0]).toBe("[receipt query] 2 of 5 entries");
    expect(lines).toHaveLength(3); // header + B-00 + tooling
    expect(lines[1]).toContain("B-00");
    expect(lines[2]).toContain("tooling");
  });

  test("caps oversized output with a single overflow marker", () => {
    const big = Array.from({ length: 40 }, (_, i) => `[[job]]\nJ-${i} = "job ${i}"`).join("\n");
    const bigDoc = parseReceipt(big);
    const matched = queryEntries(bigDoc, { terms: [] });
    const lines = renderQuery(bigDoc, { terms: [] }, matched);
    expect(lines[0]).toBe("[receipt query] 40 of 40 entries");
    expect(lines).toHaveLength(30); // header + 28 rows + marker
    expect(lines.at(-1)).toBe("…(12 more)");
  });
});

describe("queryCompletions", () => {
  test("offers the full filter vocabulary for an empty prefix", () => {
    expect(queryCompletions("")).toEqual(QUERY_TOKENS);
    expect(queryCompletions("stat")).toEqual(["state:"]);
    expect(queryCompletions("done_a")).toEqual(["done_at:"]);
  });

  test("completes state: and done_at: values after their keys", () => {
    expect(queryCompletions("state:in")).toEqual(["state:in-progress"]);
    expect(queryCompletions("state:d")).toEqual(["state:done"]);
    expect(queryCompletions("done_at:")).toEqual(["done_at:present", "done_at:missing"]);
    expect(queryCompletions("done_at:pres")).toEqual(["done_at:present"]);
  });

  test("completes entry ids for key:/id: prefixes", () => {
    const ids = ["F-01", "F-02", "B-00"];
    expect(queryCompletions("key:", ids)).toEqual(["key:F-01", "key:F-02", "key:B-00"]);
    expect(queryCompletions("id:f-0", ids)).toEqual(["id:F-01", "id:F-02"]);
    expect(queryCompletions("key:zz", ids)).toEqual([]);
  });
});

describe("RECEIPT_USAGE grammar", () => {
  test("documents every filter form the parser accepts", () => {
    for (const fragment of [
      "/receipt query",
      "open",
      "finished",
      "postponed",
      "blocker",
      "state:<name>",
      "done_at:present|missing|<n>|<a>..<b>",
      "key:<prefix>",
      "<text>",
      "--last <n>",
    ]) {
      expect(RECEIPT_USAGE).toContain(fragment);
    }
  });
});
