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
//   git merge <src>            -> giwt merge <src>   (in-worktree cwd only)
//   git rebase <target>        -> giwt rebase <target> (in-worktree cwd only)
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
//   - Everything is gated on giwt being available for the cwd (config found by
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
export function resolveGiwtRerouteContext(cwd: string): GiwtRerouteContext {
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

/**
 * Classify one segment. Returns a replacement for the whole segment
 * (env prefix preserved), a nudge, a block verdict, or `{}` for
 * pass-through. A raw `git commit` reach never passes silently: clean
 * argv rewrites to `giwt git commit`, every other shape blocks.
 */
function classifySegment(
  seg: string,
  ctx: GiwtRerouteContext,
): { replacement?: string; nudge?: string; block?: string } {
  const commitBlock = (): { block: string } => ({ block: RAW_COMMIT_BLOCK });
  // Decoration prefixes (cd/pushd/set/noops) — leave for plain git + guard.
  if (stripChainPrefix(seg) !== seg) return commitReach(seg) ? commitBlock() : {};
  if (SHELL_EXPANSION.test(seg)) return commitReach(seg) ? commitBlock() : {};
  // Odd number of unescaped quotes → incomplete syntax; never rewrite.
  const unescaped = seg.replace(/\\./g, "");
  const quoteCount = (unescaped.match(/["']/g) ?? []).length;
  if (quoteCount % 2 !== 0) return commitReach(seg) ? commitBlock() : {};

  // Leading NAME=value assignments: classify the tail, keep the prefix span.
  const stripped = withoutLeadingEnvAssignments(seg);
  const envPrefix = stripped === null ? "" : seg.slice(0, seg.length - stripped.length);
  let core = stripped ?? seg.trim();

  if (WRAPPER_HEAD_RE.test(core)) return commitReach(core) ? commitBlock() : {};

  // `rtk git <op>` is classified (mapped ops drop the rtk wrapper); bare
  // `rtk`/`omp`/`giwt` heads are already-rerouted shapes — untouched.
  const rtk = RTK_HEAD_RE.exec(core);
  if (rtk?.[0]) core = core.slice(rtk[0].length);
  else if (/^(?:omp|giwt)\b/.test(core)) return {};

  if (!GIT_HEAD_RE.test(core)) return commitReach(core) ? commitBlock() : {};
  // `git -C …`, `git -c key=val …`, bare globals (`--bare`, `-h`, …) → pass
  // — except a commit reach: `-c user.email=… commit` is the spoof shape.
  if (stripGitOptionPrefix(core) !== core) return commitReach(core) ? commitBlock() : {};

  if (NEVER_REWRITE_RE.test(core) || GIT_RECOVERY_RE.test(core)) return {};

  // P3: raw `git commit` maps to the gated passthrough (clean argv only —
  // every disguise shape already returned the block verdict above).
  const commit = COMMIT_HEAD_RE.exec(core);
  if (commit?.[1]) return { replacement: `${envPrefix}giwt git ${commit[1]}` };

  let m = /^git\s+worktree\s+(list|remove|prune|add)\b(.*)$/.exec(core);
  if (m) {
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

  // P2: in-worktree rebase/merge — only rewrite when giwt's parser accepts
  // the emitted args. giwt rebase <branch> [onto] takes positionals in that
  // order; --onto is NOT a giwt flag. giwt merge <branch> <source> needs two
  // positionals (current branch unknown without a git call). giwt remove
  // takes a branch, not a path. All other shapes pass through.
  if (ctx.inWorktree) {
    // git rebase --onto <onto> <branch> → giwt rebase <branch> <onto>
    m = /^git\s+rebase\s+--onto\s+(\S+)\s+(\S+)$/.exec(core);
    if (m?.[1] && m?.[2]) {
      return { replacement: `${envPrefix}giwt rebase ${m[2]} ${m[1]}` };
    }
    // git rebase <target> → cannot resolve current branch → pass through
    // git merge <source> → cannot resolve current branch → pass through
  }
  return {};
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

  const segments = splitCommandSegments(command);
  if (segments.length === 0) return undefined;

  let out = command;
  let nudge: string | undefined;
  let changed = false;
  let cursor = 0;
  for (const seg of segments) {
    const start = out.indexOf(seg, cursor);
    if (start < 0) return undefined;
    cursor = start + seg.length;
    const verdict = classifySegment(seg, ctx);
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
 * Tool-call hook: rewrites bash commands toward giwt. Returns the harness
 * `ToolCallEventResult` shape — `{ input }` for rewrites (preserving every
 * other bash parameter), `{ additionalContext }` for the worktree-add nudge,
 * `{ block, reason }` for a raw-commit reach in a non-rewritable shape,
 * `undefined` to pass through. Never throws.
 */
export default function (pi: HookAPI): void {
  pi.on("tool_call", (event) => {
    try {
      if (event.toolName !== "bash") return undefined;
      const command = event.input.command;
      if (typeof command !== "string" || command.trim() === "") return undefined;
      const ctx = resolveGiwtRerouteContext(process.cwd());
      if (!ctx.available) return undefined;
      const reroute = giwtRerouteForCommand(command, ctx);
      if (!reroute) return undefined;
      if (reroute.block !== undefined) return { block: true, reason: reroute.block };
      if (reroute.command !== undefined && reroute.command !== command) {
        return { input: { ...event.input, command: reroute.command } };
      }
      if (reroute.nudge !== undefined) return { additionalContext: reroute.nudge };
      return undefined;
    } catch {
      // Fail-open: the command runs as issued; interceptor + guard still apply.
      return undefined;
    }
  });
}

/**
 * True when `rest` is exactly one shell word (no unquoted whitespace).
 * Quotes are counted, not stripped — the arg is reused verbatim.
 */
function isSingleShellWord(rest: string): boolean {
  let q: string | null = null;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (q) {
      if (ch === q) q = null;
      continue;
    }
    if (ch === "'" || ch === '"') q = ch;
    else if (/\s/.test(ch ?? "")) return false;
  }
  return q === null;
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
    while (command[index] === " " || command[index] === "\t") index++;
    const start = index;
    if (!/[A-Za-z_]/.test(command[index] ?? "")) break;
    let nameEnd = index + 1;
    while (/[A-Za-z0-9_]/.test(command[nameEnd] ?? "")) nameEnd++;
    if (command[nameEnd] !== "=") {
      return found ? command.slice(start).trimStart() : null;
    }
    const wordEnd = skipShellWord(command, nameEnd + 1);
    if (wordEnd === null) return null;
    found = true;
    index = wordEnd;
    if (index === command.length) return null;
  }
  if (!found) return null;
  const tail = command.slice(index).trimStart();
  return tail.length > 0 ? tail : null;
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
