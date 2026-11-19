// size-allow: 280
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

/** Flags that consume a value via requireValue/parseCount/parseSkills. */
const VALUE_FLAG_TOKENS: Record<string, true> = {
  "-m": true,
  "-d": true,
  "--message": true,
  "--directive": true,
  "-j": true,
  "--jobs": true,
  "-a": true,
  "--agents": true,
  "--good": true,
  "--fast": true,
  "-g": true,
  "--gates": true,
};

/** Mode/value flags beyond the value-flag group. */
const MODE_FLAG_TOKENS: Record<string, true> = {
  "--strict": true,
  "--shallow": true,
  "--deep": true,
  "-s": true,
  "--skills": true,
  "--base": true,
};

/** Repeatable/accumulating flags. */
const LIST_FLAG_TOKENS: Record<string, true> = {
  "--tickets": true,
  "--follow": true,
  "--careful": true,
  "--docs": true,
};

/** Mutable parser state threaded through the per-flag appliers. */
interface TaskParseState {
  flags: ParsedTask;
  sawDirectiveFlag: boolean;
  sawShallow: boolean;
  sawDeep: boolean;
  positionals: string[];
}

/** Value-taking flags: directive text, counts, gate csv. */
function applyValueFlag(
  st: TaskParseState,
  token: string,
  nextValue: () => string | undefined,
): void {
  switch (token) {
    case "-m":
    case "-d":
    case "--message":
    case "--directive":
      st.sawDirectiveFlag = true;
      st.flags.directive = requireValue(token, nextValue());
      return;
    case "-j":
    case "--jobs":
      st.flags.jobs = parseCount(token, nextValue(), 0);
      return;
    case "-a":
    case "--agents":
      st.flags.agents = parseCount(token, nextValue(), -1);
      return;
    case "--good":
      st.flags.good = parseCount(token, nextValue(), 0);
      return;
    case "--fast":
      st.flags.fast = parseCount(token, nextValue(), 0);
      return;
    case "-g":
    case "--gates":
      st.flags.gates = requireValue(token, nextValue());
      return;
  }
}

/** Depth/strictness/skills/base flags. */
function applyModeFlag(
  st: TaskParseState,
  token: string,
  nextValue: () => string | undefined,
): void {
  switch (token) {
    case "--strict":
      st.flags.strict = true;
      return;
    case "--shallow":
      st.sawShallow = true;
      st.flags.depth = "shallow";
      return;
    case "--deep":
      st.sawDeep = true;
      st.flags.depth = "deep";
      return;
    case "-s":
    case "--skills":
      st.flags.skills = parseSkills(token, nextValue());
      return;
    case "--base":
      st.flags.base = requireValue(token, nextValue());
      return;
  }
}

/** Bare `-w`/`--worktree` vs `--worktree <branch|->`; dash tokens stay flags. */
function applyWorktreeFlag(
  st: TaskParseState,
  cursor: { i: number },
  nextValue: () => string | undefined,
  inline: string | undefined,
): void {
  const v = nextValue();
  if (v === undefined || v === "" || (v.startsWith("-") && inline === undefined)) {
    st.flags.worktree = true;
    if (v !== undefined && v !== "") cursor.i--; // dash token belongs to the next flag
  } else {
    st.flags.worktree = v;
  }
}

/** Accumulating flags: tickets (comma-split), follow, careful, docs. */
function applyListFlag(
  st: TaskParseState,
  token: string,
  nextValue: () => string | undefined,
): void {
  switch (token) {
    case "--tickets": {
      const v = nextValue();
      if (v !== undefined) {
        st.flags.tickets.push(
          ...v
            .split(",")
            .map((t) => t.trim())
            .filter((t) => t.length > 0),
        );
      }
      return;
    }
    case "--follow": {
      const v = nextValue();
      if (v !== undefined) st.flags.follow.push(v);
      return;
    }
    case "--careful": {
      const v = nextValue();
      if (v !== undefined) st.flags.careful.push(v);
      return;
    }
    case "--docs": {
      const v = nextValue();
      if (v !== undefined) st.flags.docs.push(v);
      return;
    }
  }
}

/** Consume one argv token: split `--flag=value`, route to the right applier. */
function applyToken(st: TaskParseState, args: string[], start: number, raw: string): number {
  const cursor = { i: start };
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
    st.positionals.push(raw);
    return cursor.i;
  }
  // Value of the current flag: the `=` form, else the next argv token.
  // Required-value flags error on a missing value (requireValue /
  // parseCount / parseSkills); repeatable text flags keep the
  // ticket/parse.ts ignore-missing parity. -w value is optional: an
  // absent, empty, or dash-leading next token leaves the bare form.
  const nextValue = (): string | undefined => {
    if (inline !== undefined) return inline;
    const v = args[cursor.i + 1];
    if (v !== undefined) cursor.i++;
    return v;
  };
  if (VALUE_FLAG_TOKENS[token] === true) applyValueFlag(st, token, nextValue);
  else if (MODE_FLAG_TOKENS[token] === true) applyModeFlag(st, token, nextValue);
  else if (token === "-w" || token === "--worktree")
    applyWorktreeFlag(st, cursor, nextValue, inline);
  else if (LIST_FLAG_TOKENS[token] === true) applyListFlag(st, token, nextValue);
  return cursor.i;
}

/** Cross-flag consistency checks and positional assignment, in order. */
function finalizeTaskFlags(st: TaskParseState): void {
  if (st.positionals.length > 0 && st.sawDirectiveFlag) {
    throw new TaskArgError("task text is given both positionally and via -m/--message");
  }
  if (st.positionals.length > 0) st.flags.directive = st.positionals.join(" ");
  if (st.sawShallow && st.sawDeep) {
    throw new TaskArgError("--shallow and --deep are mutually exclusive");
  }
  if (st.flags.strict && st.flags.gates !== undefined) {
    throw new TaskArgError("--strict and -g/--gates are mutually exclusive");
  }
  if ((st.flags.good !== undefined || st.flags.fast !== undefined) && st.flags.agents === 0) {
    throw new TaskArgError("--good/--fast conflict with -a 0 (no subagents)");
  }
}

export function parseTaskArgs(args: string[]): ParsedTask {
  const st: TaskParseState = {
    flags: {
      directive: "",
      strict: false,
      tickets: [],
      follow: [],
      careful: [],
      docs: [],
    },
    sawDirectiveFlag: false,
    sawShallow: false,
    sawDeep: false,
    positionals: [],
  };
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    if (raw === undefined) break;
    if (raw === "--") {
      st.positionals.push(...args.slice(i + 1));
      break;
    }
    i = applyToken(st, args, i, raw);
  }
  finalizeTaskFlags(st);
  return st.flags;
}
