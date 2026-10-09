import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionAskDialogResult,
  ExtensionCommandContext,
} from "@oh-my-pi/pi-coding-agent";
import type { FindWorkArgs, LabeledTicket, WorkTicket } from "../commands/find-work";
import {
  buildAskQuestions,
  buildChatPrompt,
  buildFindWorkAgentPrompt,
  buildLabelIndex,
  buildOrchestratePrompt,
  buildSelectedPrompt,
  buildTierPriorityMap,
  classifyKind,
  classifyPriority,
  DIRECTIVE_FLAG_RE,
  type DoctorCheck,
  detectLintTool,
  detectWorkSources,
  domainOf,
  FAST_FLAG_RE,
  FIND_WORK_SUGAR,
  fetchMergeTickets,
  fetchTickets,
  fetchToolTickets,
  filterTickets,
  findWorkCompletionHints,
  findWorkUsage,
  GROUP_KEYWORDS,
  giwtLedgerTickets,
  giwtRunTickets,
  groupBatches,
  hasGitRepo,
  hasJscpd,
  hasKnip,
  hasTestScript,
  hasTodoSource,
  KIND_KEYWORDS,
  kindFromReceiptId,
  labelTickets,
  letterLabel,
  MAX_TICKETS,
  MODE_KEYWORDS,
  mapDoctorReport,
  parseBiomeOutput,
  parseBranchLines,
  parseDoctorReport,
  parseEslintJson,
  parseFindWorkArgs,
  parseGhIssues,
  parseGitIssueList,
  parseJscpdReport,
  parseKnipIssues,
  parseMergeBase,
  parseOxlintJson,
  parseRevCounts,
  parseStatusShort,
  parseTestOutput,
  parseTscOutput,
  parseWorktreePorcelain,
  planTickets,
  receiptTickets,
  registerFindWork,
  renderList,
  renderTable,
  SCHEME_KEYWORDS,
  SEARCH_FLAG_RE,
  STATUS_DONE_RE,
  todoCommentText,
  todoTickets,
} from "../commands/find-work";
import {
  FIND_WORK_FLAG_SPECS,
  FIND_WORK_FLAG_TOKENS,
  FIND_WORK_HINTS,
  type FindWorkFlagSlot,
  findWorkFlagSpecFor,
} from "../commands/find-work/flags";
import {
  ARTIFACT_STALE_DAYS,
  JSON_FLAG_RE,
  LIST_SUGAR_SUFFIXES,
  MAX_FLAG_RE,
  PAGE_FLAG_RE,
  PRIORITY_FLAG_RE,
  SOURCE_FLAG_RE,
} from "../commands/find-work/keywords";
import { readPlanLabels } from "../util/plan-frontmatter";

type CommandHandler = (args: string, ctx: ExtensionCommandContext) => Promise<void>;

class FakePi {
  execCalls: Array<{ command: string; args: string[] }> = [];
  scripted: Array<{ stdout?: string }> = [];
  throwOnExec = false;
  /** Substrings of `command + args` that fail (selective exec failure). */
  throwMatching: string[] = [];
  sentUserMessages: string[] = [];

  registerCommand(
    name: string,
    opts: {
      description?: string;
      getArgumentCompletions?: (
        arg: string,
      ) => Array<{ value: string; label: string; description?: string }>;
      handler: CommandHandler;
    },
  ): void {
    this.commands.set(name, opts);
  }

  commands = new Map<
    string,
    {
      description?: string;
      getArgumentCompletions?: (
        arg: string,
      ) => Array<{ value: string; label: string; description?: string }>;
      handler: CommandHandler;
    }
  >();

  async exec(command: string, args: string[]): Promise<{ stdout?: string }> {
    this.execCalls.push({ command, args });
    if (
      this.throwOnExec ||
      this.throwMatching.some((p) => `${command} ${args.join(" ")}`.includes(p))
    ) {
      throw new Error("cli down");
    }
    return this.scripted.shift() ?? { stdout: "" };
  }

  async sendUserMessage(content: string): Promise<void> {
    this.sentUserMessages.push(content);
  }
}

type AskDialog = (
  questions: unknown,
  dialogOptions?: { timeout?: number },
) => Promise<ExtensionAskDialogResult | undefined>;

function makeCtx(
  cwd: string,
  notified: Array<[string, string | undefined]>,
  askDialog?: AskDialog,
): ExtensionCommandContext {
  return {
    cwd,
    ui: {
      notify: (message: string, level?: string) => notified.push([message, level]),
      ...(askDialog ? { askDialog } : {}),
    },
  } as unknown as ExtensionCommandContext;
}

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function ticket(overrides: Partial<WorkTicket> = {}): WorkTicket {
  return {
    id: "#1",
    title: "fix the hook",
    source: "github",
    kind: "bug",
    priority: "P1",
    domain: "github",
    ...overrides,
  };
}

function labeled(overrides: Partial<WorkTicket> = {}, label = "1"): LabeledTicket {
  return { ticket: ticket(overrides), label };
}

const NO_PATH = "/nonexistent-bin";

const GH_JSON = JSON.stringify([
  {
    number: 12,
    title: "fix: hook crash on empty diff",
    labels: [{ name: "bug" }, { name: "P1" }, { name: "runtime" }],
    url: "https://example.test/12",
  },
  {
    number: 13,
    title: "feat: batch finalize",
    labels: [{ name: "enhancement" }],
  },
]);

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

describe("parseFindWorkArgs", () => {
  test("empty argv → defaults", () => {
    expect(parseFindWorkArgs([])).toEqual({
      args: {
        mode: "list",
        scheme: "order",
        batches: false,
        kinds: [],
        sources: [],
        priorities: [],
        query: "",
      },
    });
  });

  test("mode, scheme, batches, filters, and directive are separated", () => {
    const { args } = parseFindWorkArgs(["table", "letters", "batches", "bugs", "about hooks"]);
    expect(args).toEqual({
      mode: "table",
      scheme: "letters",
      batches: true,
      kinds: ["bug"],
      sources: [],
      priorities: [],
      query: "about hooks",
    });
  });

  test("list-priorities sugar implies list mode and the scheme", () => {
    expect(parseFindWorkArgs(["list-priorities"]).args).toMatchObject({
      mode: "list",
      scheme: "priorities",
    });
  });

  test("list-bugs sugar adds the bug filter", () => {
    expect(parseFindWorkArgs(["list-bugs"]).args).toMatchObject({ mode: "list", kinds: ["bug"] });
  });

  test("dash-prefixed flags map to bare keywords", () => {
    expect(parseFindWorkArgs(["ask", "--types"]).args).toMatchObject({
      mode: "ask",
      scheme: "types",
    });
  });

  test("mode keyword only counts as the first token — user example keeps ask", () => {
    const { args } = parseFindWorkArgs([
      "ask",
      "List",
      "bug",
      "items",
      "and",
      "propose",
      "next",
      "batch",
      "of",
      "fixes",
    ]);
    expect(args.mode).toBe("ask");
    expect(args.kinds).toEqual([]);
    expect(args.query).toBe("List bug items and propose next batch of fixes");
  });

  test("unknown list-* sugar is an error naming valid variants", () => {
    const { error } = parseFindWorkArgs(["list-wat"]);
    expect(error).toContain("unknown option 'list-wat'");
    expect(error).toContain("list-priorities");
  });

  test("directive starts at the first unrecognized token", () => {
    const { args } = parseFindWorkArgs(["ask", "bugs", "propose a batch"]);
    expect(args).toMatchObject({ mode: "ask", kinds: ["bug"], query: "propose a batch" });
  });

  // Parser sugar surface stays in lock-step with FIND_WORK_SUGAR / error
  // message: invented or near-miss suffixes (list-bug, list-task, ...) reject
  // everywhere, not just at position 0, so users don't get silent near-misses.
  test.each([
    "list-bug",
    "list-feat",
    "list-task",
    "list-epic",
    "list-feature",
    "list-priority",
    "list-type",
    "list-alpha",
    "list-orders",
    "list-bugz",
  ])("non-canonical sugar %s errors at any position", (sugar) => {
    expect(parseFindWorkArgs([sugar]).error).toMatch(/^unknown option 'list-/);
    expect(parseFindWorkArgs(["ask", sugar]).error).toMatch(/^unknown option 'list-/);
    expect(parseFindWorkArgs(["ask", sugar, "directive text"]).error).toMatch(
      /^unknown option 'list-/,
    );
  });

  test("error text enumerates the canonical sugar variants", () => {
    const { error } = parseFindWorkArgs(["list-wat"]);
    for (const s of [
      "list-order",
      "list-letters",
      "list-priorities",
      "list-types",
      "list-batches",
      "list-bugs",
      "list-features",
      "list-epics",
      "list-tasks",
    ]) {
      expect(error).toContain(s);
    }
  });

  test("canonical sugar like list-bugs still accepts sugar plus trailing filter", () => {
    expect(parseFindWorkArgs(["list-bugs"]).args).toMatchObject({
      mode: "list",
      kinds: ["bug"],
    });
    expect(parseFindWorkArgs(["list-bugs", "feature"]).args).toMatchObject({
      mode: "list",
      kinds: ["bug", "feature"],
    });
  });

  test("list- (empty suffix) is a directive, not a sugar", () => {
    // `.+` in LIST_SUGAR_RE rejects empty suffix; bare `list-` quietly
    // becomes directive text — matches existing parseFindWorkArgs behaviour
    // for non-keyword tokens. Captured so a future regex change is loud.
    const { args, error } = parseFindWorkArgs(["list-"]);
    expect(error).toBeUndefined();
    expect(args.mode).toBe("list");
    expect(args.query).toBe("list-");
  });

  test("list-priorities sugar mid-line keeps the leading ask mode", () => {
    const { args } = parseFindWorkArgs(["ask", "list-priorities"]);
    expect(args).toMatchObject({ mode: "ask", scheme: "priorities" });
  });

  test("--max and --page parse positive integers", () => {
    expect(parseFindWorkArgs(["ask", "--max", "100"]).args).toMatchObject({ max: 100 });
    expect(parseFindWorkArgs(["--page", "20"]).args).toMatchObject({ page: 20 });
    expect(parseFindWorkArgs(["--max", "50", "--page", "10", "ship it"]).args).toMatchObject({
      max: 50,
      page: 10,
      query: "ship it",
    });
  });

  test("--max and --page reject missing or non-numeric values", () => {
    expect(parseFindWorkArgs(["--max"]).error).toContain("'--max' requires a positive integer");
    expect(parseFindWorkArgs(["--max", "abc"]).error).toContain("requires a positive integer");
    expect(parseFindWorkArgs(["--page", "0"]).error).toContain("requires a positive integer");
    expect(parseFindWorkArgs(["--max", "-3"]).error).toContain("requires a positive integer");
  });

  test("--source/--priority accumulate across repeats (never overwrite)", () => {
    const { args, error } = parseFindWorkArgs([
      "--source",
      ".plan",
      "--source",
      "receipt",
      "--priority",
      "P0",
      "--priority",
      "p1",
      "--source",
      ".plan",
    ]);
    expect(error).toBeUndefined();
    expect(args.sources).toEqual([".plan", "receipt"]);
    expect(args.priorities).toEqual(["P0", "P1"]);
  });

  test("--source rejects unknown keys, naming the valid vocabulary", () => {
    const { error } = parseFindWorkArgs(["--source", "nope"]);
    expect(error).toContain("'--source' requires a roster source key");
    expect(error).toContain(".plan");
    expect(parseFindWorkArgs(["--source"]).error).toContain("requires a roster source key");
    expect(parseFindWorkArgs(["--source", "--json"]).error).toContain(
      "requires a roster source key",
    );
  });

  test("--priority rejects values outside the P0-P6 ladder", () => {
    expect(parseFindWorkArgs(["--priority", "P9"]).error).toContain(
      "'--priority' requires a P0-P6 priority",
    );
    expect(parseFindWorkArgs(["--priority"]).error).toContain(
      "'--priority' requires a P0-P6 priority",
    );
  });

  test("--json parses as a boolean toggle and combines with filters", () => {
    const { args, error } = parseFindWorkArgs([
      "ask",
      "--json",
      "--source",
      ".plan",
      "--priority",
      "P1",
      "fix the parser",
    ]);
    expect(error).toBeUndefined();
    expect(args).toMatchObject({
      mode: "ask",
      json: true,
      sources: [".plan"],
      priorities: ["P1"],
      query: "fix the parser",
    });
  });

  test("flags are recognized after directive text starts", () => {
    // Ground truth the completion model builds on: applyFlagToken runs
    // before the directive check, so flags stay combinable mid-directive —
    // while option keywords (scheme/group/kind/sugar) are swallowed as
    // directive text from there on (completion stays silent in that region).
    const { args, error } = parseFindWorkArgs(["fix", "the", "parser", "--page", "2", "--fast"]);
    expect(error).toBeUndefined();
    expect(args).toMatchObject({ query: "fix the parser", page: 2, fast: true });
    expect(parseFindWorkArgs(["about", "hooks", "-m", "tests", "first"]).args).toMatchObject({
      query: "about hooks",
      directive: "tests first",
    });
  });
});

describe("/find-work argument completions", () => {
  function completionsFn(): (
    arg: string,
  ) => Array<{ value: string; label: string; description?: string }> {
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    const completions = pi.commands.get("find-work")?.getArgumentCompletions;
    if (!completions) throw new Error("/find-work registered without getArgumentCompletions");
    return completions;
  }

  test("is registered and previews the vocabulary on an empty prefix", () => {
    const labels = completionsFn()("").map((item) => item.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        ...MODE_KEYWORDS,
        "order",
        "batches",
        "bugs",
        "-s",
        "-m",
        "-d",
        "--fast",
        "--max",
        "--page",
      ]),
    );
  });

  test("filters suggestions by the partially typed token", () => {
    expect(completionsFn()("--f").map((i) => i.label)).toEqual(["--fast"]);
    expect(completionsFn()("-s").map((i) => i.label)).toEqual(["-s"]);
    expect(completionsFn()("b").map((i) => i.label)).toEqual(["batches", "bugs"]);
    expect(completionsFn()("list-b").map((i) => i.label)).toEqual(["list-batches", "list-bugs"]);
    // `list` at token 0: the bare mode word plus the sugar extensions.
    expect(completionsFn()("list").map((i) => i.label)).toEqual(["list", ...FIND_WORK_SUGAR]);
  });

  test("mode words complete only as the first token", () => {
    // After the first token a mode word starts the directive: modes and
    // option keywords stop being suggested (they would parse as directive
    // text), but combinable flags stay suggested (see the region test).
    for (const mode of MODE_KEYWORDS) {
      const labels = completionsFn()(`bugs ${mode} `).map((i) => i.label);
      expect(labels).not.toContain(mode);
      expect(labels).not.toContain("batches");
    }
    expect(completionsFn()("--fast li")).toEqual([]);
    expect(completionsFn()("--fast list").map((i) => i.label)).toEqual([...FIND_WORK_SUGAR]);
  });

  test("silence while a flag value is pending (free text / integer)", () => {
    expect(completionsFn()("-s ")).toEqual([]);
    expect(completionsFn()("-s perf")).toEqual([]);
    expect(completionsFn()("-m ")).toEqual([]);
    expect(completionsFn()("-d fix")).toEqual([]);
    expect(completionsFn()("--max ")).toEqual([]);
    expect(completionsFn()("--max ab")).toEqual([]);
    expect(completionsFn()("--page 2")).toEqual([]);
  });

  test("after a value lands, the option region completes keywords + still-available flags", () => {
    // A landed value ends the value region — the cursor is back in the
    // option region, so keywords stay suggestible alongside every flag
    // whose slot is still empty and not excluded. The -s slot retires
    // --search, and search implies --fast, so --fast retires too (spec
    // excludedBy edge); enum filters (--source/--priority) always recombine.
    expect(completionsFn()("-s perf ").map((i) => i.label)).toEqual([
      ...LIST_SUGAR_SUFFIXES,
      "-m",
      "-d",
      "--directive",
      "--max",
      "--page",
      "--source",
      "--priority",
      "--json",
    ]);
    expect(completionsFn()("--max 5 ").map((i) => i.label)).toEqual([
      ...LIST_SUGAR_SUFFIXES,
      "-s",
      "--search",
      "-m",
      "-d",
      "--directive",
      "--fast",
      "--page",
      "--source",
      "--priority",
      "--json",
    ]);
  });

  test("consumed single-use flags are not re-suggested; keywords stay combinable", () => {
    // Parser repeats never error (idempotent / last-wins) but add nothing,
    // so a filled slot drops its tokens — aliases retire together (-s also
    // retires --search). Option keywords still combine (kinds accumulate;
    // scheme/group repeats are harmless), so they stay suggestible.
    expect(completionsFn()("--fast ").map((i) => i.label)).not.toContain("--fast");
    expect(completionsFn()("--fast --f")).toEqual([]);
    expect(completionsFn()("--max 5 --ma")).toEqual([]);
    expect(completionsFn()("-m do it --d")).toEqual([]);
    expect(completionsFn()("bugs ").map((i) => i.label)).toEqual(
      expect.arrayContaining(["features", "epics", "tasks", "batches", "letters", "--fast"]),
    );
  });

  test("the free-text directive region still offers combinable flags", () => {
    // The parser accepts flags anywhere (applyFlagToken classifies before
    // the directive check), so after directive text the spec-table-driven
    // combinable set is still suggested — modes/keywords/sugar are not
    // (they would parse as directive text). `/find <directive>` is no
    // longer a completion dead end.
    expect(completionsFn()("fix the parser ").map((i) => i.label)).toEqual([
      "-s",
      "--search",
      "-m",
      "-d",
      "--directive",
      "--fast",
      "--max",
      "--page",
      "--source",
      "--priority",
      "--json",
    ]);
    expect(completionsFn()("fix the parser --pa").map((i) => i.label)).toEqual(["--page"]);
    expect(completionsFn()("ask propose a batch ").map((i) => i.label)).toEqual(
      completionsFn()("fix the parser ").map((i) => i.label),
    );
  });

  test("excludedBy spec metadata retires inert combinations", () => {
    // search implies --fast: once -s lands, --fast stops being suggested
    // (--search retired with its slot, --fast via the excludedBy edge).
    expect(completionsFn()("-s perf --fa")).toEqual([]);
    // --json suppresses the ask dialog, making --page inert: --page stops
    // being suggested after --json, everywhere.
    expect(completionsFn()("--json ").map((i) => i.label)).not.toContain("--page");
    expect(completionsFn()("--json --pa")).toEqual([]);
    // The parser still ACCEPTS both combinations (repeats overwrite, never
    // error) — exclusion is a completion-surface decision.
    expect(parseFindWorkArgs(["-s", "perf", "--fast"]).error).toBeUndefined();
    expect(parseFindWorkArgs(["--json", "--page", "4"]).error).toBeUndefined();
  });

  test("pending enum flag values complete from the spec vocabulary", () => {
    expect(completionsFn()("--source ").map((i) => i.label)).toEqual([
      "github",
      "git-issue",
      ".plan",
      "receipt",
      "giwt-ledger",
      "giwt-run",
      "todo",
      "merges",
      "patch",
      "lint",
      "typecheck",
      "tests",
      "knip",
      "jscpd",
    ]);
    expect(completionsFn()("--source .p").map((i) => i.label)).toEqual([".plan"]);
    expect(completionsFn()("--priority ").map((i) => i.label)).toEqual([
      "P0",
      "P1",
      "P2",
      "P3",
      "P4",
      "P5",
      "P6",
    ]);
    expect(completionsFn()("--priority p").map((i) => i.label)).toEqual([
      "P0",
      "P1",
      "P2",
      "P3",
      "P4",
      "P5",
      "P6",
    ]);
    // Free-text and integer values stay silent while pending.
    expect(completionsFn()("-s ")).toEqual([]);
    expect(completionsFn()("-m ")).toEqual([]);
    expect(completionsFn()("--max ")).toEqual([]);
    // Enum values still complete after directive text.
    expect(completionsFn()("fix the parser --source g").map((i) => i.label)).toEqual([
      "github",
      "git-issue",
      "giwt-ledger",
      "giwt-run",
    ]);
  });

  test("usage errors silence completion", () => {
    expect(completionsFn()("list-wat ")).toEqual([]);
    expect(completionsFn()("--max abc ")).toEqual([]);
  });

  test("adapts items to the TUI contract: value replaces the argument region", () => {
    expect(completionsFn()("--fa")).toEqual([
      {
        value: "--fast ",
        label: "--fast",
        description: "[flag] skip live tool findings (full repo check; implied by -s)",
      },
    ]);
    expect(completionsFn()("bugs --fa").map((i) => i.value)).toEqual(["bugs --fast "]);
  });

  test("the wired hints accessor mirrors the static hint record", () => {
    expect(findWorkCompletionHints()).toEqual(FIND_WORK_HINTS);
  });

  test("previews the input shape per token (FIND_WORK_HINTS coverage)", () => {
    const fn = completionsFn();
    for (const item of fn("")) expect(item.description).toBeDefined();
    for (const item of fn("list-")) expect(item.description).toBeDefined();
    const byLabel = new Map(fn("").map((i) => [i.label, i.description]));
    expect(byLabel.get("-s")).toContain("<terms>");
    expect(byLabel.get("--max")).toContain("<n>");
    expect(byLabel.get("--page")).toContain("<n>");
    expect(new Map(fn("list-").map((i) => [i.label, i.description])).get("list-bugs")).toContain(
      "sugar",
    );
  });
});

describe("find-work completion vocabulary sync (drift guard)", () => {
  test("flag specs cover exactly the parser's flag regexes, once each", () => {
    const specRegexes = new Set(FIND_WORK_FLAG_SPECS.map((s) => s.re));
    for (const re of [
      SEARCH_FLAG_RE,
      DIRECTIVE_FLAG_RE,
      FAST_FLAG_RE,
      MAX_FLAG_RE,
      PAGE_FLAG_RE,
      SOURCE_FLAG_RE,
      PRIORITY_FLAG_RE,
      JSON_FLAG_RE,
    ]) {
      expect(specRegexes.has(re)).toBe(true);
    }
    expect(specRegexes.size).toBe(8);
  });

  test("combinability metadata references real slots with the documented edges", () => {
    // excludedBy edges encode parser facts: -s/--search implies --fast
    // (handler: fast = parsed.fast || search !== undefined), and --json
    // suppresses the ask dialog --page sizes.
    const bySlot = new Map(FIND_WORK_FLAG_SPECS.map((s) => [s.slot, s]));
    expect(bySlot.get("fast")?.excludedBy).toEqual(["search"]);
    expect(bySlot.get("page")?.excludedBy).toEqual(["json"]);
    for (const spec of FIND_WORK_FLAG_SPECS) {
      for (const slot of spec.excludedBy ?? []) {
        expect(FIND_WORK_FLAG_SPECS.some((s) => s.slot === slot)).toBe(true);
      }
    }
    // Enum slots accumulate, so they carry no exclusions today.
    expect(bySlot.get("source")?.excludedBy).toBeUndefined();
    expect(bySlot.get("priority")?.excludedBy).toBeUndefined();
  });

  test("value grammar metadata agrees with slots", () => {
    const bySlot = new Map(FIND_WORK_FLAG_SPECS.map((s) => [s.slot, s]));
    expect(bySlot.get("search")?.value).toBe("text");
    expect(bySlot.get("directive")?.value).toBe("text");
    expect(bySlot.get("max")?.value).toBe("int");
    expect(bySlot.get("page")?.value).toBe("int");
    expect(bySlot.get("fast")?.value).toBeNull();
    expect(bySlot.get("json")?.value).toBeNull();
    expect(bySlot.get("source")?.value).toBe("enum");
    expect(bySlot.get("priority")?.value).toBe("enum");
    for (const spec of FIND_WORK_FLAG_SPECS) {
      if (spec.value === "enum") {
        expect(spec.vocab?.length ?? 0).toBeGreaterThan(0);
      } else {
        expect(spec.vocab).toBeUndefined();
      }
    }
  });

  test("every spec token classifies to its own spec (disjoint regexes)", () => {
    for (const spec of FIND_WORK_FLAG_SPECS) {
      for (const token of spec.tokens) {
        expect(findWorkFlagSpecFor(token)).toBe(spec);
        expect(FIND_WORK_FLAG_TOKENS).toContain(token);
      }
    }
    expect(findWorkFlagSpecFor("--bogus")).toBeNull();
    expect(findWorkFlagSpecFor("bugs")).toBeNull();
  });

  test("every parser flag parses into its slot", () => {
    const samples: Record<FindWorkFlagSlot, string[]> = {
      search: ["perf"],
      directive: ["tests", "first"],
      fast: [],
      max: ["100"],
      page: ["20"],
      source: [".plan"],
      priority: ["P1"],
      json: [],
    };
    // Slot names vs args field names differ for the accumulate pair.
    const fields: Record<FindWorkFlagSlot, keyof FindWorkArgs> = {
      search: "search",
      directive: "directive",
      fast: "fast",
      max: "max",
      page: "page",
      source: "sources",
      priority: "priorities",
      json: "json",
    };
    for (const spec of FIND_WORK_FLAG_SPECS) {
      for (const token of spec.tokens) {
        const { args, error } = parseFindWorkArgs([token, ...samples[spec.slot]]);
        expect(error).toBeUndefined();
        expect(args[fields[spec.slot]]).toBeDefined();
      }
    }
  });

  test("every canonical sugar suffix is a bare parser keyword", () => {
    for (const suffix of LIST_SUGAR_SUFFIXES) {
      const isKeyword =
        SCHEME_KEYWORDS[suffix] !== undefined ||
        (GROUP_KEYWORDS as readonly string[]).includes(suffix) ||
        KIND_KEYWORDS[suffix] !== undefined;
      expect(isKeyword).toBe(true);
      expect(parseFindWorkArgs([suffix]).error).toBeUndefined();
    }
  });

  test("every completable token has exactly one hint", () => {
    const vocab = [
      ...MODE_KEYWORDS,
      ...(LIST_SUGAR_SUFFIXES as readonly string[]),
      ...FIND_WORK_SUGAR,
      ...FIND_WORK_FLAG_TOKENS,
    ];
    for (const token of vocab) expect(typeof FIND_WORK_HINTS[token]).toBe("string");
    expect(Object.keys(FIND_WORK_HINTS).length).toBe(vocab.length);
  });

  test("usage and command description document every flag and mode", () => {
    const usage = findWorkUsage(detectWorkSources(tempDir("fw-vocsync-")));
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    const description = pi.commands.get("find-work")?.description ?? "";
    for (const surface of [usage, description]) {
      for (const spec of FIND_WORK_FLAG_SPECS) {
        expect(surface).toContain(spec.tokens[0]);
      }
      for (const mode of MODE_KEYWORDS) expect(surface).toContain(mode);
      expect(surface).toContain("[directive...]");
    }
  });
});

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

describe("classification", () => {
  test("kind: labels win, then title prefix, then task", () => {
    expect(classifyKind(["enhancement"], "anything")).toBe("feature");
    expect(classifyKind(["epic"], "x")).toBe("epic");
    expect(classifyKind([], "fix: crash")).toBe("bug");
    expect(classifyKind([], "feat: thing")).toBe("feature");
    expect(classifyKind([], "epic: platform")).toBe("epic");
    expect(classifyKind([], "chore: tidy")).toBe("task");
    expect(classifyKind([], "just words")).toBe("task");
  });

  test("priority: P-label, priority: prefix, severity words, default", () => {
    expect(classifyPriority(["P0"])).toBe("P0");
    expect(classifyPriority(["priority: P2"])).toBe("P2");
    expect(classifyPriority(["critical"])).toBe("P0");
    expect(classifyPriority(["high"])).toBe("P1");
    expect(classifyPriority(["low"])).toBe("P3");
    expect(classifyPriority(["runtime"])).toBe("P3");
    expect(classifyPriority([])).toBe("P3");
    // Full P0–P6 ladder (loop-lore tier scheme) expressible via labels.
    expect(classifyPriority(["p4"])).toBe("P4");
    expect(classifyPriority(["P5"])).toBe("P5");
    expect(classifyPriority(["priority: P6"])).toBe("P6");
    // Explicit caller fallback beats the P3 default (tier placement).
    expect(classifyPriority([], "P6")).toBe("P6");
    expect(classifyPriority(["low"], "P6")).toBe("P3");
  });

  test("domain: first non-kind/priority label, else source fallback", () => {
    expect(domainOf(["bug", "P1", "runtime"], "github")).toBe("runtime");
    expect(domainOf(["bug", "P1"], "github")).toBe("github");
    expect(domainOf([], "git-issue")).toBe("git-issue");
  });

  test("receipt id prefixes hint kinds", () => {
    expect(kindFromReceiptId("B-00")).toBe("bug");
    expect(kindFromReceiptId("F-01")).toBe("feature");
    expect(kindFromReceiptId("E-2")).toBe("epic");
    expect(kindFromReceiptId("I-9")).toBe("task");
    expect(kindFromReceiptId(undefined)).toBe("task");
  });
});

// ---------------------------------------------------------------------------
// Labeling, grouping, rendering
// ---------------------------------------------------------------------------

describe("labelTickets", () => {
  const tickets = [
    ticket({ kind: "bug" }),
    ticket({ kind: "bug" }),
    ticket({ kind: "feature", priority: "P3" }),
    ticket({ kind: "epic", priority: "P0" }),
  ];

  test("order scheme numbers sequentially", () => {
    expect(labelTickets(tickets, "order").map((i) => i.label)).toEqual(["1", "2", "3", "4"]);
  });

  test("letters scheme is bijective base-26 across the Z boundary", () => {
    expect(letterLabel(0)).toBe("A");
    expect(letterLabel(25)).toBe("Z");
    expect(letterLabel(26)).toBe("AA");
    expect(letterLabel(27)).toBe("AB");
    const many = Array.from({ length: 28 }, () => ticket());
    const labels = labelTickets(many, "letters").map((i) => i.label);
    expect(labels[26]).toBe("AA");
    expect(labels[27]).toBe("AB");
  });

  test("priorities scheme uses the ticket priority", () => {
    expect(labelTickets(tickets, "priorities").map((i) => i.label)).toEqual([
      "P1",
      "P1",
      "P3",
      "P0",
    ]);
  });

  test("types scheme counts per kind (B1 B2 F1 E1)", () => {
    expect(labelTickets(tickets, "types").map((i) => i.label)).toEqual(["B1", "B2", "F1", "E1"]);
  });
});

describe("groupBatches", () => {
  test("groups by domain preserving first-appearance order", () => {
    const items = [
      labeled({ domain: "runtime" }, "1"),
      labeled({ domain: "cli" }, "2"),
      labeled({ domain: "runtime" }, "3"),
    ];
    const groups = groupBatches(items);
    expect([...groups.keys()]).toEqual(["runtime", "cli"]);
    expect(groups.get("runtime")?.map((i) => i.label)).toEqual(["1", "3"]);
  });
});

describe("renderers", () => {
  const items = [
    labeled(
      {
        id: "#12",
        title: "fix hook",
        source: "github",
        kind: "bug",
        priority: "P1",
        domain: "runtime",
      },
      "1",
    ),
    labeled(
      {
        id: "F-02",
        title: "improve db",
        source: "receipt",
        kind: "feature",
        priority: "P3",
        domain: "receipt",
      },
      "2",
    ),
  ];

  test("renderList: flat numbered lines with a header", () => {
    expect(renderList(items, false)).toBe(
      [
        "found 2 open work item(s) (sources: github, receipt)",
        "1. #12 — fix hook (github, bug, P1)",
        "2. F-02 — improve db (receipt, feature, P3)",
      ].join("\n"),
    );
  });

  test("renderList batches insert domain section headers", () => {
    const out = renderList(items, true);
    expect(out).toContain("— runtime (1) —");
    expect(out).toContain("— receipt (1) —");
    expect(out.indexOf("— runtime")).toBeLessThan(out.indexOf("— receipt"));
  });

  test("renderTable renders header, separator, and rows", () => {
    expect(renderTable(items, false)).toBe(
      [
        "| label | id | title | source | kind | prio |",
        "|---|---|---|---|---|---|",
        "| 1 | #12 | fix hook | github | bug | P1 |",
        "| 2 | F-02 | improve db | receipt | feature | P3 |",
      ].join("\n"),
    );
  });

  test("renderTable with batches prepends the domain column", () => {
    const out = renderTable(items, true);
    expect(out.split("\n")[0]).toBe("| domain | label | id | title | source | kind | prio |");
    expect(out).toContain("| runtime | 1 | #12 |");
  });

  test("long titles clip with an ellipsis", () => {
    const long = labeled({ title: "x".repeat(100) });
    expect(renderList([long], false).split("\n")[1]).toContain(`${"x".repeat(79)}…`);
  });

  test("upstream tickets render the (upstream: <ref>) marker; local rows stay bare", () => {
    const local = labeled({ id: "L-1" }, "1");
    const blocked = labeled({ id: "U-1", upstream: "owner/repo#123" }, "2");
    const list = renderList([local, blocked], false);
    expect(list).not.toMatch(/^1\. L-1 .*upstream:/m);
    expect(list).toContain("2. U-1 — fix the hook (github, bug, P1) (upstream: owner/repo#123)");
    const table = renderTable([blocked], false);
    expect(table).toContain("fix the hook (upstream: owner/repo#123)");
    const questions = buildAskQuestions([local, blocked]);
    const descs = questions.flatMap((q) => q.options.map((o) => o.description));
    expect(descs.some((d) => d?.includes("(upstream: owner/repo#123)"))).toBe(true);
    expect(
      descs.every((d) => d?.includes("upstream:") === (d?.includes("owner/repo#123") ?? false)),
    ).toBe(true);
  });
});

describe("ask structures", () => {
  const items = [
    labeled({ domain: "runtime", id: "#12", title: "fix hook" }, "1"),
    labeled({ domain: "runtime", id: "#13", title: "fix loop" }, "2"),
    labeled({ domain: "receipt", id: "F-02", title: "improve db" }, "3"),
  ];

  test("buildAskQuestions: one question per domain, per-ticket options", () => {
    const questions = buildAskQuestions(items);
    expect(questions.map((q) => q.header)).toEqual(["runtime", "receipt"]);
    expect(questions[0]?.multi).toBe(true);
    expect(questions[0]?.options.map((o) => o.label)).toEqual([
      "1 #12 — fix hook",
      "2 #13 — fix loop",
    ]);
    expect(questions[0]?.options[0]?.description).toBe("bug, P1 (github)");
  });

  test("buildAskQuestions pages large domains into tag:N tabs", () => {
    const big: LabeledTicket[] = Array.from({ length: 5 }, (_, i) =>
      labeled({ domain: "assets", id: `A-${i}`, title: `t${i}` }, String(i + 1)),
    );
    const questions = buildAskQuestions(big, 2);
    expect(questions.map((q) => q.header)).toEqual(["assets", "assets:1", "assets:2"]);
    expect(questions[0]?.options.map((o) => o.label)).toEqual(["1 A-0 — t0", "2 A-1 — t1"]);
    expect(questions[2]?.options[0]?.label).toBe("5 A-4 — t4");
  });

  test("buildLabelIndex maps option labels back to tickets", () => {
    const index = buildLabelIndex(items);
    expect(index.get("1 #12 — fix hook")?.id).toBe("#12");
    expect(index.get("3 F-02 — improve db")?.id).toBe("F-02");
    expect(index.get("nope")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Sources + fetch layer
// ---------------------------------------------------------------------------

describe("detectWorkSources", () => {
  test("fs surfaces detected from the root, PATH bins from pathEnv", () => {
    const dir = tempDir("fw-detect-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nF-01 = "x"\n');
    mkdirSync(join(dir, ".plan", "tickets"), { recursive: true });
    mkdirSync(join(dir, "scripts", "worktree"), { recursive: true });
    writeFileSync(join(dir, "scripts", "worktree", "gi.ts"), "");
    const bin = tempDir("fw-bin-");
    writeFileSync(join(bin, "gh"), "");
    const sources = detectWorkSources(dir, bin);
    expect(sources).toEqual({
      receipt: true,
      plan: true,
      gh: true,
      gitIssue: false,
      jira: false,
      glab: false,
      trackerCli: true,
      giwtLedger: false,
      giwtRuns: false,
      todo: false,
      merges: false,
      patches: false,
      lint: false,
      typecheck: false,
      tests: false,
      knip: false,
      jscpd: false,
    });
  });

  test("empty environment has no sources", () => {
    const sources = detectWorkSources(tempDir("fw-empty-"), NO_PATH);
    expect(hasAllFalse(sources)).toBe(true);
  });

  function hasAllFalse(sources: Record<string, boolean>): boolean {
    return Object.values(sources).every((v) => v === false);
  }
});

describe("receiptTickets", () => {
  test("open jobs become tickets with id-prefix kinds; finished jobs skipped", () => {
    const dir = tempDir("fw-receipt-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[job]]\nF-01 = "make the cicd happy"\nstate = "finished"\n[[job]]\nB-02 = "fix the crash"\n',
    );
    const tickets = receiptTickets(dir);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      id: "B-02",
      title: "fix the crash",
      source: "receipt",
      kind: "bug",
      domain: "receipt",
    });
  });

  test("missing ledger yields nothing", () => {
    expect(receiptTickets(tempDir("fw-noreceipt-"))).toEqual([]);
  });

  test("F6: quoted key yields unquoted VALUE as title", () => {
    const dir = tempDir("fw-f6-quoted-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[job]]\n"F-02" = "Implement feature X"\nstate = "open"\n',
    );
    const tickets = receiptTickets(dir);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      id: "F-02",
      title: "Implement feature X",
    });
  });

  test("F6: dotted key yields unquoted VALUE as title", () => {
    const dir = tempDir("fw-f6-dotted-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[job]]\nfeat.login = "Fix login bug"\nstate = "open"\n',
    );
    const tickets = receiptTickets(dir);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      id: "feat.login",
      title: "Fix login bug",
    });
  });

  test("F6: bare key behavior unchanged", () => {
    const dir = tempDir("fw-f6-bare-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[job]]\nF-01 = "Simple task"\nstate = "open"\n',
    );
    const tickets = receiptTickets(dir);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      id: "F-01",
      title: "Simple task",
    });
  });

  test("open [[issue]] entries surface as bug tickets with the value as title", () => {
    const dir = tempDir("fw-issue-open-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[job]]\nB-02 = "fix the crash"\n[[issue]]\ntooling = "failed to access report.json"\n',
    );
    const tickets = receiptTickets(dir);
    expect(tickets).toHaveLength(2);
    // Job path unchanged: raw firstKey id, prefix-derived kind, own title.
    expect(tickets[0]).toMatchObject({ id: "B-02", title: "fix the crash", kind: "bug" });
    expect(tickets[1]).toMatchObject({
      id: "issue-tooling",
      title: "failed to access report.json",
      source: "receipt",
      kind: "bug",
      priority: "P3",
      domain: "receipt",
    });
  });

  test("done and postponed [[issue]] entries stay hidden", () => {
    const dir = tempDir("fw-issue-done-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[issue]]\ntooling = "failed alpha"\nstate = "finished"\n' +
        '[[issue]]\nci = "flaky runner"\nstate = "postponed"\n' +
        '[[issue]]\ndocs = "broken link"\n',
    );
    const tickets = receiptTickets(dir);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ id: "issue-docs", title: "broken link", kind: "bug" });
  });

  test("duplicate issue firstKeys get unique disambiguated ids, own titles", () => {
    const dir = tempDir("fw-issue-collide-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[issue]]\ntooling = "failed alpha"\n[[issue]]\ntooling = "failed beta"\n',
    );
    const tickets = receiptTickets(dir);
    expect(tickets.map((t) => t.id)).toEqual(["issue-tooling", "issue-tooling-2"]);
    expect(tickets.map((t) => t.title)).toEqual(["failed alpha", "failed beta"]);
  });

  test("a derived issue id never shadows a job id", () => {
    const dir = tempDir("fw-issue-shadow-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[job]]\nissue-tooling = "legacy job"\n[[issue]]\ntooling = "failed gamma"\n',
    );
    const tickets = receiptTickets(dir);
    expect(tickets.map((t) => t.id)).toEqual(["issue-tooling", "issue-tooling-2"]);
    expect(tickets[0]).toMatchObject({ title: "legacy job" });
    expect(tickets[1]).toMatchObject({ title: "failed gamma" });
  });
});

describe("STATUS_DONE_RE giwt status vocabulary", () => {
  // AC4: giwt's six-term status vocabulary (giwt src/plan/status-vocab.ts)
  // and this regex must classify identically — a ticket parked as Wontfix
  // or Postponed is terminal work in both tools, never open roster bait.
  test("six canonical terms: terminal three excluded, open three included", () => {
    const cases: Array<[string, boolean]> = [
      ["Not Started", false],
      ["In Progress", false],
      ["Blocked", false],
      ["Done", true],
      ["Wontfix", true],
      ["Postponed", true],
    ];
    for (const [status, done] of cases) {
      expect(STATUS_DONE_RE.test(status)).toBe(done);
    }
  });

  test("emoji-prefixed vocabulary terms classify the same", () => {
    expect(STATUS_DONE_RE.test("✅ Wontfix")).toBe(true);
    expect(STATUS_DONE_RE.test("❌ Postponed")).toBe(true);
    expect(STATUS_DONE_RE.test("⬜ Not Started")).toBe(false);
    expect(STATUS_DONE_RE.test("🔄 In Progress")).toBe(false);
  });

  test("legacy won't-fix spellings stay terminal after the wontfix change", () => {
    expect(STATUS_DONE_RE.test("won't fix")).toBe(true);
    expect(STATUS_DONE_RE.test("wont fix")).toBe(true);
    expect(STATUS_DONE_RE.test("wont do")).toBe(true);
  });
});
describe("planTickets", () => {
  test("headings become titles, done statuses are skipped, epics dir hints kind", () => {
    const dir = tempDir("fw-plan-");
    mkdirSync(join(dir, ".plan", "tickets"), { recursive: true });
    mkdirSync(join(dir, ".plan", "epics"), { recursive: true });
    writeFileSync(join(dir, ".plan", "tickets", "T-1.md"), "# Fix the parser\nStatus: open\n");
    writeFileSync(join(dir, ".plan", "tickets", "T-2.md"), "# Already done\nStatus: done\n");
    writeFileSync(join(dir, ".plan", "tickets", "notes.txt"), "ignored");
    writeFileSync(join(dir, ".plan", "epics", "E-9.md"), "no heading here\n");
    const tickets = planTickets(dir);
    expect(tickets.map((t) => t.id).sort()).toEqual(["E-9", "T-1"]);
    const t1 = tickets.find((t) => t.id === "T-1");
    expect(t1).toMatchObject({ title: "Fix the parser", source: ".plan", domain: "tickets" });
    const e9 = tickets.find((t) => t.id === "E-9");
    expect(e9).toMatchObject({ title: "E-9", kind: "epic", domain: "epics" });
  });

  test("bold **Status:** lines are recognized and filtered like plain ones", () => {
    const dir = tempDir("fw-plan-bold-");
    mkdirSync(join(dir, ".plan", "tickets"), { recursive: true });
    writeFileSync(
      join(dir, ".plan", "tickets", "B-1.md"),
      "# Bold open\n**Status:** In Progress\n",
    );
    writeFileSync(join(dir, ".plan", "tickets", "B-2.md"), "# Bold done\n**Status:** done\n");
    const ids = planTickets(dir).map((t) => t.id);
    expect(ids).toContain("B-1");
    expect(ids).not.toContain("B-2");
  });

  test("bold **Status**: with colon outside bold is recognized and filtered", () => {
    // Repo ticket format (loop-lore): the markdown bold closes BEFORE the
    // colon. Regression: STATUS_LINE_RE used to miss it entirely, so done
    // tickets leaked into /find-work.
    const dir = tempDir("fw-plan-bold-colon-out-");
    mkdirSync(join(dir, ".plan", "tickets"), { recursive: true });
    writeFileSync(
      join(dir, ".plan", "tickets", "C-1.md"),
      "# Open colon-out\n**Status**: In Progress\n",
    );
    writeFileSync(join(dir, ".plan", "tickets", "C-2.md"), "# Done colon-out\n**Status**: done\n");
    const ids = planTickets(dir).map((t) => t.id);
    expect(ids).toContain("C-1");
    expect(ids).not.toContain("C-2");
  });

  test("fixed / not-a-bug / won't fix lead statuses terminal; negated + prose stay open", () => {
    // FW-03 regression: loop-lore `**Status**: fixed-in-worktree` and
    // `✅ Fixed (commit …)` tickets leaked; `fixed` was missing entirely.
    const dir = tempDir("fw-plan-fixed-");
    mkdirSync(join(dir, ".plan", "tickets"), { recursive: true });
    writeFileSync(
      join(dir, ".plan", "tickets", "B-3.md"),
      "# Fixed in worktree\n**Status**: fixed-in-worktree\n",
    );
    writeFileSync(join(dir, ".plan", "tickets", "B-4.md"), "# Not a bug\n**Status**: not-a-bug\n");
    writeFileSync(join(dir, ".plan", "tickets", "B-6.md"), "# Declined\n**Status**: won't fix\n");
    writeFileSync(
      join(dir, ".plan", "tickets", "B-7.md"),
      "# Fixed with emoji\n**Status**: ✅ Fixed (ccac5b9d server)\n",
    );
    writeFileSync(
      join(dir, ".plan", "tickets", "B-8.md"),
      "# Fixed with ok tag\n**Status**: [OK] Fixed (f32d0a45)\n",
    );
    // Traps: negated word forms and the word `fixed` inside prose must stay.
    writeFileSync(
      join(dir, ".plan", "tickets", "B-5.md"),
      "# Still open\n**Status**: not-yet-implemented\n",
    );
    writeFileSync(
      join(dir, ".plan", "tickets", "B-9.md"),
      "# In progress prose\n**Status**: 🔄 In Progress (converges fixed by backfill later)\n",
    );
    const ids = planTickets(dir).map((t) => t.id);
    expect(ids).toEqual(["B-5", "B-9"]);
  });
  test("multiple status lines: ANY done-looking line closes the ticket", () => {
    // BUG-find-work-closed-epic-reconciliation-stubs-leak-into-roster:
    // reconciled EPIC stubs carry a legacy `**Status:** Not Started → closed
    // (duplicate)` line plus a follow-up `**Status**: duplicate-of-…`; the
    // first-match parser saw only the legacy line and leaked the ticket.
    const dir = tempDir("fw-plan-multistatus-");
    mkdirSync(join(dir, ".plan", "tickets"), { recursive: true });
    writeFileSync(
      join(dir, ".plan", "tickets", "E-30.md"),
      "# Dup stub\n**Status:** Not Started → closed (duplicate)\n\n## Notes\n**Status**: duplicate-of-epic-llm-queue\n",
    );
    writeFileSync(
      join(dir, ".plan", "tickets", "E-58.md"),
      "# Dup stub 2\n**Status:** Not Started\n**Status**: duplicate-of-epic-locations\n",
    );
    // A genuinely open ticket with an in-prose mention of done wording on a
    // LATER line must NOT be closed by that later line (legacy line wins as
    // open only when no other line is done-looking).
    writeFileSync(
      join(dir, ".plan", "tickets", "E-59.md"),
      "# Real work\n**Status:** In Progress\nrelated: duplicate-of-epic-frontend-admin needs splitting\n",
    );
    const ids = planTickets(dir).map((t) => t.id);
    expect(ids).toEqual(["E-59"]);
  });
  test("missing .plan dir yields nothing", () => {
    expect(planTickets(tempDir("fw-noplan-"))).toEqual([]);
  });
  test("labels from frontmatter/Labels/Tags headers drive kind, priority, domain", () => {
    const dir = tempDir("fw-plan-labels-");
    mkdirSync(join(dir, ".plan", "tickets"), { recursive: true });
    mkdirSync(join(dir, ".plan", "epics"), { recursive: true });
    writeFileSync(
      join(dir, ".plan", "tickets", "L-1.md"),
      "---\nlabels: [bug, p1, crypto]\n---\n# Frontmatter labels\n",
    );
    writeFileSync(
      join(dir, ".plan", "tickets", "L-2.md"),
      "# Header labels\n**Labels:** enhancement, chat\n",
    );
    writeFileSync(join(dir, ".plan", "tickets", "L-3.md"), "# Tags alias\n**Tags:** bug\n");
    writeFileSync(
      join(dir, ".plan", "tickets", "L-4.md"),
      "---\nlabels: [p0, crypto]\n---\n# Precedence\n**Labels:** bug\n",
    );
    writeFileSync(join(dir, ".plan", "epics", "L-5.md"), "# Epic labels\n**Labels:** chat, bug\n");
    writeFileSync(
      join(dir, ".plan", "tickets", "L-6.md"),
      "---\nlabels: [bug, done]\n---\n# Labeled but done\nStatus: done\n",
    );
    const tickets = planTickets(dir);
    const byId: Record<string, WorkTicket | undefined> = {};
    for (const ticket of tickets) byId[ticket.id] = ticket;
    expect(byId["L-1"]).toMatchObject({ kind: "bug", priority: "P1", domain: "crypto" });
    expect(byId["L-2"]).toMatchObject({ kind: "feature", domain: "chat" });
    expect(byId["L-3"]).toMatchObject({ kind: "bug" });
    // frontmatter wins over header (explicit > inherited)
    expect(byId["L-4"]).toMatchObject({ kind: "task", priority: "P0", domain: "crypto" });
    // epic dir default yields only when labels give no stronger kind
    expect(byId["L-5"]).toMatchObject({ kind: "bug" });
    expect(byId["L-6"]).toBeUndefined(); // labels never bypass done-detection
  });

  test("stale artifacts are suppressed; verified-at overrides mtime", () => {
    // dd159ba AC5: .plan analysis artifacts older than ARTIFACT_STALE_DAYS
    // stop surfacing as work. `verified-at: <ISO>` within the first 20
    // lines overrides file mtime; an invalid marker falls back to mtime.
    const dir = tempDir("fw-plan-stale-");
    const ticketsDir = join(dir, ".plan", "tickets");
    mkdirSync(ticketsDir, { recursive: true });
    const day = 86_400_000;
    const oldSec = (Date.now() - (ARTIFACT_STALE_DAYS + 10) * day) / 1000;
    const oldIso = new Date(Date.now() - (ARTIFACT_STALE_DAYS + 5) * day).toISOString();
    const setAge = (path: string, sec: number) => utimesSync(path, sec, sec);

    // Old mtime, no marker → suppressed.
    writeFileSync(join(ticketsDir, "S-1.md"), "# Old mtime\nStatus: open\n");
    setAge(join(ticketsDir, "S-1.md"), oldSec);
    // Fresh mtime → surfaced.
    writeFileSync(join(ticketsDir, "S-2.md"), "# Fresh mtime\nStatus: open\n");
    // Old mtime + recent verified-at → surfaced (marker wins).
    writeFileSync(
      join(ticketsDir, "S-3.md"),
      `# Recently verified\nStatus: open\nverified-at: ${new Date().toISOString()}\n`,
    );
    setAge(join(ticketsDir, "S-3.md"), oldSec);
    // Fresh mtime + old verified-at → suppressed (marker wins).
    writeFileSync(
      join(ticketsDir, "S-4.md"),
      `# Verified long ago\nStatus: open\nverified-at: ${oldIso}\n`,
    );
    // Invalid ISO marker → mtime fallback keeps the fresh file surfaced.
    writeFileSync(
      join(ticketsDir, "S-5.md"),
      "# Bad marker\nStatus: open\nverified-at: not-a-date\n",
    );
    // Marker beyond the first 20 lines does not count → old mtime suppresses.
    writeFileSync(
      join(ticketsDir, "S-6.md"),
      "# Deep marker\nStatus: open\n" +
        "filler\n".repeat(20) +
        "verified-at: " +
        new Date().toISOString() +
        "\n",
    );
    setAge(join(ticketsDir, "S-6.md"), oldSec);

    const ids = planTickets(dir).map((t) => t.id);
    expect(ids.sort()).toEqual(["S-2", "S-3", "S-5"]);
  });

  test("**Upstream:** header populates the field; body prose and deep lines do not", () => {
    const dir = tempDir("fw-plan-upstream-");
    mkdirSync(join(dir, ".plan", "tickets"), { recursive: true });
    writeFileSync(
      join(dir, ".plan", "tickets", "U-1.md"),
      "# Upstream bound\n**Status:** Blocked\n**Upstream:** owner/repo#123\n",
    );
    writeFileSync(join(dir, ".plan", "tickets", "U-2.md"), "# Local work\n**Status:** open\n");
    // Body prose mentioning "upstream:" must not pollute the field.
    writeFileSync(
      join(dir, ".plan", "tickets", "U-3.md"),
      "# Prose only\n**Status:** open\n\nDiscuss upstream: owner/repo#9 later.\n",
    );
    // Header line beyond the 30-line bound must not count.
    writeFileSync(
      join(dir, ".plan", "tickets", "U-4.md"),
      `# Deep marker\n**Status:** open\n${"filler\n".repeat(30)}**Upstream:** owner/repo#9\n`,
    );
    const byId: Record<string, WorkTicket | undefined> = {};
    for (const t of planTickets(dir)) byId[t.id] = t;
    expect(byId["U-1"]?.upstream).toBe("owner/repo#123");
    expect(byId["U-1"]).toMatchObject({ title: "Upstream bound" });
    expect(byId["U-2"]?.upstream).toBeUndefined();
    expect(byId["U-3"]?.upstream).toBeUndefined();
    expect(byId["U-4"]?.upstream).toBeUndefined();
  });
});

describe("readPlanLabels", () => {
  test("flow, bare, block, and quoted frontmatter forms", () => {
    expect(readPlanLabels("---\nlabels: [a, b]\n---\n# t\n")).toEqual(["a", "b"]);
    expect(readPlanLabels("---\nlabels: bug\n---\n# t\n")).toEqual(["bug"]);
    expect(readPlanLabels("---\nlabels:\n  - x\n  - 'y z'\n---\n# t\n")).toEqual(["x", "y z"]);
    expect(readPlanLabels("---\nlabels: []\n---\n# t\n")).toEqual([]);
    expect(readPlanLabels("# no labels\n")).toEqual([]);
  });
  test("Labels outranks Tags regardless of file order", () => {
    expect(readPlanLabels("**Tags:** stale\n**Labels:** fresh\n")).toEqual(["fresh"]);
    expect(readPlanLabels("**Tags:** only\n")).toEqual(["only"]);
    expect(readPlanLabels("---\nlabels: [fm]\n---\n**Tags:** ignored\n")).toEqual(["fm"]);
  });
});

describe("CLI output parsers", () => {
  test("parseGhIssues maps labels to kind, priority, and domain", () => {
    const tickets = parseGhIssues(GH_JSON);
    expect(tickets[0]).toMatchObject({
      id: "#12",
      title: "fix: hook crash on empty diff",
      kind: "bug",
      priority: "P1",
      domain: "runtime",
    });
    expect(tickets[1]).toMatchObject({
      id: "#13",
      kind: "feature",
      priority: "P3",
      domain: "github",
    });
  });

  test("parseGhIssues throws on invalid JSON (caller warns)", () => {
    expect(() => parseGhIssues("not json")).toThrow();
  });

  test("parseGitIssueList handles numbered list lines and skips noise", () => {
    const tickets = parseGitIssueList("1. first issue\n2 second issue\n\nnoise line\n");
    expect(tickets.map((t) => `${t.id} ${t.title}`)).toEqual([
      "GI-1 first issue",
      "GI-2 second issue",
    ]);
  });

  test("parseGitIssueList classifies TYPE-id prefix in <hash> [state] <TYPE-id>: title", () => {
    // Real `git-issue ls` output shape; before the fix, the
    // captured `title` started at `[open]` and the BUG-/FEAT-/TASK- prefix went
    // unrecognised (the shared NUMBERED_LINE_RE also rejects hex hashes, so
    // the whole body fell through), so every kind was `task` and `kinds=[bug]`
    // filtered empty.
    const stdout = [
      "0674395 [open] TASK-actor-position-physical-vs-spatial-split: split",
      "06cc3fb [open] BUG-server-host-config-dead: start.ts never passes hostname",
      "9203dc7 [open] FEAT-inventory-management-ui: UI",
      "",
    ].join("\n");
    const tickets = parseGitIssueList(stdout);
    expect(tickets.map((t) => [t.id, t.kind, t.title])).toEqual([
      ["GI-0674395", "task", "TASK-actor-position-physical-vs-spatial-split: split"],
      ["GI-06cc3fb", "bug", "BUG-server-host-config-dead: start.ts never passes hostname"],
      ["GI-9203dc7", "feature", "FEAT-inventory-management-ui: UI"],
    ]);
  });

  test("filterTickets(?, bugs) keeps git-issue tickets classified as bug", () => {
    // Regression: assemble what fetchTickets returns from `git-issue ls` on
    // loop-lore (1233+ open issues), confirm kinds=[bug] keeps every BUG- row.
    const stdout = [
      "0674395 [open] TASK-foo: foo",
      "06cc3fb [open] BUG-server-host-dead: dead",
      "9203dc7 [open] FEAT-inventory: ui",
      "9999fff [open] BUG-assets-serve-x-content-type: sniff",
      "",
    ].join("\n");
    const tickets = parseGitIssueList(stdout);
    const bugs = filterTickets(tickets, {
      mode: "list",
      scheme: "order",
      batches: false,
      kinds: ["bug"],
      sources: [],
      priorities: [],
      query: "",
    });
    expect(bugs.map((t) => t.id)).toEqual(["GI-06cc3fb", "GI-9999fff"]);
  });

  test("parseGitIssueList parses [closed] lines — state filtering lives in the invocation", () => {
    // dd159ba AC4: `git-issue ls --state=open` filters state at the source,
    // so the parser only strips the bracket token before classification.
    // A closed line reaching the parser means the caller asked for it
    // (e.g. an explicit `--state all` sweep).
    const stdout = [
      "6ed8545 [closed] EPIC-030: LLM Request Throughput & Message Scheduling",
      "136d857 [closed] EPIC-031: World & Locations",
      "8c07e16 [open]   EPIC-2026-23: Assistant Commands",
      "96970f5 [open]   EPIC-2026-24: Filtering & Pagination",
      "",
    ].join("\n");
    const tickets = parseGitIssueList(stdout);
    expect(tickets.map((t) => `${t.id} ${t.title}`)).toEqual([
      "GI-6ed8545 EPIC-030: LLM Request Throughput & Message Scheduling",
      "GI-136d857 EPIC-031: World & Locations",
      "GI-8c07e16 EPIC-2026-23: Assistant Commands",
      "GI-96970f5 EPIC-2026-24: Filtering & Pagination",
    ]);
  });
});

describe("planTickets done-status coverage", () => {
  test("planTickets skips tickets with status: duplicate-of-*", () => {
    // Regression: stub tickets closed via `Status: duplicate-of-epic-...`
    // must NOT surface as work items even when git-issue was closed via
    // `giwt state <id> closed`. The `.plan/tickets/*.md` frontmatter is the
    // source of truth here.
    const dir = tempDir("fw-plan-dup-");
    const ticketsDir = join(dir, ".plan", "tickets");
    mkdirSync(ticketsDir, { recursive: true });
    writeFileSync(
      join(ticketsDir, "EPIC-stub-open.md"),
      "# EPIC-stub-open: live epic\n\n**Status**: open\n",
    );
    writeFileSync(
      join(ticketsDir, "EPIC-stub-dup.md"),
      "# EPIC-stub-dup: duplicate epic\n\n**Status**: duplicate-of-epic-llm-queue\n",
    );
    writeFileSync(
      join(ticketsDir, "EPIC-stub-done.md"),
      "# EPIC-stub-done: done epic\n\n**Status**: ✅ Closed\n",
    );
    const tickets = planTickets(dir);
    expect(tickets.map((t) => t.id).sort()).toEqual(["EPIC-stub-open"]);
  });
});

describe("fetchTickets", () => {
  test("combines fs sources and gh; cli failures degrade to warnings", async () => {
    const dir = tempDir("fw-fetch-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nF-01 = "ledger job"\n');
    const pi = new FakePi();
    pi.scripted.push({ stdout: GH_JSON }); // gh call
    const { tickets, warnings } = await fetchTickets(pi, dir, {
      receipt: true,
      plan: false,
      gh: true,
      gitIssue: false,
      jira: false,
      glab: false,
      trackerCli: false,
      giwtLedger: false,
      giwtRuns: false,
      todo: false,
      merges: false,
      lint: false,
      typecheck: false,
      tests: false,
      knip: false,
      jscpd: false,
    });
    expect(tickets.map((t) => t.id)).toEqual(["F-01", "#12", "#13"]);
    expect(warnings).toEqual([]);
    expect(pi.execCalls[0]?.args).toEqual([
      "issue",
      "list",
      "--state",
      "open",
      "--limit",
      "30",
      "--json",
      "number,title,labels,url",
    ]);
  });

  test("git-issue ls is invoked with explicit --state=open", async () => {
    // dd159ba AC4: state filtering happens at the source invocation, not in
    // the parser — the args are pinned even though open is the tool default.
    const pi = new FakePi();
    pi.scripted.push({
      stdout: "06cc3fb [open] BUG-server-host-dead: dead\n6ed8545 [closed] EPIC-030: old epic\n",
    });
    const { tickets } = await fetchTickets(pi, tempDir("fw-gitissue-state-"), {
      receipt: false,
      plan: false,
      gh: false,
      gitIssue: true,
      jira: false,
      glab: false,
      trackerCli: false,
      giwtLedger: false,
      giwtRuns: false,
      todo: false,
      merges: false,
      lint: false,
      typecheck: false,
      tests: false,
      knip: false,
      jscpd: false,
    });
    expect(pi.execCalls.find((c) => c.command === "git-issue")?.args).toEqual([
      "ls",
      "--state=open",
    ]);
    // The parser keeps whatever it is fed — closed included.
    expect(tickets.map((t) => t.id)).toEqual(["GI-06cc3fb", "GI-6ed8545"]);
  });

  test("exec failures produce warnings, other sources still contribute", async () => {
    const pi = new FakePi();
    pi.throwOnExec = true;
    const { tickets, warnings } = await fetchTickets(pi, tempDir("fw-fail-"), {
      receipt: false,
      plan: false,
      gh: true,
      gitIssue: true,
      jira: false,
      glab: false,
      trackerCli: true,
      giwtLedger: false,
      giwtRuns: false,
      todo: false,
      merges: false,
      lint: false,
      typecheck: false,
      tests: false,
      knip: false,
      jscpd: false,
    });
    expect(tickets).toEqual([]);
    expect(warnings.some((w) => w.includes("gh issue list failed"))).toBe(true);
    expect(warnings.some((w) => w.includes("git-issue ls failed"))).toBe(true);
    expect(warnings.some((w) => w.includes("worktree tracker CLI"))).toBe(true);
  });

  test("fetchTickets returns uncapped results without a truncation warning", async () => {
    const many = Array.from({ length: MAX_TICKETS + 5 }, (_, i) => ticket({ id: `#${i}` }));
    const pi = new FakePi();
    pi.scripted.push({ stdout: JSON.stringify(many) });
    const { tickets, warnings } = await fetchTickets(pi, tempDir("fw-cap-"), {
      receipt: false,
      plan: false,
      gh: true,
      gitIssue: false,
      jira: false,
      glab: false,
      trackerCli: false,
      giwtLedger: false,
      giwtRuns: false,
      todo: false,
      merges: false,
      lint: false,
      typecheck: false,
      tests: false,
      knip: false,
      jscpd: false,
    });
    expect(tickets).toHaveLength(MAX_TICKETS + 5);
    expect(warnings).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Filters + prompts
// ---------------------------------------------------------------------------

describe("filterTickets", () => {
  const tickets = [
    ticket({ id: "#12", title: "fix hook", kind: "bug" }),
    ticket({ id: "F-2", title: "add feature", kind: "feature" }),
    ticket({ id: "B-1", title: "ledger crash", kind: "bug", source: "receipt", priority: "P1" }),
    ticket({ id: "TASK-x", title: "plan task", kind: "task", source: ".plan", priority: "P5" }),
  ];
  const base: FindWorkArgs = {
    mode: "list",
    scheme: "order",
    batches: false,
    kinds: [],
    sources: [],
    priorities: [],
    query: "",
  };

  test("no filters passes everything", () => {
    expect(filterTickets(tickets, base)).toHaveLength(4);
  });

  test("kind filter and query substring combine", () => {
    expect(filterTickets(tickets, { ...base, kinds: ["bug"] })).toHaveLength(2);
    expect(filterTickets(tickets, { ...base, query: "HOOK" })).toHaveLength(1);
    expect(filterTickets(tickets, { ...base, query: "missing" })).toHaveLength(0);
    expect(filterTickets(tickets, { ...base, kinds: ["bug"], query: "add feature" })).toHaveLength(
      0,
    );
  });

  test("--source/--priority filters combine with each other and repeat", () => {
    expect(filterTickets(tickets, { ...base, sources: ["receipt"] })).toHaveLength(1);
    expect(filterTickets(tickets, { ...base, sources: ["receipt", ".plan"] })).toHaveLength(2);
    // The factory default priority is P1, so P1 keeps three of the four.
    expect(filterTickets(tickets, { ...base, priorities: ["P1"] })).toHaveLength(3);
    expect(filterTickets(tickets, { ...base, priorities: ["P1", "P5"] })).toHaveLength(4);
    expect(
      filterTickets(tickets, { ...base, sources: ["receipt"], priorities: ["P0"] }),
    ).toHaveLength(0);
    expect(
      filterTickets(tickets, {
        ...base,
        sources: ["receipt", ".plan"],
        kinds: ["bug"],
        query: "crash",
      }),
    ).toHaveLength(1);
  });
});

describe("prompt builders", () => {
  const items = [labeled({ id: "#12", title: "fix hook" }, "1")];

  test("buildSelectedPrompt lists the batch and the directive", () => {
    const out = buildSelectedPrompt([items[0]?.ticket ?? ticket()], "do it now");
    expect(out).toContain("Work batch selected via /find-work:");
    expect(out).toContain("- [P1 #12] fix hook (github)");
    expect(out).toContain("User directive: do it now");
  });

  test("buildSelectedPrompt without directive falls back to priority-order work", () => {
    expect(buildSelectedPrompt([], "")).toContain("priority order");
  });

  test("buildChatPrompt carries the directive and the item list", () => {
    const out = buildChatPrompt(items, "why this order");
    expect(out).toContain("The user wants to discuss: why this order");
    expect(out).toContain("1. #12 — fix hook");
  });

  test("buildFindWorkAgentPrompt names detected sources and directive", () => {
    const out = buildFindWorkAgentPrompt(
      "/repo",
      {
        receipt: false,
        plan: true,
        gh: true,
        gitIssue: false,
        jira: true,
        glab: false,
        trackerCli: false,
        giwtLedger: false,
        giwtRuns: false,
        todo: false,
        merges: false,
        lint: false,
        typecheck: false,
        tests: false,
        knip: false,
        jscpd: false,
      },
      "list bug items",
    );
    expect(out).toContain("/repo");
    expect(out).toContain("gh yes");
    expect(out).toContain("User directive: list bug items");
    expect(out).toContain("ask tool");
  });
});

// ---------------------------------------------------------------------------
// Handler flows
// ---------------------------------------------------------------------------

describe("/find-work handler", () => {
  /** Run the handler with CLI bins off PATH so detection is deterministic. */
  async function run(pi: FakePi, args: string, ctx: ExtensionCommandContext): Promise<void> {
    const realPath = process.env.PATH;
    process.env.PATH = NO_PATH;
    try {
      await pi.commands.get("find-work")?.handler(args, ctx);
    } finally {
      process.env.PATH = realPath;
    }
  }

  function registered(): Map<string, { description?: string; handler: CommandHandler }> {
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    return pi.commands;
  }

  test("list mode renders without spending a turn", async () => {
    const dir = tempDir("fw-h-list-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nB-01 = "fix the crash"\n');
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "", makeCtx(dir, notified));
    expect(pi.sentUserMessages).toHaveLength(0);
    expect(notified[0]?.[0]).toContain("1. B-01 — fix the crash (receipt, bug, P3)");
    expect(notified[0]?.[1]).toBe("info");
  });

  test("list-bugs sugar filters to bug tickets", async () => {
    const dir = tempDir("fw-h-bugs-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[job]]\nB-01 = "fix the crash"\n[[job]]\nF-01 = "add export"\n',
    );
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "list-bugs", makeCtx(dir, notified));
    expect(notified[0]?.[0]).toContain("B-01");
    expect(notified[0]?.[0]).not.toContain("F-01");
  });

  test("--json emits the machine-readable roster instead of list text", async () => {
    const dir = tempDir("fw-h-json-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[job]]\nB-01 = "fix the crash"\n[[job]]\nF-01 = "add export"\n',
    );
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "--json", makeCtx(dir, notified));
    expect(pi.sentUserMessages).toHaveLength(0);
    const roster = JSON.parse(notified[0]?.[0] ?? "") as WorkTicket[];
    expect(notified[0]?.[1]).toBe("info");
    expect(roster).toHaveLength(2);
    expect(roster[0]).toMatchObject({
      id: "B-01",
      title: "fix the crash",
      source: "receipt",
      kind: "bug",
      priority: "P3",
      domain: "receipt",
    });
  });

  test("--json composes with --source/--priority and an ask directive, no dialog", async () => {
    const dir = tempDir("fw-h-jsonsrc-");
    const ticketsDir = join(dir, ".plan", "tickets");
    mkdirSync(ticketsDir, { recursive: true });
    writeFileSync(
      join(ticketsDir, "BUG-json-src.md"),
      "---\nlabels: [P1]\n---\n# JSON src bug\n\nbody mentions the directive text nowhere\n",
    );
    writeFileSync(join(ticketsDir, "TASK-json-src.md"), "# JSON src task\n");
    let asked = false;
    const askDialog: AskDialog = async () => {
      asked = true;
      return undefined;
    };
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(
      pi,
      "ask --json --source .plan --priority P1 directive words",
      makeCtx(dir, notified, askDialog),
    );
    expect(asked).toBe(false); // --json suppresses the interactive ask dialog
    expect(pi.sentUserMessages).toHaveLength(0); // and the agent fallback turn
    // Notices (e.g. the ask-relax line for a non-matching directive) may
    // precede the roster; the machine output is the first `[`-led message.
    const roster = JSON.parse(
      notified.map(([m]) => m).find((m) => m.startsWith("[")) ?? "<missing>",
    ) as WorkTicket[];
    expect(roster).toHaveLength(1);
    expect(roster[0]).toMatchObject({ id: "BUG-json-src", priority: "P1", source: ".plan" });
  });

  test("--json on an empty roster emits []", async () => {
    const dir = tempDir("fw-h-jsonempty-");
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "--json", makeCtx(dir, notified));
    expect(notified[0]?.[0]).toBe("[]");
  });

  test("query filter miss reports the miss", async () => {
    const dir = tempDir("fw-h-miss-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nB-01 = "fix the crash"\n');
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "nosuchthing", makeCtx(dir, notified));
    expect(notified[0]).toEqual(["no open work items found matching 'nosuchthing'", "info"]);
  });

  test("unknown list-* sugar errors without fetching", async () => {
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "list-wat", makeCtx(tempDir("fw-h-wat-"), notified));
    expect(notified[0]?.[1]).toBe("error");
    expect(pi.execCalls).toHaveLength(0);
  });

  test("no sources and no args prints usage info", async () => {
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "", makeCtx(tempDir("fw-h-usage-"), notified));
    expect(notified[0]?.[1]).toBe("info");
    expect(notified[0]?.[0]).toContain("usage:");
    expect(notified[0]?.[0]).toContain("sources: receipt no");
  });

  test("ask mode with askDialog: submit sends the selected batch turn", async () => {
    const dir = tempDir("fw-h-ask-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nB-01 = "fix the crash"\n');
    const notified: Array<[string, string | undefined]> = [];
    let askedQuestions: unknown;
    const askDialog: AskDialog = async (questions) => {
      askedQuestions = questions;
      const first = (questions as Array<{ options: Array<{ label: string }> }>)[0];
      return {
        kind: "submit",
        results: [
          {
            id: "receipt",
            question: "q",
            options: [],
            multi: true,
            selectedOptions: [first?.options[0]?.label ?? ""],
          },
        ],
      };
    };
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask propose fixes", makeCtx(dir, notified, askDialog));
    expect(askedQuestions).toBeDefined();
    expect(pi.sentUserMessages).toHaveLength(1);
    expect(pi.sentUserMessages[0]).toContain("[P3 B-01] fix the crash");
    expect(pi.sentUserMessages[0]).toContain("User directive: propose fixes");
  });

  test("ask mode chat result sends the discussion turn", async () => {
    const dir = tempDir("fw-h-chat-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nB-01 = "fix the crash"\n');
    const askDialog: AskDialog = async () => ({ kind: "chat" });
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask", makeCtx(dir, [], askDialog));
    expect(pi.sentUserMessages[0]).toContain("The user wants to discuss these tickets.");
  });

  test("ask mode cancel notifies without a turn", async () => {
    const dir = tempDir("fw-h-cancel-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nB-01 = "fix the crash"\n');
    const notified: Array<[string, string | undefined]> = [];
    const askDialog: AskDialog = async () => undefined;
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask", makeCtx(dir, notified, askDialog));
    expect(pi.sentUserMessages).toHaveLength(0);
    expect(notified[0]).toEqual(["find-work: cancelled", "info"]);
  });

  test("ask mode without askDialog falls back to the agent-search turn", async () => {
    const dir = tempDir("fw-h-noask-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nB-01 = "fix the crash"\n');
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask", makeCtx(dir, []));
    expect(pi.sentUserMessages).toHaveLength(1);
    expect(pi.sentUserMessages[0]).toContain("Present the result with the ask tool");
  });

  test("ask with zero fetched tickets falls back to the agent-search turn", async () => {
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask find anything", makeCtx(tempDir("fw-h-emptyask-"), notified));
    expect(pi.sentUserMessages).toHaveLength(1);
    expect(notified[0]?.[0]).toContain("no open items match 'find anything'");
  });

  test("ask mode filters dialog candidates by the query (FW-04)", async () => {
    const dir = tempDir("fw-h-asktopic-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(
      join(dir, ".omp", "receipt.toml"),
      '[[job]]\nB-01 = "fix the crash"\n\n[[job]]\nC-01 = "characters page layout"\n',
    );
    let askedLabels: string[] = [];
    let askedDescriptions: string[] = [];
    const askDialog: AskDialog = async (questions) => {
      const opts = (
        questions as Array<{ options: Array<{ label: string; description?: string }> }>
      ).flatMap((q) => q.options);
      askedLabels = opts.map((o) => o.label);
      askedDescriptions = opts.map((o) => o.description ?? "");
      return undefined;
    };
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask characters", makeCtx(dir, notified, askDialog));
    // Per-ticket options under the domain tab; the query filter keeps only
    // the matching ticket of the two in the same domain.
    expect(askedLabels).toHaveLength(1);
    expect(askedLabels[0]).toContain("C-01");
    expect(askedLabels[0]).toContain("characters page layout");
    expect(askedDescriptions).toHaveLength(1);
    expect(notified[0]).toEqual(["find-work: cancelled", "info"]);
  });

  test("ask pages a large domain into tag:N tabs with per-ticket options", async () => {
    const dir = tempDir("fw-h-askpage-");
    const jobs = Array.from(
      { length: 3 },
      (_, i) => `[[job]]\nB-${String(i).padStart(2, "0")} = "fix thing ${i}"\n`,
    ).join("");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), jobs);
    const askDialog: AskDialog = async (questions) => {
      const qs = questions as Array<{
        header: string;
        options: Array<{ label: string }>;
      }>;
      expect(qs.map((q) => q.header)).toEqual(["receipt", "receipt:1"]);
      expect(qs[1]?.options.map((o) => o.label)).toEqual(["3 B-02 — fix thing 2"]);
      return {
        kind: "submit",
        results: [
          {
            id: "receipt:1",
            question: "q",
            options: [],
            multi: true,
            selectedOptions: ["3 B-02 — fix thing 2"],
          },
        ],
      };
    };
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask --page 2 ship it", makeCtx(dir, [], askDialog));
    expect(pi.sentUserMessages).toHaveLength(1);
    // Only the selected ticket (B-02) is in the selected-batch turn.
    expect(pi.sentUserMessages[0]).toContain("B-02");
    expect(pi.sentUserMessages[0]).not.toContain("B-01");
    expect(pi.sentUserMessages[0]).not.toContain("B-00");
  });

  test("--max caps the pool with an accurate warning", async () => {
    const dir = tempDir("fw-h-maxcap-");
    const jobs = Array.from(
      { length: 7 },
      (_, i) => `[[job]]\nB-${String(i).padStart(2, "0")} = "fix thing ${i}"\n`,
    ).join("");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), jobs);
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "list --max 5", makeCtx(dir, notified));
    expect(notified[0]).toEqual(["showing first 5 of 7 matching items", "warning"]);
  });

  test("ask mode with a directive that matches nothing keeps the dialog, unfiltered", async () => {
    const dir = tempDir("fw-h-askprose-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nB-01 = "fix the crash"\n');
    const askDialog: AskDialog = async () => undefined;
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask propose fixes", makeCtx(dir, notified, askDialog));
    expect(notified[0]?.[0]).toContain("no open items match 'propose fixes'");
    expect(pi.sentUserMessages).toHaveLength(0); // cancelled dialog -> no turn
  });

  test("unknown dialog selection reports no selection", async () => {
    const dir = tempDir("fw-h-badsel-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    writeFileSync(join(dir, ".omp", "receipt.toml"), '[[job]]\nB-01 = "fix the crash"\n');
    const notified: Array<[string, string | undefined]> = [];
    const askDialog: AskDialog = async () => ({
      kind: "submit",
      results: [
        {
          id: "receipt",
          question: "q",
          options: [],
          multi: true,
          selectedOptions: ["ghost option"],
        },
      ],
    });
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask", makeCtx(dir, notified, askDialog));
    expect(pi.sentUserMessages).toHaveLength(0);
    expect(notified[0]).toEqual(["find-work: no tickets selected", "info"]);
  });

  test("description is a non-empty usage string", () => {
    const commands = registered();
    expect(commands.get("find-work")?.description).toContain(
      "/find-work [list|table|ask|orchestrate]",
    );
  });

  test("list mode truncates after filtering with an accurate warning", async () => {
    const dir = tempDir("fw-h-cap-");
    mkdirSync(join(dir, ".omp"), { recursive: true });
    const jobs = Array.from(
      { length: MAX_TICKETS + 5 },
      (_, i) => `[[job]]\nB-${String(i).padStart(2, "0")} = "fix thing ${i}"\n`,
    ).join("");
    writeFileSync(join(dir, ".omp", "receipt.toml"), jobs);
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "", makeCtx(dir, notified));
    expect(notified[0]).toEqual([
      `showing first ${MAX_TICKETS} of ${MAX_TICKETS + 5} matching items`,
      "warning",
    ]);
    expect(notified[1]?.[0]).toContain(`found ${MAX_TICKETS} open work item(s)`);
  });

  test("ask bugs surfaces filtered bugs beyond the raw cap instead of the agent fallback", async () => {
    const dir = tempDir("fw-h-askbugs-");
    const ticketsDir = join(dir, ".plan", "tickets");
    mkdirSync(ticketsDir, { recursive: true });
    for (let i = 0; i < MAX_TICKETS + 5; i++) {
      writeFileSync(
        join(ticketsDir, `FEAT-${String(i).padStart(3, "0")}.md`),
        `# FEAT: filler ${i}\n`,
      );
    }
    writeFileSync(join(ticketsDir, "BUG-real-crash.md"), "# BUG: real crash\n\n**Status**: open\n");
    writeFileSync(join(ticketsDir, "BUG-other-crash.md"), "# BUG: other crash\n");
    let askedQuestions: unknown;
    const askDialog: AskDialog = async (questions) => {
      askedQuestions = questions;
      return undefined;
    };
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "ask bugs", makeCtx(dir, [], askDialog));
    // Pre-fix regression: the raw first-40 slice was fs-order (all FEAT here),
    // so the bug filter emptied the list and ask mode fell back to the
    // agent-search turn instead of showing a dialog.
    expect(askedQuestions).toBeDefined();
    const qs = askedQuestions as Array<{ options: Array<{ label: string; description?: string }> }>;
    const labels = qs.flatMap((q) => q.options.map((o) => o.label));
    // Paged labels are tag/topic names: both BUG tickets share one domain,
    // so a single bare-label page covering both is expected.
    expect(labels).toHaveLength(2);
    expect(labels[0]).toContain("other crash");
    expect(labels[1]).toContain("real crash");
    expect(pi.sentUserMessages).toHaveLength(0);
  });

  test("plan scan is name-sorted so truncation samples deterministically", async () => {
    const dir = tempDir("fw-h-sort-");
    const ticketsDir = join(dir, ".plan", "tickets");
    mkdirSync(ticketsDir, { recursive: true });
    for (const name of ["TASK-zeta", "TASK-alpha", "TASK-mid"]) {
      writeFileSync(join(ticketsDir, `${name}.md`), `# ${name.replace("-", " ")}\n`);
    }
    const notified: Array<[string, string | undefined]> = [];
    const pi = new FakePi();
    registerFindWork(pi as unknown as ExtensionAPI);
    await run(pi, "", makeCtx(dir, notified));
    const out = notified[0]?.[0] ?? "";
    expect(out.indexOf("1. TASK-alpha")).toBeGreaterThan(-1);
    expect(out.indexOf("2. TASK-mid")).toBeGreaterThan(out.indexOf("1. TASK-alpha"));
    expect(out.indexOf("3. TASK-zeta")).toBeGreaterThan(out.indexOf("2. TASK-mid"));
  });
});

describe("giwtLedgerTickets", () => {
  test("returns [] when giwt unavailable (no giwt.toml)", () => {
    const dir = mkdtempSync(join(tmpdir(), "fw-giwt-noleg-"));
    try {
      expect(giwtLedgerTickets(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("maps ledger entries to work tickets with say-annotation priority", () => {
    const dir = mkdtempSync(join(tmpdir(), "fw-giwt-leg-"));
    try {
      mkdirSync(join(dir, "tree"), { recursive: true });
      mkdirSync(join(dir, ".tmp", "giwt"), { recursive: true });
      writeFileSync(join(dir, "giwt.toml"), '[paths]\ntree = "tree"\n');
      const records = [
        JSON.stringify({
          v: 1,
          ts: "2026-09-10T06:55:01Z",
          pid: 1,
          cmd: "new",
          branch: "auth",
          msg: "new auth :: fixing login",
        }),
        JSON.stringify({
          v: 1,
          ts: "2026-09-10T07:00:00Z",
          pid: 2,
          cmd: "commit",
          branch: "auth",
          msg: "commit auth",
        }),
      ];
      writeFileSync(join(dir, "tree", ".ledger.jsonl"), `${records.join("\n")}\n`);
      const tickets = giwtLedgerTickets(dir);
      expect(tickets.length).toBe(2);
      // Say-annotated record gets P2, bare record gets P3
      const sayTicket = tickets.find(
        (t) => t.msg?.includes("fixing login") || t.title.includes("fixing login"),
      );
      expect(sayTicket).toBeDefined();
      expect(sayTicket?.priority).toBe("P2");
      expect(sayTicket?.source).toBe("giwt-ledger");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("✅-resolved outcomes and bare observation records are not work", () => {
    const dir = mkdtempSync(join(tmpdir(), "fw-giwt-leg2-"));
    try {
      mkdirSync(join(dir, "tree"), { recursive: true });
      writeFileSync(join(dir, "giwt.toml"), '[paths]\ntree = "tree"\n');
      const records = [
        JSON.stringify({
          v: 1,
          ts: "t",
          pid: 1,
          cmd: "commit-wt",
          branch: "auth",
          msg: "commit-wt auth :: ✅ abc1234 fix: done",
        }),
        JSON.stringify({
          v: 1,
          ts: "t",
          pid: 2,
          cmd: "show",
          branch: "auth",
          msg: "show abc1234",
        }),
        JSON.stringify({
          v: 1,
          ts: "t",
          pid: 3,
          cmd: "issues",
          branch: "",
          msg: "issues",
        }),
        JSON.stringify({
          v: 1,
          ts: "t",
          pid: 4,
          cmd: "sync",
          branch: "dev",
          msg: "sync",
        }),
        JSON.stringify({
          v: 1,
          ts: "t",
          pid: 5,
          cmd: "show",
          branch: "auth",
          msg: "show abc :: inspect race window",
        }),
      ];
      writeFileSync(join(dir, "tree", ".ledger.jsonl"), `${records.join("\n")}\n`);
      const tickets = giwtLedgerTickets(dir);
      // ✅ outcome and bare observations (show/issues) drop; bare mutating
      // sync stays as P3 recent-activity, say-annotated show stays as P2.
      // Order-agnostic: readGiwtLedger reassigns ids/sort order.
      const byTitle = new Map(tickets.map((t) => [t.title, t]));
      expect([...byTitle.keys()].sort()).toEqual(["inspect race window", "sync"]);
      expect(byTitle.get("inspect race window")?.priority).toBe("P2");
      expect(byTitle.get("sync")?.priority).toBe("P3");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("giwtRunTickets", () => {
  test("returns [] when giwt unavailable", () => {
    const dir = mkdtempSync(join(tmpdir(), "fw-giwt-noruns-"));
    try {
      expect(giwtRunTickets(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("only surfaces abnormal runs (no end/exitCode)", () => {
    const dir = mkdtempSync(join(tmpdir(), "fw-giwt-runs-"));
    try {
      mkdirSync(join(dir, ".tmp", "giwt"), { recursive: true });
      writeFileSync(join(dir, "giwt.toml"), "[paths]\n");
      const runsDir = join(dir, ".tmp", "giwt", "runs");
      mkdirSync(join(runsDir, "20260910-1000-111-finalize"), { recursive: true });
      // Abnormal: no end/exitCode
      writeFileSync(
        join(runsDir, "20260910-1000-111-finalize", "meta.json"),
        JSON.stringify({
          v: 1,
          cmd: "finalize",
          args: ["mybranch"],
          branch: "mybranch",
          repoRoot: dir,
          pid: 111,
          start: "2026-09-10T10:00:00Z",
        }),
      );
      mkdirSync(join(runsDir, "20260910-1100-222-commit"), { recursive: true });
      // Normal: has end and exitCode
      writeFileSync(
        join(runsDir, "20260910-1100-222-commit", "meta.json"),
        JSON.stringify({
          v: 1,
          cmd: "commit",
          args: [],
          branch: "",
          repoRoot: dir,
          pid: 222,
          start: "2026-09-10T11:00:00Z",
          end: "2026-09-10T11:01:00Z",
          exitCode: 0,
        }),
      );
      const tickets = giwtRunTickets(dir);
      expect(tickets.length).toBe(1);
      expect(tickets[0].cmd ?? tickets[0].title).toContain("finalize");
      expect(tickets[0].kind).toBe("bug");
      expect(tickets[0].priority).toBe("P1");
      expect(tickets[0].source).toBe("giwt-run");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stale run dirs are suppressed; verified-at in meta.json overrides mtime", () => {
    // dd159ba AC5: run records older than ARTIFACT_STALE_DAYS stop
    // surfacing as work — the crash they describe has gone stale.
    const dir = tempDir("fw-giwt-runs-stale-");
    mkdirSync(join(dir, ".tmp", "giwt"), { recursive: true });
    writeFileSync(join(dir, "giwt.toml"), "[paths]\n");
    const runsDir = join(dir, ".tmp", "giwt", "runs");
    const day = 86_400_000;
    const oldSec = (Date.now() - (ARTIFACT_STALE_DAYS + 10) * day) / 1000;
    const abnormal = (cmd: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify(
        { v: 1, cmd, args: [], branch: "", repoRoot: dir, pid: 1, start: "t", ...extra },
        null,
        2,
      );
    const mkRun = (name: string, meta: string, ageSec?: number) => {
      const runDir = join(runsDir, name);
      mkdirSync(runDir, { recursive: true });
      writeFileSync(join(runDir, "meta.json"), meta);
      if (ageSec !== undefined) utimesSync(runDir, ageSec, ageSec);
    };

    mkRun("20260910-1000-111-oldcrash", abnormal("oldcrash"), oldSec);
    mkRun("20260910-1100-222-newcrash", abnormal("newcrash"));
    mkRun(
      "20260910-1200-333-verified",
      abnormal("verified", { "verified-at": new Date().toISOString() }),
      oldSec,
    );

    const titles = giwtRunTickets(dir).map((t) => t.title);
    expect(titles.some((t) => t.includes("oldcrash"))).toBe(false);
    expect(titles.some((t) => t.includes("newcrash"))).toBe(true);
    expect(titles.some((t) => t.includes("verified"))).toBe(true);
  });
});

describe("buildOrchestratePrompt", () => {
  test("includes domain grouping and subagent instructions", () => {
    const tickets: WorkTicket[] = [
      {
        id: "B-01",
        title: "fix crash",
        source: "receipt",
        kind: "bug",
        priority: "P0",
        domain: "receipt",
      },
      {
        id: "F-01",
        title: "add feature",
        source: ".plan",
        kind: "feature",
        priority: "P2",
        domain: "auth",
      },
    ];
    const labeled = labelTickets(tickets, "order");
    const sources = detectWorkSources(".", "/nonexistent");
    const prompt = buildOrchestratePrompt(labeled, sources, "");
    expect(prompt).toContain("Orchestrate work items");
    expect(prompt).toContain("Dependency analysis");
    expect(prompt).toContain("Parallel execution");
    expect(prompt).toContain("subagent");
    expect(prompt).toContain("receipt");
    expect(prompt).toContain("auth");
  });

  test("includes user directive when provided", () => {
    const tickets: WorkTicket[] = [
      { id: "T-01", title: "task", source: ".plan", kind: "task", priority: "P3", domain: "test" },
    ];
    const labeled = labelTickets(tickets, "order");
    const sources = detectWorkSources(".", "/nonexistent");
    const prompt = buildOrchestratePrompt(labeled, sources, "focus on auth bugs");
    expect(prompt).toContain("focus on auth bugs");
  });
});

// ---------------------------------------------------------------------------
// TODO comment scan
// ---------------------------------------------------------------------------

describe("todoCommentText", () => {
  test("strips marker and separators", () => {
    expect(todoCommentText("// TODO: refactor this", "TODO")).toBe("refactor this");
    expect(todoCommentText("# FIXME - broken edge", "FIXME")).toBe("broken edge");
    expect(todoCommentText("x = 1  # TODO", "TODO")).toBe("");
  });
});

describe("todoTickets", () => {
  test("FIXME sorts first as bug/P2, TODO follows as task/P3", () => {
    const dir = tempDir("fw-todo-");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "src", "a.ts"),
      "// header\n// TODO: write tests\nconst x = 1;\n// FIXME: off-by-one\nconst y = 2;\n// TODO: more tests\n",
    );
    writeFileSync(join(dir, "src", "b.ts"), "// TODO: document b\n");
    // Skipped: vendored deps, scratch dirs, markdown docs
    mkdirSync(join(dir, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "dep", "b.ts"), "// TODO: hidden\n");
    mkdirSync(join(dir, ".tmp"), { recursive: true });
    writeFileSync(join(dir, ".tmp", "c.ts"), "// TODO: scratch\n");
    writeFileSync(join(dir, "notes.md"), "# TODO: document\n");
    const tickets = todoTickets(dir);
    expect(tickets).toHaveLength(4);
    expect(tickets[0]?.id).toBe("TD-01");
    expect(tickets[0]?.kind).toBe("bug");
    expect(tickets[0]?.priority).toBe("P2");
    expect(tickets[0]?.source).toBe("todo");
    expect(tickets[0]?.title).toContain("FIXME");
    expect(tickets[0]?.title).toContain("src/a.ts:4");
    expect(tickets[1]?.kind).toBe("task");
    expect(tickets[1]?.title).toContain("src/a.ts:2");
    expect(tickets[2]?.title).toContain("src/a.ts:6");
    expect(tickets[3]?.title).toContain("src/b.ts:1");
    expect(tickets[0]?.domain).toBe("src");
  });

  test("empty and oversized lines are skipped", () => {
    const dir = tempDir("fw-todo-edge-");
    writeFileSync(join(dir, "ok.ts"), "const x = 1;\n");
    writeFileSync(join(dir, "big.ts"), `// TODO: ${"x".repeat(600)}\n`);
    expect(todoTickets(dir)).toEqual([]);
  });

  test("markers outside comments and inside test files are skipped", () => {
    const dir = tempDir("fw-todo-prec-");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "src", "a.ts"),
      'const m = x === "FIXME" ? "FIXME" : "TODO";\n// TODO: real work\n// TODO\n// TODO: x\n',
    );
    writeFileSync(join(dir, "src", "a.test.ts"), "// TODO: scaffold\n");
    mkdirSync(join(dir, "__tests__"), { recursive: true });
    writeFileSync(join(dir, "__tests__", "b.ts"), "// TODO: fixture\n");
    const tickets = todoTickets(dir);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.title).toContain("real work");
  });

  test("nested checkouts (worktrees, submodules) are never scanned", () => {
    // Resource contract: mkdtemp dir owned by this test, removed in the
    // shared afterEach; no fixed paths, no shared state.
    const dir = tempDir("fw-todo-nested-");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "root.ts"), "// TODO: root work\n");
    mkdirSync(join(dir, "tree", "wt-copy", "src"), { recursive: true });
    // giwt worktree shape: `.git` is a FILE pointing at the main repo.
    writeFileSync(join(dir, "tree", "wt-copy", ".git"), "gitdir: ../../.git/worktrees/wt-copy\n");
    writeFileSync(join(dir, "tree", "wt-copy", "src", "copy.ts"), "// TODO: duplicate surface\n");
    // Submodule/full-clone shape: `.git` is a directory.
    mkdirSync(join(dir, "vendor-checkout", ".git"), { recursive: true });
    writeFileSync(join(dir, "vendor-checkout", "v.ts"), "// TODO: vendored surface\n");
    const tickets = todoTickets(dir);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.title).toContain("root work");
  });
});

describe("hasTodoSource", () => {
  test("true with code files, false for docs-only or empty dirs", () => {
    const code = tempDir("fw-todosrc-");
    writeFileSync(join(code, "a.ts"), "const x = 1;\n");
    expect(hasTodoSource(code)).toBe(true);
    const docs = tempDir("fw-tododocs-");
    writeFileSync(join(docs, "README.md"), "# hi\n");
    expect(hasTodoSource(docs)).toBe(false);
    expect(hasTodoSource(tempDir("fw-todoempty-"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Merge queue parsers
// ---------------------------------------------------------------------------

describe("merge parsers", () => {
  test("parseBranchLines rejoins piped subjects", () => {
    const out = parseBranchLines(
      "feat-x|abc123|Add x|2026-09-01\nfeat-y|def456|a|b|c|2026-09-02\n",
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ name: "feat-x", sha: "abc123", subject: "Add x", date: "2026-09-01" });
    expect(out[1]?.subject).toBe("a|b|c");
  });

  test("parseBranchLines tolerates pipes inside branch names", () => {
    const out = parseBranchLines("feat|y|def456|ship it|2026-09-02\n");
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      name: "feat|y",
      sha: "def456",
      subject: "ship it",
      date: "2026-09-02",
    });
  });

  test("parseRevCounts reads behind/ahead pair", () => {
    expect(parseRevCounts("3\t5\n")).toEqual({ behind: 3, ahead: 5 });
    expect(parseRevCounts("oops")).toBeNull();
  });

  test("parseMergeBase extracts branch from origin HEAD", () => {
    expect(parseMergeBase("refs/remotes/origin/dev\n")).toBe("dev");
    expect(parseMergeBase("")).toBeNull();
  });

  test("parseWorktreePorcelain handles branch, detached, bare, and prunable blocks", () => {
    const raw = [
      "worktree /r",
      "HEAD aaa",
      "branch refs/heads/dev",
      "",
      "worktree /r/tree/x",
      "HEAD bbb",
      "detached",
      "",
      "worktree /r/tree/y",
      "HEAD ccc",
      "branch refs/heads/feat",
      "bare",
      "",
      "worktree /r/tree/old",
      "HEAD ddd",
      "branch refs/heads/old",
      "prunable gitdir file points to non-existent location",
      "",
    ].join("\n");
    const out = parseWorktreePorcelain(raw);
    expect(out).toHaveLength(4);
    expect(out[0]).toEqual({
      path: "/r",
      head: "aaa",
      branch: "dev",
      bare: false,
      detached: false,
      prunable: null,
    });
    expect(out[1]?.branch).toBeNull();
    expect(out[1]?.detached).toBe(true);
    expect(out[2]?.bare).toBe(true);
    expect(out[3]?.prunable).toBe("gitdir file points to non-existent location");
  });

  test("parseStatusShort counts modified vs untracked", () => {
    expect(parseStatusShort(" M a\nA  b\n?? c\n")).toEqual({ modified: 2, untracked: 1, total: 3 });
    expect(parseStatusShort("")).toEqual({ modified: 0, untracked: 0, total: 0 });
  });
});

describe("fetchMergeTickets", () => {
  test("unmerged branches and dirty worktrees become tickets; protected filtered", async () => {
    const pi = new FakePi();
    const root = tempDir("fw-merge-");
    pi.scripted.push(
      { stdout: "refs/remotes/origin/dev\n" }, // symbolic-ref
      { stdout: "feat-x|abc123|Add x|2026-09-01\nmain|def456|Release|2026-09-02\n" }, // branch list
      { stdout: "1\t2\n" }, // rev-list feat-x
      {
        stdout: [
          `worktree ${root}`,
          "HEAD aaa",
          "branch refs/heads/dev",
          "",
          `worktree ${join(root, "tree", "feat-y")}`,
          "HEAD bbb",
          "branch refs/heads/feat-y",
          "",
          `worktree ${join(root, "tree", "old")}`,
          "HEAD ccc",
          "branch refs/heads/old",
          "prunable gitdir file points to non-existent location",
          "",
        ].join("\n"),
      }, // worktree list
      { stdout: "" }, // status: root clean
      { stdout: " M src/a.ts\n?? scratch.txt\n" }, // status: feat-y dirty
    );
    const tickets = await fetchMergeTickets(pi, root);
    expect(tickets.map((t) => t.id)).toEqual(["WT-feat-y", "WT-old", "feat-x"]);
    const wt = tickets[0];
    expect(wt?.priority).toBe("P1");
    expect(wt?.domain).toBe("worktrees");
    expect(wt?.title).toContain("1 modified, 1 untracked");
    expect(tickets[1]?.priority).toBe("P3");
    expect(tickets[1]?.title).toContain("prunable worktree");
    expect(tickets[1]?.title).toContain("git worktree prune");
    const br = tickets[2];
    expect(br?.priority).toBe("P2");
    expect(br?.domain).toBe("branches");
    expect(br?.title).toContain("2 ahead, 1 behind");
  });

  test("falls back to local dev branch and skips uncountable branches", async () => {
    const pi = new FakePi();
    const root = tempDir("fw-mergefb-");
    pi.scripted.push(
      { stdout: "" }, // symbolic-ref empty → probe locals
      { stdout: "  dev\n" }, // branch --list dev
      { stdout: "gone|a1b2c3d|Gone|2026-01-01\nlive|e4f5a6b|Live|2026-02-02\n" },
      { stdout: "oops" }, // rev-list gone → unparseable, skipped
      { stdout: "0\t1\n" }, // rev-list live
      { stdout: [`worktree ${root}`, "HEAD aaa", "branch refs/heads/dev", ""].join("\n") },
      { stdout: "" }, // clean
    );
    const tickets = await fetchMergeTickets(pi, root);
    expect(tickets.map((t) => t.id)).toEqual(["live"]);
  });
});

// ---------------------------------------------------------------------------
// Tool cluster detection + parsers
// ---------------------------------------------------------------------------

describe("tool detection", () => {
  test("detectLintTool prefers eslint, then biome, then oxlint", () => {
    const dir = tempDir("fw-lintdet-");
    expect(detectLintTool(dir)).toBeNull();
    writeFileSync(join(dir, ".oxlintrc.json"), "{}\n");
    expect(detectLintTool(dir)).toBe("oxlint");
    writeFileSync(join(dir, "biome.json"), "{}\n");
    expect(detectLintTool(dir)).toBe("biome");
    writeFileSync(join(dir, "eslint.config.js"), "export default [];\n");
    expect(detectLintTool(dir)).toBe("eslint");
  });

  test("detectLintTool finds oxlint via package.json dep or script", () => {
    const dep = tempDir("fw-lintoxdep-");
    writeFileSync(join(dep, "package.json"), JSON.stringify({ devDependencies: { oxlint: "^1" } }));
    expect(detectLintTool(dep)).toBe("oxlint");
    const scr = tempDir("fw-lintoxscr-");
    writeFileSync(join(scr, "package.json"), JSON.stringify({ scripts: { oxlint: "oxlint src" } }));
    expect(detectLintTool(scr)).toBe("oxlint");
  });

  test("hasTestScript reads package.json scripts", () => {
    const dir = tempDir("fw-testdet-");
    expect(hasTestScript(dir)).toBe(false);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }));
    expect(hasTestScript(dir)).toBe(true);
  });

  test("hasKnip via config, package key, or dep", () => {
    const cfg = tempDir("fw-knipcfg-");
    writeFileSync(join(cfg, "knip.json"), "{}\n");
    expect(hasKnip(cfg)).toBe(true);
    const key = tempDir("fw-knipkey-");
    writeFileSync(join(key, "package.json"), JSON.stringify({ knip: {} }));
    expect(hasKnip(key)).toBe(true);
    const dep = tempDir("fw-knipdep-");
    writeFileSync(join(dep, "package.json"), JSON.stringify({ devDependencies: { knip: "^5" } }));
    expect(hasKnip(dep)).toBe(true);
    expect(hasKnip(tempDir("fw-knipno-"))).toBe(false);
  });

  test("hasJscpd via config, dep, or script", () => {
    const cfg = tempDir("fw-jscfg-");
    writeFileSync(join(cfg, ".jscpd.json"), "{}\n");
    expect(hasJscpd(cfg)).toBe(true);
    const scr = tempDir("fw-jsscr-");
    writeFileSync(join(scr, "package.json"), JSON.stringify({ scripts: { dup: "jscpd src" } }));
    expect(hasJscpd(scr)).toBe(true);
    expect(hasJscpd(tempDir("fw-jsno-"))).toBe(false);
  });

  test("hasGitRepo checks .git presence", () => {
    const dir = tempDir("fw-gitrepo-");
    expect(hasGitRepo(dir)).toBe(false);
    mkdirSync(join(dir, ".git"));
    expect(hasGitRepo(dir)).toBe(true);
  });
});

describe("tool parsers", () => {
  test("parseEslintJson maps severity to bug/task", () => {
    const out = parseEslintJson(
      JSON.stringify([
        {
          filePath: "/r/src/a.ts",
          messages: [{ ruleId: "no-unused-vars", severity: 2, message: "Unused.", line: 3 }],
        },
        {
          filePath: "/r/src/b.ts",
          messages: [{ ruleId: null, severity: 1, message: "Warn.", line: 1 }],
        },
      ]),
      "/r",
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      file: "src/a.ts",
      line: 3,
      rule: "no-unused-vars",
      message: "Unused.",
      error: true,
    });
    expect(out[1]?.rule).toBe("eslint");
    expect(out[1]?.error).toBe(false);
    expect(parseEslintJson("", "/r")).toEqual([]);
    expect(() => parseEslintJson("nope", "/r")).toThrow();
  });

  test("parseBiomeOutput reads header lines and correctness mapping", () => {
    const raw = [
      "src/a.ts:3:7 lint/correctness/noUnusedVariables ━━━━━━━━━━",
      "",
      "  ! Unused variable.",
      "",
      "src/b.ts:1:1 lint/style/useConst ━━━━━━━━━━",
      "",
      "  ! Use const.",
      "",
      "Checked 2 files. Found 2 warnings.",
    ].join("\n");
    const out = parseBiomeOutput(raw, "/r");
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      file: "src/a.ts",
      line: 3,
      rule: "lint/correctness/noUnusedVariables",
      message: "Unused variable.",
      error: true,
    });
    expect(out[1]?.error).toBe(false);
  });

  test("parseOxlintJson reads the verified diagnostics shape", () => {
    const out = parseOxlintJson(
      JSON.stringify({
        diagnostics: [
          {
            message: "No debugger",
            code: "eslint(no-debugger)",
            severity: "error",
            filename: "/r/bad.ts",
            labels: [{ span: { line: 2, column: 1 } }],
          },
          {
            message: "Unused",
            code: "eslint(no-unused-vars)",
            severity: "warning",
            filename: "/r/bad.ts",
            labels: [],
          },
        ],
      }),
      "/r",
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      file: "bad.ts",
      line: 2,
      rule: "eslint(no-debugger)",
      message: "No debugger",
      error: true,
    });
    expect(out[1]?.line).toBe(0);
    expect(parseOxlintJson("", "/r")).toEqual([]);
    expect(() => parseOxlintJson("nope", "/r")).toThrow();
    expect(() => parseOxlintJson("{}", "/r")).toThrow();
  });

  test("parseTscOutput reads file(line,col) error lines", () => {
    const out = parseTscOutput(
      "src/a.ts(3,7): error TS2322: Type 'string' is not assignable.\nFound 1 error.\n",
      "/r",
    );
    expect(out).toEqual([
      { file: "src/a.ts", line: 3, code: "TS2322", message: "Type 'string' is not assignable." },
    ]);
  });

  test("parseTestOutput reads bun, jest, pytest, and go failures", () => {
    const raw = [
      "(fail) suite > breaks [0.5ms]",
      "FAIL src/other.test.ts",
      "FAILED test_x.py::test_y - boom",
      "--- FAIL: TestThing (0.00s)",
      "ok  all good",
    ].join("\n");
    const out = parseTestOutput(raw);
    expect(out.map((f) => f.name)).toEqual([
      "suite > breaks",
      "src/other.test.ts",
      "test_x.py::test_y - boom",
      "TestThing",
    ]);
  });

  test("parseTestOutput falls back to a summary ticket", () => {
    expect(parseTestOutput("3 failed, 10 passed")).toEqual([
      { name: "3 failing (see test output)" },
    ]);
    expect(parseTestOutput("0 fail")).toEqual([]);
    expect(parseTestOutput("all green")).toEqual([]);
  });

  test("parseKnipIssues handles the issues array shape", () => {
    const out = parseKnipIssues({
      issues: [
        { file: "src/a.ts", exports: [], files: [{ name: "src/a.ts" }] },
        { file: "src/b.ts", exports: [{ name: "oldFn", line: 4 }], files: [] },
      ],
    });
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ kind: "file", file: "src/a.ts", name: "src/a.ts", line: undefined });
    expect(out[1]).toEqual({ kind: "export", file: "src/b.ts", name: "oldFn", line: 4 });
    expect(parseKnipIssues({})).toEqual([]);
  });

  test("parseJscpdReport reads duplications", () => {
    const out = parseJscpdReport({
      duplicates: [
        {
          firstFile: { name: "a.ts", startLoc: { line: 1 } },
          secondFile: { name: "b.ts", startLoc: { line: 10 } },
          lines: 6,
        },
      ],
    });
    expect(out).toEqual([{ a: "a.ts", lineA: 1, b: "b.ts", lineB: 10, lines: 6 }]);
    expect(parseJscpdReport({ duplicates: [] })).toEqual([]);
    expect(() => parseJscpdReport({})).toThrow();
  });
});

describe("fetchToolTickets", () => {
  const allOff = {
    receipt: false,
    plan: false,
    gh: false,
    gitIssue: false,
    jira: false,
    glab: false,
    trackerCli: false,
    giwtLedger: false,
    giwtRuns: false,
    todo: false,
    merges: false,
    lint: false,
    typecheck: false,
    tests: false,
    knip: false,
    jscpd: false,
  };

  test("eslint findings become LT tickets, failures become warnings", async () => {
    const pi = new FakePi();
    // Force the direct-runner path even where a giwt binary exists.
    pi.throwMatching = ["giwt"];
    pi.scripted.push({
      stdout: JSON.stringify([
        {
          filePath: "/r/src/a.ts",
          messages: [{ ruleId: "no-debugger", severity: 2, message: "No.", line: 2 }],
        },
      ]),
    });
    const root = tempDir("fw-tooleslint-");
    writeFileSync(join(root, "eslint.config.js"), "export default [];\n");
    const { tickets, warnings } = await fetchToolTickets(pi, root, { ...allOff, lint: true });
    expect(warnings).toEqual([]);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.id).toBe("LT-01");
    expect(tickets[0]?.kind).toBe("bug");
    expect(tickets[0]?.domain).toBe("lint");
    expect(tickets[0]?.title).toContain("src/a.ts:2");

    const pi2 = new FakePi();
    pi2.throwOnExec = true;
    const failed = await fetchToolTickets(pi2, root, { ...allOff, lint: true });
    expect(failed.tickets).toEqual([]);
    expect(failed.warnings.some((w) => w.includes("lint scan failed"))).toBe(true);
  });

  test("tsc errors and test failures map to P1 bugs", async () => {
    const pi = new FakePi();
    pi.throwMatching = ["giwt"];
    pi.scripted.push({ stdout: "src/a.ts(3,7): error TS2322: Bad.\n" });
    pi.scripted.push({ stdout: "(fail) suite > breaks\n" });
    const root = tempDir("fw-toolstsc-");
    writeFileSync(join(root, "tsconfig.json"), "{}\n");
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }));
    const { tickets } = await fetchToolTickets(pi, root, {
      ...allOff,
      typecheck: true,
      tests: true,
    });
    expect(tickets.map((t) => t.id)).toEqual(["TS-01", "TT-01"]);
    expect(tickets.every((t) => t.priority === "P1")).toBe(true);
  });

  test("knip and biome findings map to cleanup tickets", async () => {
    const pi = new FakePi();
    pi.throwMatching = ["giwt"];
    // fetchToolTickets runs lint before knip — script in call order.
    pi.scripted.push({
      stdout: "src/b.ts:1:1 lint/style/useConst ━━━\n\n  ! Use const.\n",
    });
    pi.scripted.push({
      stdout: JSON.stringify({
        issues: [{ file: "src/old.ts", exports: [], files: [{ name: "src/old.ts" }] }],
      }),
    });
    const root = tempDir("fw-toolsknip-");
    writeFileSync(join(root, "knip.json"), "{}\n");
    writeFileSync(join(root, "biome.json"), "{}\n");
    const { tickets } = await fetchToolTickets(pi, root, { ...allOff, knip: true, lint: true });
    expect(tickets.map((t) => t.id)).toEqual(["LT-01", "KN-01"]);
    expect(tickets[1]?.domain).toBe("knip");
    expect(tickets[0]?.kind).toBe("task");
  });
});

describe("fetchTickets tool wiring", () => {
  test("todo, merges, and tools contribute alongside classic sources", async () => {
    const root = tempDir("fw-wire-");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "// TODO: wire it\n");
    writeFileSync(join(root, "eslint.config.js"), "export default [];\n");
    const pi = new FakePi();
    pi.throwMatching = ["giwt"];
    pi.scripted.push({
      stdout: JSON.stringify([
        {
          filePath: join(root, "src", "a.ts"),
          messages: [{ ruleId: "x", severity: 1, message: "W.", line: 1 }],
        },
      ]),
    });
    const { tickets, warnings } = await fetchTickets(pi, root, {
      receipt: false,
      plan: false,
      gh: false,
      gitIssue: false,
      jira: false,
      glab: false,
      trackerCli: false,
      giwtLedger: false,
      giwtRuns: false,
      todo: true,
      merges: false,
      lint: true,
      typecheck: false,
      tests: false,
      knip: false,
      jscpd: false,
    });
    expect(warnings).toEqual([]);
    expect(tickets.map((t) => t.id).sort()).toEqual(["LT-01", "TD-01"]);
  });
});

// ---------------------------------------------------------------------------
// Tool runners: oxlint, jscpd, merge failure paths
// ---------------------------------------------------------------------------

describe("fetchToolTickets runners", () => {
  test("oxlint JSON findings map to LT tickets; repo-pinned bin preferred", async () => {
    const pi = new FakePi();
    pi.throwMatching = ["giwt"];
    pi.scripted.push({
      stdout: JSON.stringify({
        diagnostics: [
          {
            message: "No debugger",
            code: "eslint(no-debugger)",
            severity: "error",
            filename: "bad.ts",
            labels: [{ span: { line: 2, column: 1 } }],
          },
        ],
      }),
    });
    const root = tempDir("fw-toolsox-");
    writeFileSync(join(root, ".oxlintrc.json"), "{}\n");
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(root, "node_modules", ".bin", "oxlint"), "#!/bin/sh\n");
    const { tickets, warnings } = await fetchToolTickets(pi, root, {
      receipt: false,
      plan: false,
      gh: false,
      gitIssue: false,
      jira: false,
      glab: false,
      trackerCli: false,
      giwtLedger: false,
      giwtRuns: false,
      todo: false,
      merges: false,
      lint: true,
      typecheck: false,
      tests: false,
      knip: false,
      jscpd: false,
    });
    expect(warnings).toEqual([]);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.id).toBe("LT-01");
    expect(tickets[0]?.kind).toBe("bug");
    expect(tickets[0]?.title).toContain("bad.ts:2");
    expect(
      pi.execCalls.some((c) => c.command === join(root, "node_modules", ".bin", "oxlint")),
    ).toBe(true);
  });

  test("jscpd duplications map to CPD tickets", async () => {
    const report = {
      duplicates: [
        {
          firstFile: { name: "a.ts", startLoc: { line: 3 } },
          secondFile: { name: "b.ts", startLoc: { line: 8 } },
          lines: 12,
        },
      ],
    };
    const pi = {
      execCalls: [] as Array<{ command: string; args: string[] }>,
      async exec(command: string, args: string[]): Promise<{ stdout?: string }> {
        this.execCalls.push({ command, args });
        const o = args.indexOf("-o");
        if (o >= 0 && args[o + 1]) {
          writeFileSync(join(args[o + 1], "jscpd-report.json"), JSON.stringify(report));
        }
        return { stdout: "" };
      },
    };
    const root = tempDir("fw-toolsjscpd-");
    writeFileSync(join(root, ".jscpd.json"), "{}\n");
    const { tickets, warnings } = await fetchToolTickets(pi, root, {
      receipt: false,
      plan: false,
      gh: false,
      gitIssue: false,
      jira: false,
      glab: false,
      trackerCli: false,
      giwtLedger: false,
      giwtRuns: false,
      todo: false,
      merges: false,
      lint: false,
      typecheck: false,
      tests: false,
      knip: false,
      jscpd: true,
    });
    expect(warnings).toEqual([]);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.id).toBe("CPD-01");
    expect(tickets[0]?.domain).toBe("duplication");
    expect(tickets[0]?.title).toContain("12 duplicated lines: a.ts:3 ↔ b.ts:8");
    expect(pi.execCalls.some((c) => c.command === "jscpd")).toBe(true);
  });
});

describe("fetchMergeTickets failure paths", () => {
  test("unresolvable base warns instead of throwing", async () => {
    const pi = new FakePi();
    pi.throwOnExec = true;
    const { tickets, warnings } = await fetchTickets(pi, tempDir("fw-mergenobase-"), {
      receipt: false,
      plan: false,
      gh: false,
      gitIssue: false,
      jira: false,
      glab: false,
      trackerCli: false,
      giwtLedger: false,
      giwtRuns: false,
      todo: false,
      merges: true,
      lint: false,
      typecheck: false,
      tests: false,
      knip: false,
      jscpd: false,
    });
    expect(tickets).toEqual([]);
    expect(warnings.some((w) => w.includes("git branch/worktree scan failed"))).toBe(true);
  });

  test("vanished branches and broken worktrees are skipped", async () => {
    const pi = new FakePi();
    pi.throwMatching = ["rev-list", "status"];
    const root = tempDir("fw-mergeskip-");
    pi.scripted.push(
      { stdout: "refs/remotes/origin/dev\n" },
      { stdout: "gone|a1b2c3d|Gone|2026-01-01\n" },
      {
        stdout: [`worktree ${root}`, "HEAD aaa", "branch refs/heads/dev", ""].join("\n"),
      },
    );
    const tickets = await fetchMergeTickets(pi, root);
    expect(tickets).toEqual([]);
    expect(pi.execCalls).toHaveLength(5);
  });
});

// ---------------------------------------------------------------------------
// giwt doctor delegation
// ---------------------------------------------------------------------------

describe("parseDoctorReport", () => {
  test("parses the v1 report shape", () => {
    const checks = parseDoctorReport(
      JSON.stringify({
        version: 1,
        root: "/r",
        checks: [{ id: "lint", tool: "oxlint", ok: true, findings: [] }],
      }),
    );
    expect(checks).toHaveLength(1);
    expect(checks[0]?.id).toBe("lint");
  });

  test("throws on garbage, wrong version, and missing checks", () => {
    expect(() => parseDoctorReport("nope")).toThrow();
    expect(() => parseDoctorReport(JSON.stringify({ version: 2, checks: [] }))).toThrow();
    expect(() => parseDoctorReport(JSON.stringify({ version: 1 }))).toThrow();
  });

  test("tolerates run-record chatter before the JSON", () => {
    const checks = parseDoctorReport(
      "Run record: /tmp/x/.tmp/giwt/runs/20260916T000000-1-doctor\n" +
        JSON.stringify({ version: 1, root: "/r", checks: [] }),
    );
    expect(checks).toEqual([]);
  });
});

describe("mapDoctorReport", () => {
  const wanted = new Set<DoctorCheck>(["lint", "typecheck", "tests", "knip", "jscpd"]);

  test("maps each check to prefixed tickets with source priorities", () => {
    const { tickets, warnings } = mapDoctorReport(
      [
        {
          id: "lint",
          tool: "oxlint",
          ok: true,
          findings: [
            { file: "a.ts", line: 1, rule: "r1", message: "Bad.", severity: "error", kind: "bug" },
            {
              file: "b.ts",
              line: 2,
              rule: "r2",
              message: "Meh.",
              severity: "warning",
              kind: "task",
            },
          ],
        },
        {
          id: "typecheck",
          tool: "tsc",
          ok: true,
          findings: [
            {
              file: "c.ts",
              line: 3,
              rule: "TS1",
              message: "Bad type.",
              severity: "error",
              kind: "bug",
            },
          ],
        },
        {
          id: "tests",
          tool: "bun",
          ok: true,
          findings: [{ message: "suite > breaks", severity: "error", kind: "bug" }],
        },
        {
          id: "knip",
          tool: "knip",
          ok: true,
          findings: [
            {
              file: "d.ts",
              rule: "knip:export",
              message: "export: old",
              severity: "warning",
              kind: "task",
            },
          ],
        },
        {
          id: "jscpd",
          tool: "jscpd",
          ok: true,
          findings: [
            { file: "e.ts", message: "2 duplicated lines", severity: "warning", kind: "task" },
          ],
        },
      ],
      "/r",
      wanted,
    );
    expect(warnings).toEqual([]);
    expect(tickets.map((t) => t.id)).toEqual([
      "LT-01",
      "LT-02",
      "TS-03",
      "TT-04",
      "KN-05",
      "CPD-06",
    ]);
    expect(tickets.map((t) => t.priority)).toEqual(["P2", "P3", "P1", "P1", "P3", "P3"]);
    expect(tickets.map((t) => t.source)).toEqual([
      "lint",
      "lint",
      "typecheck",
      "tests",
      "knip",
      "jscpd",
    ]);
    expect(tickets[2]?.title).toContain("TS1");
    expect(tickets[3]?.title).toContain("FAIL");
  });

  test("keeps only wanted checks and surfaces check errors as warnings", () => {
    const { tickets, warnings } = mapDoctorReport(
      [
        { id: "lint", tool: "x", ok: false, error: "boom", findings: [] },
        {
          id: "todo",
          tool: "comment-scan",
          ok: true,
          findings: [{ message: "T.", severity: "warning", kind: "task" }],
        },
      ],
      "/r",
      new Set(["lint"]),
    );
    expect(tickets).toEqual([]);
    expect(warnings).toEqual(["lint: boom"]);
  });
});

describe("fetchViaDoctor", () => {
  function withFakeGiwtBin(): { bin: string; restore: () => void } {
    const bin = tempDir("fw-giwtbin-");
    writeFileSync(join(bin, "giwt"), "#!/bin/sh\n");
    const saved = process.env.PATH ?? "";
    process.env.PATH = `${bin}:${saved}`;
    return {
      bin,
      restore: () => {
        process.env.PATH = saved;
      },
    };
  }

  const allOff = {
    receipt: false,
    plan: false,
    gh: false,
    gitIssue: false,
    jira: false,
    glab: false,
    trackerCli: false,
    giwtLedger: false,
    giwtRuns: false,
    todo: false,
    merges: false,
    lint: false,
    typecheck: false,
    tests: false,
    knip: false,
    jscpd: false,
  };

  test("prefers one doctor call and maps all five tool checks", async () => {
    const { restore } = withFakeGiwtBin();
    try {
      const pi = new FakePi();
      pi.scripted.push({
        stdout: JSON.stringify({
          version: 1,
          root: "/r",
          checks: [
            {
              id: "lint",
              tool: "oxlint",
              ok: true,
              findings: [
                {
                  file: "a.ts",
                  line: 1,
                  rule: "r",
                  message: "Bad.",
                  severity: "error",
                  kind: "bug",
                },
              ],
            },
            { id: "typecheck", tool: "tsc", ok: true, findings: [] },
            {
              id: "tests",
              tool: "bun",
              ok: true,
              findings: [{ message: "s > t", severity: "error", kind: "bug" }],
            },
            { id: "knip", tool: "knip", ok: true, findings: [] },
            {
              id: "jscpd",
              tool: "jscpd",
              ok: true,
              findings: [{ file: "d.ts", message: "dup", severity: "warning", kind: "task" }],
            },
          ],
        }),
      });
      const root = tempDir("fw-doctor-");
      const { tickets, warnings } = await fetchToolTickets(pi, root, {
        ...allOff,
        lint: true,
        typecheck: true,
        tests: true,
        knip: true,
        jscpd: true,
      });
      expect(warnings).toEqual([]);
      expect(tickets.map((t) => t.id)).toEqual(["LT-01", "TT-02", "CPD-03"]);
      expect(pi.execCalls).toHaveLength(1);
      expect(pi.execCalls[0]?.command).toBe("giwt");
      expect(pi.execCalls[0]?.args).toContain("--json");
    } finally {
      restore();
    }
  });

  test("garbage doctor output falls back to direct runners", async () => {
    const { restore } = withFakeGiwtBin();
    try {
      const pi = new FakePi();
      pi.scripted.push({ stdout: "not json" });
      pi.scripted.push({
        stdout: "src/b.ts:1:1 lint/style/useConst ━━━\n\n  ! Use const.\n",
      });
      const root = tempDir("fw-doctorfb-");
      writeFileSync(join(root, "biome.json"), "{}\n");
      const { tickets } = await fetchToolTickets(pi, root, { ...allOff, lint: true });
      expect(tickets.map((t) => t.id)).toEqual(["LT-01"]);
      expect(pi.execCalls[0]?.command).toBe("giwt");
    } finally {
      restore();
    }
  });
});

describe("fetchTickets parallelism + tool-cluster budget", () => {
  const allOff = {
    receipt: false,
    plan: false,
    gh: false,
    gitIssue: false,
    jira: false,
    glab: false,
    trackerCli: false,
    giwtLedger: false,
    giwtRuns: false,
    todo: false,
    merges: false,
    lint: false,
    typecheck: false,
    tests: false,
    knip: false,
    jscpd: false,
  };

  test("independent async sources start concurrently and resolve out of order", async () => {
    const events: string[] = [];
    const deferreds: Array<(v: { stdout?: string }) => void> = [];
    const pi = {
      async exec(command: string): Promise<{ stdout?: string }> {
        events.push(`start:${command}`);
        return new Promise((resolve) => deferreds.push(resolve));
      },
    };
    // Resource contract: no fs fixtures, no real subprocesses — pi stubs exec;
    // tempDir is unique per test.
    const pending = fetchTickets(pi as never, tempDir("fw-par-"), {
      ...allOff,
      gh: true,
      gitIssue: true,
    });
    // Both subprocesses were started before either resolved — the historical
    // sequential impl cannot pass this: it resolves gh before starting git-issue.
    expect(events).toEqual(["start:gh", "start:git-issue"]);
    deferreds[1]?.({ stdout: "" }); // git-issue resolves first, unparseable
    deferreds[0]?.({ stdout: JSON.stringify([{ number: 12, title: "t", labels: [], url: "" }]) });
    const { tickets, warnings } = await pending;
    expect(tickets.map((t) => t.id)).toEqual(["#12"]);
    expect(warnings.some((w) => w.includes("git-issue ls returned no parseable items"))).toBe(true);
  });

  test("git-issue slot execs `git-issue ls` and parses the short format", async () => {
    // Regression pin: the git-issue dispatcher (v1.3.3) has no `list`
    // subcommand — `git-issue list` exits 1 before any store access, so the
    // source silently degraded to a warning on every roster run.
    const pi = new FakePi();
    pi.scripted.push({ stdout: "0674395 [open] TASK-foo: foo\n" });
    const { tickets, warnings } = await fetchTickets(pi, tempDir("fw-gils-"), {
      ...allOff,
      gitIssue: true,
    });
    expect(pi.execCalls[0]?.command).toBe("git-issue");
    expect(pi.execCalls[0]?.args).toEqual(["ls", "--state=open"]);
    expect(tickets.map((t) => t.id)).toEqual(["GI-0674395"]);
    expect(warnings).toEqual([]);
  });

  test("doctor timeout consumes the budget and skips the direct fallback", async () => {
    // Fake giwt on PATH (satisfies giwtOnPath) — never actually executed:
    // pi stubs exec and simulates the killed-doctor wait.
    const bin = tempDir("fw-budgetbin-");
    writeFileSync(join(bin, "giwt"), "#!/bin/sh\nsleep 5\n");
    const saved = process.env.PATH ?? "";
    process.env.PATH = `${bin}:${saved}`;
    try {
      const pi = {
        async exec(): Promise<{ stdout?: string }> {
          await Bun.sleep(200); // outlives the injected 40ms budget
          return { stdout: "" };
        },
      };
      const t0 = Date.now();
      const res = await fetchToolTickets(
        pi as never,
        tempDir("fw-budget-"),
        { ...allOff, lint: true },
        { budgetMs: 40 },
      );
      expect(res.tickets).toEqual([]);
      expect(res.warnings[0]).toContain("cluster budget");
      // Returned after the stub wait, not after any real tool budget.
      expect(Date.now() - t0).toBeLessThan(1999);
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe("buildTierPriorityMap (backlog tier placement → priority)", () => {
  // Resource contract (parallel-safe): each test owns a private tempDir()
  // fixture removed by the shared afterEach; no fixed paths, no shared
  // state, no ordering dependence.

  function writeTier(dir: string, name: string, body: string): void {
    writeFileSync(join(dir, ".plan", "backlog", name), body);
  }

  function ticket(dir: string, name: string, body = "# T\n"): void {
    mkdirSync(join(dir, ".plan", "tickets"), { recursive: true });
    writeFileSync(join(dir, ".plan", "tickets", name), body);
  }

  test("headings scope tier; sub-tiers and P1.5 round to the integer part", () => {
    const dir = tempDir("fw-tier-sub-");
    mkdirSync(join(dir, ".plan", "backlog"), { recursive: true });
    writeTier(
      dir,
      "priority-p0-p2.md",
      [
        "## P0 — Critical Path",
        "`TASK-zero-a.md` — blocker",
        "",
        "## P1.5 — Accessibility",
        "`TASK-one-b.md`",
        "",
        "### P2-A details — VN mode",
        "`TASK-two-c.md`",
      ].join("\n"),
    );
    const map = buildTierPriorityMap(join(dir, ".plan", "backlog"));
    expect(map).toEqual({ "TASK-zero-a": "P0", "TASK-one-b": "P1", "TASK-two-c": "P2" });
  });

  test("first tier-file mention wins over a later cross-reference", () => {
    const dir = tempDir("fw-tier-first-");
    mkdirSync(join(dir, ".plan", "backlog"), { recursive: true });
    writeTier(dir, "priority-p0-p2.md", "## P0 — Critical\n`TASK-promoted.md`");
    writeTier(
      dir,
      "priority-p3-p5.md",
      "#### P0-P2 visibility\n`TASK-promoted.md`\n## P3 — Core\n`TASK-plain.md`",
    );
    const map = buildTierPriorityMap(join(dir, ".plan", "backlog"));
    expect(map["TASK-promoted"]).toBe("P0");
    expect(map["TASK-plain"]).toBe("P3");
  });

  test("missing or empty backlog dir yields an empty map (never throws)", () => {
    expect(buildTierPriorityMap(tempDir("fw-tier-none-"))).toEqual({});
    const dir = tempDir("fw-tier-empty-");
    mkdirSync(join(dir, ".plan", "backlog"), { recursive: true });
    // priority.md (the index) is deliberately not a tier file.
    writeFileSync(join(dir, ".plan", "backlog", "priority.md"), "## P0 — prose only");
    expect(buildTierPriorityMap(join(dir, ".plan", "backlog"))).toEqual({});
  });

  test("planTickets priority chain: label > tier placement > default", () => {
    const dir = tempDir("fw-tier-chain-");
    mkdirSync(join(dir, ".plan", "backlog"), { recursive: true });
    writeTier(dir, "priority-p0-p2.md", "## P0 — Critical\n`TASK-in-tier.md`\n`TASK-labeled.md`");
    // Labeled ticket also sits in a tier: the explicit label wins.
    ticket(dir, "TASK-labeled.md", "# L\n**Tags:** p5\n");
    ticket(dir, "TASK-in-tier.md");
    ticket(dir, "TASK-nowhere.md");
    const byId: Record<string, WorkTicket | undefined> = {};
    for (const t of planTickets(dir)) byId[t.id] = t;
    expect(byId["TASK-labeled"]?.priority).toBe("P5");
    expect(byId["TASK-in-tier"]?.priority).toBe("P0");
    expect(byId["TASK-nowhere"]?.priority).toBe("P3");
  });
});
