/**
 * `/task` argument model and parsing: the ParsedTask shape and the pure
 * argv → ParsedTask parser. One left-to-right scan; known flags are
 * consumed wherever they appear, `--flag=value` is split locally, `--`
 * ends flag parsing, and the remaining tokens are the positional task
 * text (joined with spaces). Unknown dash tokens are usage errors —
 * slash-command args come from a human, so a typo'd flag must not
 * silently become task text. Flag vocabulary and validators live in
 * ./flags; this module re-exports the public surface.
 */

import type { SkillsMode } from "./flags";
import { FLAG_TOKENS, parseCount, parseSkills, requireValue, TaskArgError } from "./flags";

export type TaskDepth = "shallow" | "deep";

export interface ParsedTask {
  /** Task text from positionals or -m/-d/--message/--directive. */
  directive: string;
  /** Finalization job fanout; 0 = do not finalize. Undefined = default. */
  jobs?: number;
  /** Subagent budget: 0 none, -1 unbounded, N cap. Undefined = omit. */
  agents?: number;
  good?: number;
  fast?: number;
  /** -g value: "all", "none", a gate csv, or freeform prose. */
  gates?: string;
  /** Run the full gate suite (conflicts with -g). */
  strict: boolean;
  depth?: TaskDepth;
  skills?: SkillsMode;
  /** true = derive branch slug from the directive; string = explicit. */
  worktree?: string | true;
  base?: string;
  tickets: string[];
  follow: string[];
  careful: string[];
  docs: string[];
}

export type { SkillsMode } from "./flags";
export { isGateCsv, TaskArgError, taskSlug } from "./flags";

export function parseTaskArgs(args: string[]): ParsedTask {
  const flags: ParsedTask = {
    directive: "",
    strict: false,
    tickets: [],
    follow: [],
    careful: [],
    docs: [],
  };
  let sawDirectiveFlag = false;
  let sawShallow = false;
  let sawDeep = false;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    if (raw === undefined) break;
    if (raw === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    let token = raw;
    let inline: string | undefined;
    const eq = raw.indexOf("=");
    if (eq > 0 && FLAG_TOKENS[raw.slice(0, eq)] === true) {
      token = raw.slice(0, eq);
      inline = raw.slice(eq + 1);
    }
    if (FLAG_TOKENS[token] !== true) {
      if (raw.startsWith("-") && raw !== "-") {
        throw new TaskArgError(`unknown flag '${raw}'`);
      }
      positionals.push(raw);
      continue;
    }
    // Value of the current flag: the `=` form, else the next argv token.
    // Required-value flags error on a missing value (requireValue /
    // parseCount / parseSkills); repeatable text flags keep the
    // ticket/parse.ts ignore-missing parity. -w value is optional: an
    // absent, empty, or dash-leading next token leaves the bare form.
    const nextValue = (): string | undefined => {
      if (inline !== undefined) return inline;
      const v = args[i + 1];
      if (v !== undefined) i++;
      return v;
    };
    switch (token) {
      case "-m":
      case "-d":
      case "--message":
      case "--directive": {
        sawDirectiveFlag = true;
        flags.directive = requireValue(token, nextValue());
        break;
      }
      case "-j":
      case "--jobs":
        flags.jobs = parseCount(token, nextValue(), 0);
        break;
      case "-a":
      case "--agents":
        flags.agents = parseCount(token, nextValue(), -1);
        break;
      case "--good":
        flags.good = parseCount(token, nextValue(), 0);
        break;
      case "--fast":
        flags.fast = parseCount(token, nextValue(), 0);
        break;
      case "-g":
      case "--gates":
        flags.gates = requireValue(token, nextValue());
        break;
      case "--strict":
        flags.strict = true;
        break;
      case "--shallow":
        sawShallow = true;
        flags.depth = "shallow";
        break;
      case "--deep":
        sawDeep = true;
        flags.depth = "deep";
        break;
      case "-s":
      case "--skills":
        flags.skills = parseSkills(token, nextValue());
        break;
      case "-w":
      case "--worktree": {
        const v = nextValue();
        if (v === undefined || v === "" || (v.startsWith("-") && inline === undefined)) {
          flags.worktree = true;
          if (v !== undefined && v !== "") i--; // dash token belongs to the next flag
        } else {
          flags.worktree = v;
        }
        break;
      }
      case "--base":
        flags.base = requireValue(token, nextValue());
        break;
      case "--tickets": {
        const v = nextValue();
        if (v !== undefined) {
          flags.tickets.push(
            ...v
              .split(",")
              .map((t) => t.trim())
              .filter((t) => t.length > 0),
          );
        }
        break;
      }
      case "--follow": {
        const v = nextValue();
        if (v !== undefined) flags.follow.push(v);
        break;
      }
      case "--careful": {
        const v = nextValue();
        if (v !== undefined) flags.careful.push(v);
        break;
      }
      case "--docs": {
        const v = nextValue();
        if (v !== undefined) flags.docs.push(v);
        break;
      }
    }
  }
  if (positionals.length > 0 && sawDirectiveFlag) {
    throw new TaskArgError("task text is given both positionally and via -m/--message");
  }
  if (positionals.length > 0) flags.directive = positionals.join(" ");
  if (sawShallow && sawDeep) {
    throw new TaskArgError("--shallow and --deep are mutually exclusive");
  }
  if (flags.strict && flags.gates !== undefined) {
    throw new TaskArgError("--strict and -g/--gates are mutually exclusive");
  }
  if ((flags.good !== undefined || flags.fast !== undefined) && flags.agents === 0) {
    throw new TaskArgError("--good/--fast conflict with -a 0 (no subagents)");
  }
  return flags;
}
