// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

// git → giwt reroute (pre-hook): rewrite exact-argv `git` worktree/merge/rebase/
// commit shapes to their `giwt` equivalents so giwt (ledger, finalize gates, GPG
// signing, pinned credentials, Co-Authored-By policy, message validation) is
// the enforcement point for the worktree lifecycle.
//
// Scope (P1+P2+P3):
//
//   git worktree list          -> giwt list          (bare form only)
//   git worktree remove <path> -> giwt remove <path> (single path, no flags)
//   git worktree prune         -> giwt cleanup       (bare form only)
//   git worktree add …         -> no rewrite; additionalContext nudge toward
//                                 `giwt new` / `giwt create` (the harness's
//                                 native `rewriteGitWorktreeAdd` already
//                                 handles clone-first materialization)
//   git merge <src>            -> no rewrite; giwt merge rebases the named
//                                 worktree branch, plain-git semantics differ
//   git rebase …               -> no rewrite; any positional rewrite inverts
//                                 which branch is rebased (see classifySegment)
//   git commit <args>          -> giwt git commit <args>  (P3; clean argv only)
//                                 A commit reach in any OTHER shape (wrappers,
//                                 `git -C/-c` globals, shell-string payloads,
//                                 expansions inside the message, piped stdin)
//                                 is BLOCKED — raw `git commit` in a
//                                 giwt-managed repo bypasses the giwt gates.
//
// Never rewritten (config.yml bashInterceptor ask-gates and the
// harness-evasion-guard stay authoritative): push, stash, config, reset,
// clean, branch, checkout/switch/restore,
// cherry-pick/revert/tag/apply/am, `worktree move|lock|unlock|repair`,
// `merge --abort|--continue`, `rebase --abort|-i|…`.
//
// Shape contract per segment (reuse of harness-evasion-guard segmentation):
//   - `splitCommandSegments` slices the command; replacements are spliced back
//     at the segment's original offsets, so separators are preserved verbatim.
//   - A segment carrying chain/decoration prefixes (`cd`/`pushd`/`set`/noops —
//     `stripChainPrefix` changes it) is left for plain git; same for
//     `git -C …` / `git -c key=val …` / bare global-flag forms
//     (`stripGitOptionPrefix` changes the string), leading wrapper tokens
//     (sudo/env/nohup/nice/time/timeout), shell expansion (`$(…)`, backticks,
//     `$`, `*`, … — the whole command passes), and unquoted pipes.
//   - `rtk git <op>` is classified too: mapped ops rewrite to `giwt <op>`
//     (rtk wrapper dropped — giwt output is already compact); everything else
//     stays `rtk …`. Segments already headed by `giwt`/`rtk`/`omp` without a
//     git op are untouched (idempotence).
//   - Everything is gated on the giwt CLI being on PATH and a giwt repo for the cwd (config found by
//     walking up from cwd until a `giwt.toml`/`.giwt.toml`/`.tmp/giwt` root
//     resolves with an existing `tree/` container — `resolveGiwtConfig` alone
//     resolves from cwd only, which is wrong inside `tree/<name>` worktrees).
//
// Fail-open by construction: any unexpected shape, error, or unavailable giwt
// returns `undefined` and the command runs exactly as issued (interceptor +
// evasion-guard still apply).

import { existsSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { HookAPI } from "@oh-my-pi/pi-coding-agent/extensibility/hooks";
import { resolveGiwtConfig } from "../../extensions/util/giwt-resolve";
import { giwtOnPath } from "../../extensions/util/giwt-resolve-env";
import {
  splitCommandSegments,
  stripChainPrefix,
  stripGitOptionPrefix,
} from "./harness-evasion-guard";

/** Where the reroute state came from; computed once per bash tool call. */
export interface GiwtRerouteContext {
  /** giwt config root found for the cwd (tree container exists). */
  available: boolean;
  /** Existing worktree container dir, or null when unavailable. */
  treeDir: string | null;
  /** cwd is strictly inside `treeDir` (i.e. a giwt-managed worktree). */
  inWorktree: boolean;
}

/** Pure classifier outcome for one command. */
export interface GiwtReroute {
  /** Fully rewritten command (separators preserved). */
  command?: string;
  /** Non-blocking guidance for the model (`additionalContext`). */
  nudge?: string;
  /** Blocking verdict — a raw `git commit` reach in a non-rewritable shape. */
  block?: string;
}

export const WORKTREE_ADD_NUDGE =
  "worktree creation is giwt-managed in this repo: `giwt new <branch>` creates a branch + " +
  "worktree, `giwt create <branch>` attaches a worktree to an existing branch. Native " +
  "`git worktree add` bypasses the giwt ledger and the finalize gates.";

/** Block reason for a raw `git commit` reach we cannot rewrite to giwt. */
export const RAW_COMMIT_BLOCK =
  "raw `git commit` in a giwt-managed repo bypasses the giwt gates (pinned author identity, " +
  'Co-Authored-By policy, message validation). Re-issue the clean form `git commit -m "…"` ' +
  "from the repo root — it is rewritten to the gated `giwt git commit`.";

/** Clean-argv commit head (post option-prefix strip) that we rewrite.
 *  `[\s\S]*` so a real multi-line -m message (newlines inside quotes)
 *  still rewrites — `.` would stop at the first newline and pass raw. */
const COMMIT_HEAD_RE = /^git\s+(commit(?![\w-])[\s\S]*)$/;

/** Bounded wrapper arguments (timeout 5, nice -n 5, sudo -u root, env FOO=1):
 *  at most two tokens so `time git log --grep "git commit"` can never
 *  backtrack into a match on the quoted payload. */
const WRAPPER_ARGS = "(?:\\s+(?:-\\S+(?:\\s+\\S+)?|\\S+)){0,2}";

/** A `git … commit` invocation at the segment head under a disguise
 *  (env assignments, wrapper tokens + args, command/builtin, full path). */
const COMMIT_REACH_HEAD_RE = new RegExp(
  `^\\s*(?:(?:[A-Za-z_][\\w]*=\\S*|(?:sudo|env|nohup|nice|time|timeout)\\b${WRAPPER_ARGS})\\s+)*(?:command\\s+|builtin\\s+)?(?:\\/(?:usr\\/)?(?:bin|sbin)\\/)?git\\s+commit(?![\\w-])`,
);

/** A `git commit` inside a shell-string payload (`bash -c "… git commit …"`). */
const COMMIT_REACH_SHELL_C_RE = new RegExp(
  `(?:^|[\\s;&|])(?:(?:sudo|env|nohup|nice|time|timeout)\\b${WRAPPER_ARGS}\\s+)*(?:(?:ba|z|d|fi)?sh|busybox|ash|ksh|lean-ctx|rtk|xd)\\s+(?:-[a-zA-Z]+\\s+)*-{1,2}(?:command|eval|c|e)(?:\\s+|=)["'][^"']*\\bgit\\s+commit(?![\\w-])`,
);

/** A `git commit` inside a command substitution in the message args. */
const COMMIT_REACH_EXPANSION_RE = /[(`][^)`\n`]*?\bgit\s+commit(?![\w-])/;

/**
 * True when a segment reaches `git commit` in any shape we would otherwise
 * pass through. Head-anchored (after chain-prefix and git global-option
 * stripping) so `git log --grep "git commit"` never matches; the shell-c
 * variant covers quoted inner payloads.
 */
function commitReach(seg: string): boolean {
  if (COMMIT_REACH_HEAD_RE.test(stripGitOptionPrefix(stripChainPrefix(seg)))) return true;
  return COMMIT_REACH_SHELL_C_RE.test(seg);
}

/** Git subcommands that must never be rewritten (ask-gates/guard own them). */
const NEVER_REWRITE_RE =
  /^git\s+(?:push|stash|config|reset|clean|branch|checkout|switch|restore|cherry-pick|revert|tag|apply|am|format-patch)\b/;
/** Recovery forms (`merge --abort`, `rebase -i`, …) must stay plain git. */
const GIT_RECOVERY_RE = /^git\s+(?:merge|rebase)\s+--(?:abort|continue|quit|skip|edit-todo)\b/;

/** Leading wrapper tokens around git — conservative pass-through. */
const WRAPPER_HEAD_RE = /^\s*(?:sudo|nohup|env|nice|time|timeout)\b/;
/** Refuse shapes with shell expansion, mirroring bash-worktree-rewrite.ts. */
const SHELL_EXPANSION = /[$`~*[\]{}<>]/;
const RTK_HEAD_RE = /^rtk\s+/;
const GIT_HEAD_RE = /^git(?:\s|$)/;

/** Walk from cwd upward to the nearest giwt root whose tree container exists. */
export function resolveGiwtRerouteContext(cwd: string, pathEnv?: string): GiwtRerouteContext {
  if (!giwtOnPath(pathEnv)) return { available: false, treeDir: null, inWorktree: false };
  const target = resolve(cwd);
  let dir = target;
  for (;;) {
    const cfg = resolveGiwtConfig(dir);
    if (cfg.available && existsSync(cfg.treeDir)) {
      const rel = relative(cfg.treeDir, target);
      const inWorktree = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
      return { available: true, treeDir: cfg.treeDir, inWorktree };
    }
    const parent = dirname(dir);
    if (parent === dir) return { available: false, treeDir: null, inWorktree: false };
    dir = parent;
  }
}

/** Verdict for one command segment (structural shape of classifySegment). */
interface SegmentVerdict {
  replacement?: string;
  nudge?: string;
  block?: string;
}

/** Block verdict when `seg` reaches `git commit` in a non-rewritable shape. */
function reachBlock(seg: string): { block: string } | undefined {
  return commitReach(seg) ? { block: RAW_COMMIT_BLOCK } : undefined;
}

/** Odd number of unescaped quotes → incomplete shell syntax. */
function quoteCountOdd(seg: string): boolean {
  const unescaped = seg.replace(/\\./g, "");
  return (unescaped.match(/["']/g) ?? []).length % 2 !== 0;
}

/** Decoration/unsafe shapes (chain prefixes, expansion, broken quoting):
 *  never rewritten — only a raw `git commit` reach blocks. */
function reachBlockForDecorated(seg: string): { block: string } | undefined {
  const dirty = stripChainPrefix(seg) !== seg || SHELL_EXPANSION.test(seg) || quoteCountOdd(seg);
  return dirty ? reachBlock(seg) : undefined;
}

/**
 * Strip env assignments, wrapper tokens, and the rtk head; classify the
 * remaining head. Returns a pass/block verdict for shapes that never reach
 * git-shape classification, or the normalized core for further checks.
 */
function classifySegmentHead(seg: string): {
  core: string;
  envPrefix: string;
  verdict?: SegmentVerdict;
} {
  // Leading NAME=value assignments: classify the tail, keep the prefix span.
  const stripped = withoutLeadingEnvAssignments(seg);
  const envPrefix = stripped === null ? "" : seg.slice(0, seg.length - stripped.length);
  let core = stripped ?? seg.trim();

  if (WRAPPER_HEAD_RE.test(core)) return { core, envPrefix, verdict: reachBlock(core) ?? {} };

  // `rtk git <op>` is classified (mapped ops drop the rtk wrapper); bare
  // `rtk`/`omp`/`giwt` heads are already-rerouted shapes — untouched.
  const rtk = RTK_HEAD_RE.exec(core);
  if (rtk?.[0]) core = core.slice(rtk[0].length);
  else if (/^(?:omp|giwt)\b/.test(core)) return { core, envPrefix, verdict: {} };

  if (!GIT_HEAD_RE.test(core)) return { core, envPrefix, verdict: reachBlock(core) ?? {} };
  // `git -C …`, `git -c key=val …`, bare globals (`--bare`, `-h`, …) → pass
  // — except a commit reach: `-c user.email=… commit` is the spoof shape.
  if (stripGitOptionPrefix(core) !== core)
    return { core, envPrefix, verdict: reachBlock(core) ?? {} };

  return { core, envPrefix };
}

/** Worktree sub-shapes: list/remove/prune rewrite, add nudges, rest passes. */
function classifyWorktreeShape(core: string, envPrefix: string): SegmentVerdict {
  const m = /^git\s+worktree\s+(list|remove|prune|add)\b(.*)$/.exec(core);
  if (!m) return {};
  const op = m[1] ?? "";
  const rest = (m[2] ?? "").trim();
  if (op === "list" && rest === "") return { replacement: `${envPrefix}giwt list` };
  if (op === "prune" && rest === "") return { replacement: `${envPrefix}giwt cleanup` };
  // giwt remove takes a BRANCH name, not a worktree path. A path cannot be
  // losslessly inverted to a branch without a git call, so pass through.
  // (git worktree remove <path> runs as plain git — the user's responsibility.)
  if (op === "add") return { nudge: WORKTREE_ADD_NUDGE };
  return {};
}

/** Clean `git …` shapes: never-rewrite list, commit rewrite, worktree ops. */
function classifyGitShape(core: string, envPrefix: string): SegmentVerdict {
  if (NEVER_REWRITE_RE.test(core) || GIT_RECOVERY_RE.test(core)) return {};

  // P3: raw `git commit` maps to the gated passthrough (clean argv only —
  // every disguise shape already returned the block verdict above).
  const commit = COMMIT_HEAD_RE.exec(core);
  if (commit?.[1]) return { replacement: `${envPrefix}giwt git ${commit[1]}` };

  // P2: in-worktree merge/rebase — pass through. `giwt rebase <branch> [onto]`
  // rebases the NAMED branch (it cd's into that worktree), while
  // `git rebase [--onto <onto>] <upstream>` rebases the CURRENT branch using
  // <upstream> as the cutoff. Any positional rewrite therefore inverts the
  // semantics (BUG-git-rebase-onto-rewrite-inverts-the-rebased-branch-semantic-:
  // `git rebase --onto main feature` became `giwt rebase feature main`,
  // silently rebasing the wrong branch), and resolving the current branch
  // would need a git call the classifier cannot make. Plain git stays
  // authoritative; the harness-evasion-guard still applies to evasion/chain
  // forms (config.yml ask-gates do not cover rebase/merge).
  return classifyWorktreeShape(core, envPrefix);
}

/**
 * Classify one segment. Returns a replacement for the whole segment
 * (env prefix preserved), a nudge, a block verdict, or `{}` for
 * pass-through. A raw `git commit` reach never passes silently: clean
 * argv rewrites to `giwt git commit`, every other shape blocks.
 */
function classifySegment(seg: string): SegmentVerdict {
  const decorated = reachBlockForDecorated(seg);
  if (decorated) return decorated;
  const head = classifySegmentHead(seg);
  if (head.verdict) return head.verdict;
  return classifyGitShape(head.core, head.envPrefix);
}

/**
 * Shapes we never rewrite: shell/command expansion (re-evaluating after a
 * rewrite would run different code) and unquoted pipes (a stage reads piped
 * stdin). Returns the shape's final verdict — undefined pass-through, or a
 * raw-commit-reach block — or null when `command` has no unsafe shape.
 */
function unsafeShapeVerdict(command: string): GiwtReroute | undefined | null {
  if (command.includes("$(") || command.includes("`")) {
    // No rewrites (the expansion would re-evaluate differently), but a raw
    // commit reach still blocks — fail closed for the prohibit policy.
    return splitCommandSegments(command).some(commitReach) ||
      COMMIT_REACH_EXPANSION_RE.test(command)
      ? { block: RAW_COMMIT_BLOCK }
      : undefined;
  }
  // Unquoted pipe → at least one stage reads piped stdin; keep plain git —
  // except a commit reach (`echo msg | git commit -F -` is still raw).
  const noEscapes = command.replace(/\\./g, "").replace(/"[^"]*"|'[^']*'/g, "");
  if (noEscapes.includes("|")) {
    return splitCommandSegments(command).some(commitReach)
      ? { block: RAW_COMMIT_BLOCK }
      : undefined;
  }
  return null;
}

/** Splice per-segment verdicts back at each segment's original offsets. */
function spliceSegmentVerdicts(command: string, segments: string[]): GiwtReroute | undefined {
  let out = command;
  let nudge: string | undefined;
  let changed = false;
  let cursor = 0;
  for (const seg of segments) {
    const start = out.indexOf(seg, cursor);
    if (start < 0) return undefined;
    cursor = start + seg.length;
    const verdict = classifySegment(seg);
    if (verdict.block !== undefined) return { block: verdict.block };
    if (verdict.replacement !== undefined) {
      out = out.slice(0, start) + verdict.replacement + out.slice(cursor);
      cursor = start + verdict.replacement.length;
      changed = true;
    } else if (verdict.nudge !== undefined && nudge === undefined) {
      nudge = verdict.nudge;
    }
  }
  if (nudge !== undefined) return { nudge };
  return changed ? { command: out } : undefined;
}

/**
 * Rewrite a full bash command when matched segments map to giwt. Returns
 * undefined for pass-through (unavailable giwt, no mapped shapes, refused
 * shapes). Pure — the default hook wires this into `tool_call`.
 */
export function giwtRerouteForCommand(
  command: string,
  ctx: GiwtRerouteContext,
): GiwtReroute | undefined {
  if (!ctx.available) return undefined;
  if (!command || command.startsWith("#")) return undefined;
  const unsafe = unsafeShapeVerdict(command);
  if (unsafe !== null) return unsafe;

  const segments = splitCommandSegments(command);
  if (segments.length === 0) return undefined;
  return spliceSegmentVerdicts(command, segments);
}

/** Bash tool-call body: resolve context, reroute, map to the result shape. */
function rerouteBashToolCall(
  input: Record<string, unknown>,
  cwd: string,
):
  | { input: { command: unknown } }
  | { additionalContext: string }
  | { block: true; reason: string }
  | undefined {
  const command = input.command;
  if (typeof command !== "string" || command.trim() === "") return undefined;
  const ctx = resolveGiwtRerouteContext(cwd);
  if (!ctx.available) return undefined;
  const reroute = giwtRerouteForCommand(command, ctx);
  if (!reroute) return undefined;
  if (reroute.block !== undefined) return { block: true, reason: reroute.block };
  if (reroute.command !== undefined && reroute.command !== command) {
    return { input: { ...input, command: reroute.command } };
  }
  if (reroute.nudge !== undefined) return { additionalContext: reroute.nudge };
  return undefined;
}

/**
 * Tool-call hook: rewrites bash commands toward giwt. Returns the harness
 * `ToolCallEventResult` shape — `{ input }` for rewrites (preserving every
 * other bash parameter), `{ additionalContext }` for the worktree-add nudge,
 * `{ block, reason }` for a raw-commit reach in a non-rewritable shape,
 * `undefined` to pass through. Never throws.
 */
export default function (pi: HookAPI): void {
  pi.on("tool_call", (event, ctx) => {
    try {
      if (event.toolName !== "bash") return undefined;
      return rerouteBashToolCall(event.input, ctx.cwd);
    } catch {
      // Fail-open: the command runs as issued; interceptor + guard still apply.
      return undefined;
    }
  });
}

/**
 * One leading word of `command` at `index` (whitespace already at `index` or
 * skipped here). Env assignment → the index after its value word; plain word
 * → the word's start (the assignment tail); unterminated value → null.
 */
function scanLeadingWord(
  command: string,
  index: number,
): { next: number } | { tailStart: number } | null {
  while (command[index] === " " || command[index] === "\t") index++;
  const start = index;
  if (!/[A-Za-z_]/.test(command[index] ?? "")) return { tailStart: start };
  let nameEnd = index + 1;
  while (/[A-Za-z0-9_]/.test(command[nameEnd] ?? "")) nameEnd++;
  if (command[nameEnd] !== "=") return { tailStart: start };
  const wordEnd = skipShellWord(command, nameEnd + 1);
  if (wordEnd === null) return null;
  return { next: wordEnd };
}

/** Tail after `index` with leading whitespace stripped; null when empty. */
function tailAfter(command: string, index: number): string | null {
  const tail = command.slice(index).trimStart();
  return tail.length > 0 ? tail : null;
}

/**
 * Local mirror of the harness `withoutLeadingEnvironmentAssignments`
 * (`src/tools/bash-interceptor.ts:74-95` — not exported to plugins): strips
 * leading `NAME=value` words. Returns the command tail, or null when there
 * are no assignments or the syntax is incomplete.
 */
function withoutLeadingEnvAssignments(command: string): string | null {
  let index = 0;
  let found = false;
  while (index < command.length) {
    const step = scanLeadingWord(command, index);
    if (step === null) return null;
    if ("tailStart" in step) {
      if (!found) return null;
      return tailAfter(command, step.tailStart);
    }
    found = true;
    index = step.next;
    if (index === command.length) return null;
  }
  if (!found) return null;
  return tailAfter(command, index);
}

/** End of one shell word (quote/escape aware); null when unterminated. */
function skipShellWord(command: string, start: number): number | null {
  let q: string | null = null;
  let i = start;
  while (i < command.length) {
    const ch = command[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (q) {
      if (ch === q) q = null;
    } else if (ch === "'" || ch === '"') {
      q = ch;
    } else if (/\s/.test(ch ?? "")) {
      return i;
    }
    i++;
  }
  return q === null ? i : null;
}
