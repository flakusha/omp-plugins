/**
 * Tests for the `/task` slash command: pure parser coverage (aliases,
 * conflicts, enum/limit validation, slug derivation) and handler behavior
 * against a FakePi (usage errors notify, happy path sends the built
 * prompt with the user directive last).
 *
 * Resource contract (parallel-safe): pure functions, in-memory fakes, and
 * per-test mkdtemp roster dirs torn down in afterEach — no ports, no
 * shared state.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import { buildTaskPrompt, registerTask, TASK_USAGE } from "../commands/task";
import { FLAG_HINTS } from "../commands/task/flags";
import { isGateCsv, parseTaskArgs, TaskArgError, taskSlug } from "../commands/task/parse";

type CommandHandler = (args: string, ctx: ExtensionCommandContext) => Promise<void>;

class FakePi {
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
  sentUserMessages: string[] = [];
  execImpl?: (
    file: string,
    args: string[],
  ) => Promise<{ stdout: string; stderr: string; exitCode?: number }>;

  async exec(
    file: string,
    args: string[],
    _options?: { timeout?: number },
  ): Promise<{ stdout: string; stderr: string; exitCode?: number }> {
    if (this.execImpl) return this.execImpl(file, args);
    throw new Error(`giwt unavailable (no exec stub for ${file})`);
  }

  registerCommand(
    name: string,
    opts: {
      description?: string;
      getArgumentCompletions?: (arg: string) => Array<{ value: string; label: string }>;
      handler: CommandHandler;
    },
  ): void {
    this.commands.set(name, opts);
  }

  async sendUserMessage(content: string): Promise<void> {
    this.sentUserMessages.push(content);
  }
}

function makeCtx(notified: Array<[string, string | undefined]> = []): ExtensionCommandContext {
  return {
    ui: { notify: (message: string, level?: string) => notified.push([message, level]) },
  } as unknown as ExtensionCommandContext;
}

function taskHandler(pi: FakePi): CommandHandler {
  const handler = pi.commands.get("task")?.handler;
  if (!handler) throw new Error("/task not registered");
  return handler;
}

function emptyFlags(): Parameters<typeof buildTaskPrompt>[0] {
  return { directive: "", strict: false, tickets: [], follow: [], careful: [], docs: [] };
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

describe("parseTaskArgs", () => {
  it("accepts every -m/-d/--message/--directive alias and positional text", () => {
    for (const alias of ["-m", "-d", "--message", "--directive"]) {
      expect(parseTaskArgs([alias, "fix the bug"]).directive).toBe("fix the bug");
    }
    expect(parseTaskArgs(["fix", "login", "race"]).directive).toBe("fix login race");
  });

  it("splits --flag=value inline forms", () => {
    const flags = parseTaskArgs(["--jobs=3", "--agents=-1", "--skills=min"]);
    expect(flags.jobs).toBe(3);
    expect(flags.agents).toBe(-1);
    expect(flags.skills).toBe("min");
  });

  it("rejects conflicting flags", () => {
    expect(() => parseTaskArgs(["text", "-m", "msg"])).toThrow(TaskArgError);
    expect(() => parseTaskArgs(["--shallow", "--deep"])).toThrow(TaskArgError);
    expect(() => parseTaskArgs(["--strict", "-g", "lint"])).toThrow(TaskArgError);
    expect(() => parseTaskArgs(["-a", "0", "--good", "2"])).toThrow(TaskArgError);
    expect(() => parseTaskArgs(["--bogus"])).toThrow(/unknown flag/);
    expect(() => parseTaskArgs(["-m"])).toThrow(/missing value/);
    expect(() => parseTaskArgs(["-j", "-1"])).toThrow(TaskArgError);
    expect(() => parseTaskArgs(["-a", "-2"])).toThrow(TaskArgError);
    expect(() => parseTaskArgs(["-s", "bogus"])).toThrow(TaskArgError);
  });

  it("treats bare -w as slug-derivation, named/-empty forms explicitly", () => {
    expect(parseTaskArgs(["-w"]).worktree).toBe(true);
    expect(parseTaskArgs(["--worktree="]).worktree).toBe(true);
    expect(parseTaskArgs(["--worktree", "fix-login"]).worktree).toBe("fix-login");
    expect(parseTaskArgs(["-w", "--deep"]).worktree).toBe(true);
    expect(parseTaskArgs(["-w", "--deep"]).depth).toBe("deep");
  });

  it("collects repeatable lines, splits ticket csvs, classifies gates", () => {
    const flags = parseTaskArgs([
      "--follow",
      "repo conventions",
      "--careful",
      "lock ordering",
      "--docs",
      "AGENTS.md",
      "--tickets",
      "BUG-1, FEAT-2",
      "-g",
      "lint,format",
    ]);
    expect(flags.follow).toEqual(["repo conventions"]);
    expect(flags.careful).toEqual(["lock ordering"]);
    expect(flags.docs).toEqual(["AGENTS.md"]);
    expect(flags.tickets).toEqual(["BUG-1", "FEAT-2"]);
    expect(flags.gates).toBe("lint,format");
    expect(isGateCsv("lint,format")).toBe(true);
    expect(isGateCsv("only check related gates on finalization")).toBe(false);
  });

  it("derives kebab slugs capped at 40 chars", () => {
    expect(taskSlug("Fix the Login Race! (v2)")).toBe("fix-the-login-race-v2");
    expect(taskSlug("!!!")).toBe("");
    expect(taskSlug("x".repeat(80)).length).toBe(40);
  });

  it("treats everything after -- as positional task text", () => {
    expect(parseTaskArgs(["--", "-w", "not-a-flag"]).directive).toBe("-w not-a-flag");
  });
});

describe("buildTaskPrompt", () => {
  it("renders guidance sections with the directive last", () => {
    const flags = {
      ...emptyFlags(),
      agents: 3,
      depth: "deep" as const,
      follow: ["existing handler style"],
      careful: ["lock ordering"],
      docs: ["AGENTS.md"],
    };
    const out = buildTaskPrompt(flags, "add retry logic");
    expect(out).toContain("# Task");
    expect(out).toContain("- Subagents: prefer up to 3");
    expect(out).toContain("- Research: study repository state first");
    expect(out).toContain("do not read additional skills");
    expect(out).toContain("- Gates: on finalization run the gates related");
    expect(out).toContain("- Follow patterns: existing handler style");
    expect(out).toContain("- Be careful about: lock ordering");
    expect(out).toContain("- Check repo docs: AGENTS.md");
    expect(out).toContain("giwt finalize <branch>` from the repo root");
    expect(out).toContain("## Directive (user - authoritative)");
    expect(out.trimEnd().endsWith("add retry logic")).toBe(true);
  });

  it("covers every guidance branch mode", () => {
    const cases: Array<[string, Parameters<typeof buildTaskPrompt>[0]]> = [
      ["a0", { ...emptyFlags(), agents: 0 }],
      ["amax", { ...emptyFlags(), agents: -1 }],
      ["asplit", { ...emptyFlags(), good: 2, fast: 3 }],
      ["gnone", { ...emptyFlags(), gates: "none" }],
      ["gprose", { ...emptyFlags(), gates: "only check related gates on finalization" }],
      ["gstrict", { ...emptyFlags(), strict: true }],
      ["smin", { ...emptyFlags(), skills: "min" as const }],
      ["smax", { ...emptyFlags(), skills: "max" as const }],
      ["sreasonable", { ...emptyFlags(), skills: "reasonable" as const }],
      ["shallow", { ...emptyFlags(), depth: "shallow" as const }],
      ["gcsv", { ...emptyFlags(), gates: "lint,format" }],
      [
        "wtfull",
        { ...emptyFlags(), worktree: "named-wt", base: "main", tickets: ["BUG-1", "FEAT-2"] },
      ],
    ];
    const outs = cases.map(([name, flags]) => [name, buildTaskPrompt(flags, "t")] as const);
    const get = (name: string): string => outs.find(([n]) => n === name)?.[1] ?? "";
    expect(get("a0")).toContain("do not use any subagents");
    expect(get("amax")).toContain("as many as possible until the rate limit");
    expect(get("asplit")).toContain("2 good (complex), 3 fast (mechanical)");
    expect(get("gnone")).toContain("do not skip any gates");
    expect(get("gprose")).toContain("- Gates: only check related gates on finalization");
    expect(get("gstrict")).toContain("full gate suite");
    expect(get("smin")).toContain("avoid advertised/suggested skills");
    expect(get("smax")).toContain("read the relevant project docs and advertised skills");
    expect(get("sreasonable")).toContain("directly relevant to this task");
    expect(get("shallow")).toContain("jump straight in");
    expect(get("gcsv")).toContain("--skip-gates lint,format");
    expect(get("wtfull")).toContain("giwt new named-wt main");
    expect(get("wtfull")).toContain("BUG-1, FEAT-2");
  });

  it("suppresses finalization for -j 0 and names --jobs otherwise", () => {
    const noFinalize = buildTaskPrompt({ ...emptyFlags(), jobs: 0 }, "t");
    expect(noFinalize).toContain("Do not finalize changes");
    expect(noFinalize).not.toContain("giwt finalize <branch>` from the repo root");
    const withJobs = buildTaskPrompt({ ...emptyFlags(), jobs: 4 }, "t");
    expect(withJobs).toContain("--jobs 4");
  });
});

describe("/task handler", () => {
  it("sends the built prompt on the happy path", async () => {
    const pi = new FakePi();
    registerTask(pi as unknown as ExtensionAPI);
    await taskHandler(pi)("add retry logic -a 3 --deep", makeCtx());
    expect(pi.sentUserMessages.length).toBe(1);
    expect(pi.sentUserMessages[0]).toContain("prefer up to 3");
    expect((pi.sentUserMessages[0] ?? "").trimEnd().endsWith("add retry logic")).toBe(true);
  });

  it("notifies usage on parse errors and missing task text", async () => {
    const pi = new FakePi();
    registerTask(pi as unknown as ExtensionAPI);
    const handler = taskHandler(pi);
    const notified: Array<[string, string | undefined]> = [];
    await handler("--bogus", makeCtx(notified));
    await handler("", makeCtx(notified));
    expect(notified.length).toBe(2);
    expect(notified.every(([msg, level]) => level === "error" && msg.includes(TASK_USAGE))).toBe(
      true,
    );
    expect(pi.sentUserMessages.length).toBe(0);
  });
});

describe("/task pre-select dialog", () => {
  const RECEIPT = `[[job]]\nT-01 = "ship the widget"\nstate = "in progress"\n`;

  function dialogCtx(
    root: string,
    notified: Array<[string, string | undefined]>,
    result: Promise<unknown> | unknown,
  ): ExtensionCommandContext {
    return {
      cwd: root,
      ui: {
        notify: (message: string, level?: string) => notified.push([message, level]),
        askDialog: () => Promise.resolve(result) as never,
      },
    } as unknown as ExtensionCommandContext;
  }

  function scaffoldReceipt(root: string): void {
    mkdirSync(join(root, ".omp"), { recursive: true });
    writeFileSync(join(root, ".omp", "receipt.toml"), RECEIPT);
  }

  it("offers roster options and dispatches the selected items with env info", async () => {
    const root = tempDir("giwt-task-dialog-");
    scaffoldReceipt(root);
    const pi = new FakePi();
    registerTask(pi as unknown as ExtensionAPI);
    const handler = taskHandler(pi);
    const notified: Array<[string, string | undefined]> = [];
    const dialogResult = {
      kind: "select",
      results: [{ selectedOptions: ["T-01 — ship the widget"] }],
    };
    await handler("-a 2 --deep", dialogCtx(root, notified, dialogResult));
    const sent = pi.sentUserMessages[0] ?? "";
    expect(sent).toContain("Take on the selected work items:");
    expect(sent).toContain("T-01 — ship the widget (receipt)");
    expect(sent).toContain("Detected environment: repo root");
    expect(sent).toContain("prefer up to 2");
    expect(sent.trimEnd().endsWith("ship the widget (receipt)")).toBe(true);
    expect(notified.length).toBe(0);
  });

  it("reports cancellation, chat, and empty selection without dispatching", async () => {
    const root = tempDir("giwt-task-dialog-");
    scaffoldReceipt(root);
    const pi = new FakePi();
    registerTask(pi as unknown as ExtensionAPI);
    const handler = taskHandler(pi);
    const notified: Array<[string, string | undefined]> = [];
    await handler("", dialogCtx(root, notified, undefined));
    await handler("", dialogCtx(root, notified, { kind: "chat" }));
    await handler("", dialogCtx(root, notified, { kind: "select", results: [] }));
    expect(notified.map(([, level]) => level).every((level) => level === "info")).toBe(true);
    expect(pi.sentUserMessages.length).toBe(0);
  });

  it("prefers the giwt roster when giwt answers", async () => {
    const root = tempDir("giwt-task-dialog-");
    scaffoldReceipt(root);
    const pi = new FakePi();
    pi.execImpl = () =>
      Promise.resolve({
        stdout: JSON.stringify([
          { id: "G-1", title: "giwt first", source: "plan" },
          { id: "G-2", title: "giwt second", source: "plan" },
        ]),
        stderr: "",
        exitCode: 0,
      });
    registerTask(pi as unknown as ExtensionAPI);
    const handler = taskHandler(pi);
    const notified: Array<[string, string | undefined]> = [];
    let seenLabels: string[] = [];
    const ctx = {
      cwd: root,
      ui: {
        notify: (message: string, level?: string) => notified.push([message, level]),
        askDialog: (questions: Array<{ options: Array<{ label: string }> }>) => {
          seenLabels = questions[0]?.options.map((o) => o.label) ?? [];
          return Promise.resolve({
            kind: "select",
            results: [{ selectedOptions: ["G-1 — giwt first"] }],
          });
        },
      },
    } as unknown as ExtensionCommandContext;
    await handler("", ctx);
    expect(seenLabels).toEqual(["G-1 — giwt first", "G-2 — giwt second"]);
    const sent = pi.sentUserMessages[0] ?? "";
    expect(sent).toContain("G-1 — giwt first (plan)");
    expect(sent).not.toContain("T-01");
  });

  it("falls back to the local roster when giwt fails", async () => {
    const root = tempDir("giwt-task-dialog-");
    scaffoldReceipt(root);
    const pi = new FakePi();
    pi.execImpl = () => Promise.reject(new Error("giwt unavailable"));
    registerTask(pi as unknown as ExtensionAPI);
    const handler = taskHandler(pi);
    const notified: Array<[string, string | undefined]> = [];
    const dialogResult = {
      kind: "select",
      results: [{ selectedOptions: ["T-01 — ship the widget"] }],
    };
    await handler("", dialogCtx(root, notified, dialogResult));
    const sent = pi.sentUserMessages[0] ?? "";
    expect(sent).toContain("T-01 — ship the widget (receipt)");
  });

  it("falls back to usage when no roster and no dialog-capable UI", async () => {
    const pi = new FakePi();
    registerTask(pi as unknown as ExtensionAPI);
    const handler = taskHandler(pi);
    const notified: Array<[string, string | undefined]> = [];
    await handler("", makeCtx(notified));
    expect(notified[0]?.[1]).toBe("error");
    expect(pi.sentUserMessages.length).toBe(0);
  });
});

describe("/task argument completions", () => {
  function taskCompletionsFn(): (
    arg: string,
  ) => Array<{ value: string; label: string; description?: string }> {
    const pi = new FakePi();
    registerTask(pi as unknown as ExtensionAPI);
    const completions = pi.commands.get("task")?.getArgumentCompletions;
    if (!completions) throw new Error("/task registered without getArgumentCompletions");
    return completions;
  }

  it("is registered and previews the flag vocabulary on an empty prefix", () => {
    const labels = taskCompletionsFn()("").map((item) => item.label);
    expect(labels).toEqual(
      expect.arrayContaining(["-j", "-a", "--good", "--fast", "--skills", "--worktree"]),
    );
  });

  it("filters suggestions by the partially typed token", () => {
    expect(taskCompletionsFn()("--jo").map((i) => i.label)).toEqual(["--jobs"]);
    expect(taskCompletionsFn()("-s").map((i) => i.label)).toEqual(["-s"]);
    expect(taskCompletionsFn()("--s").map((i) => i.label)).toEqual([
      "--strict",
      "--shallow",
      "--skills",
    ]);
  });

  it("completes enumerable flag values inline", () => {
    expect(taskCompletionsFn()("-s ").map((i) => i.label)).toEqual(["min", "max", "reasonable"]);
    expect(taskCompletionsFn()("-g ").map((i) => i.label)).toEqual(["all", "none"]);
    expect(taskCompletionsFn()("-g n").map((i) => i.label)).toEqual(["none"]);
  });

  it("completes enumerable values in --flag=value inline form", () => {
    expect(taskCompletionsFn()("--skills=").map((i) => i.label)).toEqual([
      "--skills=min",
      "--skills=max",
      "--skills=reasonable",
    ]);
    expect(taskCompletionsFn()("--skills=m").map((i) => i.label)).toEqual([
      "--skills=min",
      "--skills=max",
    ]);
    expect(taskCompletionsFn()("--gates=n").map((i) => i.label)).toEqual(["--gates=none"]);
    // A space after `--flag=` completes the token: the parser rejects a
    // split value there, so nothing sensible is suggestible.
    expect(taskCompletionsFn()("--skills= ")).toEqual([]);
  });

  it("stays silent in non-enumerable --flag=value inline form", () => {
    expect(taskCompletionsFn()("--jobs=3")).toEqual([]);
    expect(taskCompletionsFn()("--base=ma")).toEqual([]);
  });

  it("stays silent in free-text, numeric, and terminated regions", () => {
    expect(taskCompletionsFn()("-j ")).toEqual([]);
    expect(taskCompletionsFn()("--base ")).toEqual([]);
    expect(taskCompletionsFn()("fix the login race ")).toEqual([]);
    expect(taskCompletionsFn()("-m ship it ")).toEqual([]);
    expect(taskCompletionsFn()("fix -- ")).toEqual([]);
    expect(taskCompletionsFn()("--bogus ")).toEqual([]);
  });

  it("adapts items to the TUI contract: value replaces the argument region", () => {
    const items = taskCompletionsFn()("--go");
    expect(items).toEqual([
      {
        value: "--good ",
        label: "--good",
        description: "<n> good-subagent count (complex work; conflicts -a 0)",
      },
    ]);
    const afterFlag = taskCompletionsFn()("-w feat-x --s");
    expect(afterFlag.map((i) => i.value)).toEqual([
      "-w feat-x --strict ",
      "-w feat-x --shallow ",
      "-w feat-x --skills ",
    ]);
  });

  it("previews the input shape per flag (FLAG_HINTS coverage)", () => {
    const fn = taskCompletionsFn();
    // Every suggested flag carries its `--flag [input shape]` description.
    for (const item of fn("")) {
      expect(item.description).toBeDefined();
    }
    const byLabel = new Map(fn("").map((i) => [i.label, i.description]));
    expect(byLabel.get("-j")).toContain("<n>");
    expect(byLabel.get("--tickets")).toContain("<csv>");
    expect(byLabel.get("--skills")).toContain("<min|max|reasonable>");
    expect(byLabel.get("--strict")).toContain("[flag]");
    expect(byLabel.get("-w")).toContain("[=name]");
    // FLAG_HINTS covers the whole FLAG_TOKENS vocabulary (no bare flags).
    expect(fn("").length).toBe(Object.keys(FLAG_HINTS).length);
  });
});
