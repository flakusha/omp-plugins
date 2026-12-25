// Harness-evasion guard (pre-hook).
//
// Stop-gap for the harness-blocking discipline: agents may try to
// escape harness tooling via forms interception/rewrite usually misses —
// `command ls`, `builtin cat`, `bash -c "grep ..."`, or full paths like
// `/usr/bin/find`. Bypassing the interception layer defeats the tooling
// guarantees (structure-aware tools, context compression, output routing)
// and the reroute rules (read/grep/glob -> dedicated tools / lean-ctx MCP).
//
// Block with a pointer to the sanctioned path. Tool DISCOVERY via
// `which`/`command -v` is explicitly allowed — the rule mandates discovery;
// only command EXECUTION through evasion forms is blocked.
//
// Git mutating subcommands are command-grained (push/stash/reset --hard/
// clean -fd/branch -D/commit --amend/persistent `config` writes), not
// binary-grained — adding `git`
// to INTERCEPTED would over-block `git status`/`git log`/`git diff`. The
// `*_GIT` patterns close the evasion-form holes that the bashInterceptor
// line-anchored regex misses (`bash -c "git push …"`, `command git stash …`,
// `/usr/bin/git push …`, and chained inner commands like
// `bash -c "cd /tmp && git push …"`).
//
// Two additional bypass shapes the original regex set does NOT cover and
// this module closes:
//
//   1. **Plain chained prefixes** — `cd /repo && git push …`,
//      `cd /tmp; git stash`, `set -e; git reset --hard`, `cd a | git push`,
//      `cd a || git push`. bashInterceptor anchors each pattern with `^\s*`,
//      so anything before the blocked token bypasses the whole match. The
//      `cd`/chained-prefix path executes the second segment anyway because
//      the bash tool runs the full string. We split on unquoted shell
//      separators (`&&`/`||`/`;`/`\n`/`|`) and run each segment through the
//      mutating-bin check (after normalizing the git global-option shape in
//      step 2) so the second segment cannot hide.
//
//   2. **`git -C / -c / --git-dir=` prefixes** — `git -C /repo push …`,
//      `git -c protocol.version=2 push …`, `git --git-dir=/x/.git push …`,
//      `git -c safe.directory='*' push …`. The `GIT_MUTATING` regex demands
//      `\bgit\s+<subcmd>` adjacency, so any global-option between `git` and
//      the subcommand bypasses detection. Strip those prefixes (consuming
//      their argument) before matching.
//
// Pathspec-scoped safe shapes (`git stash push -- <pathspec>`,
// `--include-untracked`) stay allowed — they cannot sweep other agents'
// in-flight work, mirroring the bashInterceptor rule.
// Commit-identity overrides (`git commit --author`, `GIT_AUTHOR_*`/
// `GIT_COMMITTER_*` env assignments, `git -c user.name|user.email`) are blocked
// on every reach: silently rewriting authorship forges attribution. Read-only
// identity inspection (`git log --author=…`, `git config --get user.name`)
// stays allowed.

import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import type { HookAPI } from "@oh-my-pi/pi-coding-agent/extensibility/hooks";

/** Binaries with dedicated harness tools / interceptors (config.yml bashInterceptor). */
const INTERCEPTED = new Set([
  "ls",
  "cat",
  "grep",
  "rg",
  "ripgrep",
  "find",
  "fd",
  "sed",
  "awk",
  "sort",
  "uniq",
  "head",
  "tail",
  "wc",
  "diff",
  "less",
  "more",
]);

const BIN_ALT = [...INTERCEPTED].join("|");

// `command ls -la` (exec form). `command -v ls` is discovery: the regex
// requires the binary right after `command `, so a `-v` flag breaks the match.
const COMMAND_EXEC = new RegExp(`\\bcommand\\s+(${BIN_ALT})\\b`);
// `builtin cat x`
const BUILTIN_EXEC = new RegExp(`\\bbuiltin\\s+(${BIN_ALT})\\b`);
// `bash -c "grep x"` / `sh -c 'ls -la'` where the inner command starts with
// an intercepted binary. Env/sudo wrappers are accepted on BOTH sides:
//   `env bash -c "cat x"` — `env` before the shell
//   `bash -c "sudo cat x"` — `sudo` between `-c` and the inner binary
// `SHELL_C` only flags when the inner binary itself is intercepted; chain
// prefixes / `git push` etc. inside the inner string are caught by recursive
// `evasionReason` evaluation on the inner payload (see SHELL_STRING_FLAG).
const SHELL_C = new RegExp(
  `(?:(?:sudo|env|nohup)\\s+(?:-[a-zA-Z]+\\s+|\\S+\\s+)*)*(?:ba|z|d)?sh\\s+-c\\s+["']?\\s*(?:sudo\\s+|(?:env|sudo)\\s+(?:-[a-zA-Z]+\\s+|[\\w-]+(?:=[\\w/.-]*)?\\s+)*|nohup\\s+)*(${BIN_ALT})\\b`,
);
// Full paths: /usr/bin/ls, /bin/cat, /usr/local/bin/grep, /usr/sbin/…
const FULL_PATH = new RegExp(`/(?:usr/)?(?:bin|sbin)/(${BIN_ALT})\\b`);

const GIT_BRANCH_BLOCK =
  "branch\\s+(?:-[a-zA-Z]*D[a-zA-Z]*\\b|-[a-z]*d[a-z]*f[a-z]*\\b|-[a-z]*f[a-z]*d[a-z]*\\b|-[a-z]*d[a-z]*\\s+(?:-[a-z]*f\\b|--force\\b))";
// `git config` mutation shapes (persistent config writes):
//   - subcommand forms: set / unset / edit / rename-section / remove-section
//   - mutation flags: --add --replace-all --unset --unset-all --remove-section
//     --rename-section --edit -e
//   - legacy two-positional write: `git config <key> <value>`
// Reads stay allowed: --get, --list, -l, get, list, --get-regexp, and the
// single-positional legacy get. `git -c key=val` one-shot overrides are NOT
// touched — `-c <k>=<v>` is stripped as a git global option before this matches.
// Flag tokens after `config`: value-taking flags (-f/--file/--blob/--type/
// --fixed-value) optionally consume a value; bare short/long flags otherwise.
// `-e`/`-E` are reserved for the mutation branch, never consumed as flags.
// Accepted tradeoffs (errs closed): `git config --get <name> <value-pattern>`
// (read with two positionals) matches the legacy-write shape; a key literally
// starting `get`/`list` is excluded from the legacy-write branch. Redirect
// tokens (`2>/dev/null`, `>&1`, a leading `>`) are shell syntax, not git
// positionals — either positional rejects any `>`-bearing token, so
// documented reads with redirection
// (`git -C d config --get-all user.name 2>/dev/null`,
// `git config --list > .tmp/cfg.txt`) no longer misread as the legacy
// two-positional write.
const GIT_CONFIG_FLAGS =
  "(?:(?:-{1,2}(?:f|file|blob|type|fixed-value)\\b(?:\"[^\"]*\"|'[^']*'|\\s+(?:\"[^\"]*\"|'[^']*'|[^\\s]+))?|-(?![eE]\\b)[a-zA-Z][\\w-]*|--[\\w-]+(?:=[^\\s]+)?)\\s+)*";
const GIT_CONFIG_MUTATION =
  "(?:(?:set|unset|edit|rename-section|remove-section)\\b|--add\\b|--replace-all\\b|--unset\\b|--unset-all\\b|--remove-section\\b|--rename-section\\b|--edit\\b|-e\\b|(?!(?:get|list)\\b)(?![^\\s\"'>]*>)[^\\s-][^\\s]*\\s+(?!-)(?![^\\s\"'>]*>)(?:[^\\s\"']+|\"[^\"]*\"|'[^']*'))";
const GIT_MUTATING_SUB =
  "push\\b(?!\\s+--dry-run)(?!\\s+(-h|--help)\\b)" +
  "|stash\\b(?!\\s+(?:push\\b(?:\\s+--(?!include-untracked\\b)\\s+\\S|\\s+--include-untracked\\b\\s+--\\s+\\S)|list\\b|show\\b|-h\\b|--help\\b|help\\b))" +
  "|reset\\s+--hard\\b" +
  "|clean\\s+-f?d\\b" +
  "|filter-branch\\b" +
  "|reflog\\s+expire\\b" +
  "|gc\\s+--prune=now\\b" +
  "|update-ref\\s+-d\\b" +
  // Order-independent force/recursive matching (BUG-F3-DESTRUCTIVE-SUBCOMMAND-
  // PATTERNS-MISS-FLAG-ORDER-VARIANTS-): the flags may be long, separate, or
  // clustered in either order (`rm -fr`/`rm -r -f`/`rm --force -r`, `checkout
  // --force`/`checkout -q -f`), so scan the remainder of the segment for BOTH
  // conditions instead of matching one literal flag sequence. The `[^;&|]*`
  // bound keeps the scan inside the segment; lookaheads consume nothing, so
  // the captured sub stays `rm`/`checkout` for gitReason's GIT_FIX lookup.
  // Force: `-f` anywhere in a short cluster or the long `--force`.
  // Recursive (rm): `-r`/`-R` anywhere in a short cluster or `--recursive`.
  "|rm\\b(?=[^;&|]*\\s(?:-[a-z]*f|--force\\b))(?=[^;&|]*\\s(?:-[a-z]*[rR]|--recursive\\b))" +
  "|checkout\\b(?=[^;&|]*\\s(?:-[a-z]*f|--force\\b))" +
  "|submodule\\s+deinit\\b" +
  "|" +
  GIT_BRANCH_BLOCK +
  "|commit\\s+--amend\\b" +
  // Persistent config writes (see GIT_CONFIG_MUTATION above); `git config get|list` reads excluded.
  "|config\\s+(?!(?:get|list)\\b)" +
  GIT_CONFIG_FLAGS +
  GIT_CONFIG_MUTATION;

// `git status`/`git log`/`git diff` are read-only and stay allowed; mutating
// forms are blocked on evasion-form reaches. Read-only stash forms (`list`,
// `show`, `help`/`--help`/`-h`) stay allowed; bare `git stash` (= `git stash
// push`) and the mutating stash subcommands (`push`/`save`/`pop`/`apply`/
// `drop`/`clear`/`branch`/`store`/`create`) stay blocked. `git stash push --
// <pathspec>` is allowed (pathspec-scoped, won't sweep other agents'
// in-flight work — same safe shape as the bashInterceptor rule).
const GIT_MUTATING = `\\bgit\\s+(${GIT_MUTATING_SUB})`;

// `command git push …` / `builtin git stash …`
const COMMAND_GIT = new RegExp(`\\bcommand\\s+${GIT_MUTATING}`);
const BUILTIN_GIT = new RegExp(`\\bbuiltin\\s+${GIT_MUTATING}`);
// `bash -c "git push …"` / `bash -c "cd /tmp && git push …"` — the inner
// command is matched as a single-quoted or double-quoted string (or an
// unquoted token), with the mutating subcommand required anywhere after
// the opening delimiter. Chained inner commands (`cd /tmp && git push …`)
// work because the `.*?` non-greedy match covers arbitrary inner content.
// `env`/`sudo` wrappers are accepted BEFORE the shell (`env bash -c …`)
// AND between `-c` and the inner command (`bash -c "sudo git push"`).
const SHELL_C_GIT = new RegExp(
  `(?:(?:sudo|env|nohup)\\s+(?:-[a-zA-Z]+\\s+|\\S+\\s+)*)*(?:ba|z|d)?sh\\s+-c\\s+(?:"[^"\\n]*"|'[^'\\n]*'|\\S+?).*?${GIT_MUTATING}`,
);
// `/usr/bin/git push …` / `/bin/git stash …`
const FULL_PATH_GIT = new RegExp(`/(?:usr/)?(?:bin|sbin)/git\\s+(${GIT_MUTATING_SUB})`);

// Binaries known to accept a shell-command string via `-c` / `--command` /
// `-e` flags and execute it through a shell. Using these wrappers as shell
// passthroughs is the same evasion shape as `bash -c "…"` — the wrapper
// binary replaces bash, so bashInterceptor never sees the inner command.
// The whitelist keeps the surface narrow: only binaries that genuinely
// execute shell payloads are listed, so general-purpose scripting hosts
// (`node -e`, `python -c`) stay out of scope and their string-literal
// contents don't false-positive against INTERCEPTED-token regexes.
const SHELL_PASSTHROUGH: Record<string, true> = {
  bash: true,
  sh: true,
  zsh: true,
  dash: true,
  busybox: true,
  ash: true,
  ksh: true,
  fish: true,
  env: true,
  sudo: true,
  nohup: true,
  nice: true,
  time: true,
  timeout: true,
  xargs: true,
  "lean-ctx": true,
  rtk: true,
  xd: true,
};
// Match `<wrapper> -c "<inner>"` / `--command "<inner>"` / `-e "<inner>"` /
// `--eval "<inner>"` where the wrapper is one of SHELL_PASSTHROUGH. Group 1

// is the wrapper binary, group 2 is the flag, group 3 is the inner payload
// (double-quoted). Single-quoted payloads (group 4) and unquoted tokens
// (group 5) are accepted for completeness — `bash -c ls` is valid syntax
// even if unusual. The match is anchored to a preceding space or string
// start so `-c` doesn't match the inside of `git -c protocol.version=2`.
const SHELL_STRING_FLAG =
  /(?:^|\s)([a-zA-Z_][\w.-]*)[\s,;&|]+(-{1,2}(?:command|eval|c|e))\s*(?:=\s*)?(?:"([^"\\\n]*(?:\\.[^"\\\n]*)*)"|'([^'\\\n]*(?:\\.[^'\\\n]*)*)'|(\S+))/;
/**
 * A second shell-passthrough wrapper nested inside an outer `<wrapper> -c "…"`
 * payload is redundant and re-hides the command from the line-anchored
 * bashInterceptor. The sanctioned shape puts flags/env on ONE wrapper only.
 */
export const NESTED_WRAPPER_REASON =
  'nested passthrough wrapper: keep ONE `lean-ctx -c "…"` — flags/env belong on the single ' +
  'wrapper, not on a second `<wrapper> -c "…"` inside its payload. The inner wrapper re-hides ' +
  "the command from the line-anchored bashInterceptor.";

/**
 * Split a command string on UNQUOTED shell sequencing separators:
 * `&&` / `||` / `;` / `|`. Quoted regions (single/double quotes) are
 * treated atomically — they never split, and the segment text returned
 * preserves them verbatim. Newline (`\n`) is also a sequencing separator
 * in shells even though it's rare in tool calls.
 *
 * Why this exists: bashInterceptor patterns anchor on `^`, so a chained
 * prefix like `cd /tmp && git push …` hides the second segment. The bash
 * tool runs the whole string, so we must inspect each segment.
 */
type ParserState = { out: string[]; buf: string; q: "'" | '"' | null };

type StepVerdict = "cont" | "single" | "double" | "escape";

function step(state: ParserState, ch: string, next: string | undefined): StepVerdict {
  const { q } = state;
  // Inside a quoted region: emit character verbatim; closing quote ends it.
  if (q) {
    state.buf += ch;
    if (ch === q) state.q = null;
    return "cont";
  }
  // Opening quote: switch to single/double-quote mode.
  if (ch === "'" || ch === '"') {
    state.q = ch as "'" | '"';
    state.buf += ch;
    return "cont";
  }
  // Backslash escape: keep both the backslash and the escaped char in the
  // current segment's buffer (the shell treats them as one literal token).
  // Consume two chars (advance the loop one extra) but DO NOT emit a
  // segment boundary — `echo a\&b` is a single command, not two segments.
  if (ch === "\\" && next !== undefined) {
    state.buf += ch + next;
    return "escape";
  }
  // Sequencing separators: `&&`/`||`/`;`/`\n`/`|`/`&`. `&` (background)
  // schedules the next segment to run immediately — semantically equivalent
  // to `;` for harness-interception. Two-character separators are checked
  // first so `&` doesn't match the leading byte of `&&` (and similarly
  // `|`/`||`).
  if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
    return "double";
  }
  if (ch === ";" || ch === "\n" || ch === "|" || ch === "&") {
    return "single";
  }
  state.buf += ch;
  return "cont";
}

export function splitCommandSegments(cmd: string): string[] {
  if (!cmd) return [];
  const state: ParserState = { out: [], buf: "", q: null };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (ch === undefined) continue;
    const next = cmd[i + 1];
    const verdict = step(state, ch, next);
    if (verdict === "cont") continue;
    if (verdict === "escape") {
      // Backslash already consumed both chars into buf; skip the escaped char.
      i++;
      continue;
    }
    state.out.push(state.buf);
    state.buf = "";
    if (verdict === "double") i++;
  }
  if (state.buf.length > 0) state.out.push(state.buf);
  return state.out.map((s) => s.trim()).filter((s) => s.length > 0);
}
/**
 * Terminal-state-changing prefixes that do not themselves trigger harness
 * guards but SHOULD be skipped before matching the next segment. `cd` and
 * `pushd` change directory; `set ±o errexit` (and similar `set` shell-options)
 * and an explicit `true`/`false` are inert markers. We strip leading whitespace
 * plus the prefix, returning the remaining command string. Returns null when
 * no prefix matches — caller should test other shapes against the original.
 *
 *   cd <path>            — single argument; `cd -` returns to $OLDPWD
 *   pushd <path>         — `pushd`/`popd` for directory stack; we strip pushd
 *   set -e / set +e / set -o pipefail / set +o pipefail
 *   true / false / :     — no-op shell builtins (allowed as separator fillers)
 *   `( … )` / `{ …; }` subshell braces are SEPARATORS not prefixes — handled
 *     by splitCommandSegments instead.
 */
export function stripChainPrefix(seg: string): string {
  // Allow multiple repeats (cd a && cd b && git push); loop until stable.
  // Strategy: split the segment into sub-segments on chain separators
  // (`&&`/`||`/`;`/`\n`/`|`/`&` — all handled by `splitCommandSegments`)
  // via `splitCommandSegments`, drop leading sub-segments whose CORE is a
  // terminal-state-changing prefix (`cd <path>`, `pushd <path>`, `set
  // <opts>`, `:`, `true`, `false`), and rejoin with the original separator.
  // Empty leading segments are dropped, so `cd a && cd b && git push`
  // becomes `git push`. The single-`&` (background) separator is treated
  // the same way — `cd /a & git push` schedules the second segment to
  // run immediately, semantically equivalent to `cd /a; git push`.
  const parts = splitCommandSegments(seg);
  if (parts.length <= 1) {
    if (isChainOnlyNoop(parts[0] ?? "")) return "";
    return seg;
  }
  let changed = true;
  while (changed) {
    changed = false;
    if (parts.length === 0) break;
    const head = parts[0] ?? "";
    if (head === "" || isChainOnlyNoop(head)) {
      parts.shift();
      changed = true;
      continue;
    }
    const stripped = stripDirectoryPrefix(head);
    if (stripped !== head) {
      parts[0] = stripped;
      changed = true;
    }
  }
  return parts.join(" && ").trim();
}

const STRIP_DIR_PREFIXES = [
  /^cd(?:\s+-|\s+--)?\s+(?:"[^"]*"|'[^']*'|\S+)/i,
  /^pushd(?:\s+-|\s+--)?\s+(?:"[^"]*"|'[^']*'|\S+)/i,
];
function stripDirectoryPrefix(head: string): string {
  for (const re of STRIP_DIR_PREFIXES) {
    const m = re.exec(head);
    if (m) return head.slice(m[0].length).trim();
  }
  return head;
}
function isChainOnlyNoop(head: string): boolean {
  return /^\s*(?::|\btrue\b|\bfalse\b)\s*$/i.test(head) || /^\s*set\b/.test(head);
}
// Only strip global options that appear between `git` and the subcommand.
// Options after the subcommand (e.g. `git push -h`, `git reflog expire --expire=now`)
// are subcommand flags, not global options — stripping them would create false positives.
// `-h`/`--help`/`--version` are excluded: they cause git to show help/version, not
// execute the subcommand, so they don't disguise mutating subcommands.
const GIT_PREFIX_OPTIONS =
  /(\bgit)\s+((?:(?:-C|-c)\s+(?:"[^"]*"|'[^']*'|\S+)|--[a-z][-a-z0-9]*=[^\s'"]*(?:"[^"]*"|'[^']*'|[^\s'"\\]*(?:\\.[^\s'"]*)*)|(?:-P|--paginate|--no-pager|--bare|--no-replace-objects)\b\s*)+)/g;

export function stripGitOptionPrefix(seg: string): string {
  return seg.replace(GIT_PREFIX_OPTIONS, "$1 ");
}

export const EVASION_REASON =
  "`command`/`builtin`/`bash -c`/full-path form bypasses harness interception — the " +
  "wrapper runs the binary behind bash's back, so the line-anchored bashInterceptor " +
  "never rewrites it. Tool discovery via `which`/`command -v` stays allowed.";

// A dedicated-tool binary reached through a chain separator (`cd`-prefix,
// `&&`/`||`/`;`/`|`/`&`/newline): bashInterceptor anchors every pattern on
// `^\s*`, so the chain hides the binary from the rewrite layer.
export const CHAIN_REASON =
  "chained-segment reach: a binary with a dedicated harness tool runs behind a chain " +
  "separator — the line-anchored bashInterceptor only rewrites command-initial " +
  "shapes, so the chain hides it from the rewrite layer.";

export const GIT_MUTATING_REASON =
  "git mutating subcommand (`push`/`stash`/`reset --hard`/`clean -fd`/`branch -D`/" +
  "`commit --amend`/`filter-branch`/`reflog expire`/`gc --prune=now`/`update-ref -d`/" +
  "`rm` force+recursive/`checkout` force/`submodule deinit`/persistent `config` write) reached via an evasion or chain form the line-anchored " +
  "bashInterceptor misses. Read-only inspection (`git status`/`git log`/`git diff`) " +
  "stays allowed; mutating operations need the user.";

/** Sanctioned path for persistent git config changes. */
const GIT_CONFIG_FIX =
  "persistent `git config` mutation is prohibited for all agents and subagents — reads stay allowed " +
  "(`git config --get <key>`, `--list`, `get <key>`, `--get-regexp`); one-shot override `git -c key=value <cmd>` " +
  "is allowed (not persisted); persistent changes need the user (ask): state the exact key/value and stop.";

/** Per-subcommand fix for git mutating blocks. */
const GIT_BRANCH_FIX =
  "force branch deletion is irreversible — `git branch -d <branch>` (merged-only) is allowed; force-deleting needs the user (ask).";
const GIT_FIX: Record<string, string> = {
  push: "commit locally and present the hash; `git push` needs explicit user authorization (ask). `git push --dry-run` and `git push -h` are allowed (information only).",
  stash:
    "read-only stash forms (`list`, `show`, `help`/`--help`/`-h`) are allowed; bare `git stash` (= `git stash push`) is blocked. Sanctioned mutating shape: `git stash push -- <pathspec-you-own>` (optionally `--include-untracked`); otherwise commit the change.",
  "reset --hard":
    "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
  "clean -fd":
    "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
  "branch -D":
    "force branch deletion is irreversible — `git branch -d <branch>` (merged-only) is allowed; force-deleting needs the user (ask).",
  "commit --amend":
    "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
  "filter-branch":
    "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
  "reflog expire":
    "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
  "gc --prune=now":
    "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
  "update-ref -d":
    "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
  rm: "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
  checkout:
    "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
  "submodule deinit":
    "irreversible history mutation — inspect with `git status`/`git log`/`git diff` and ask the user before destroying state.",
};

/** Per-wrapper-form fix for evasion blocks. */
const WRAPPER_FIX: Record<string, string> = {
  command:
    "drop the `command` prefix so the binary is the command head, or use the dedicated tool.",
  builtin:
    "drop the `builtin` prefix so the binary is the command head, or use the dedicated tool.",
  "shell-c":
    "run the inner command directly as the bash command — no `sh -c`/`bash -c` wrapper — or use the dedicated tool.",
  "full-path":
    "invoke the binary by name, without the `/usr/bin/`-style prefix, or use the dedicated tool.",
};

/**
 * Dedicated-tool fix per intercepted binary — mirrors the agent/config.yml
 * bashInterceptor routing (lean-ctx project-scoped / rtk any-path for reads;
 * grep/glob/edit stay on their dedicated harness tools).
 */
const TOOL_FIX: Record<string, string> = {
  cat: 'project: `mcp__lean_ctx_ctx_read` {"path": "<file>"}; any path: `rtk read <file>`; native `read` for any path when `ctx_read` is not mounted; `:N-M`/`:raw` selectors stay native-only.',
  head: 'project: `mcp__lean_ctx_ctx_read` {"path": "<file>"}; any path/line window: `rtk read --head-lines N <file>`; native `read` `{"path": "<file>:N-M"}` also works.',
  tail: 'project: `mcp__lean_ctx_ctx_read` {"path": "<file>"}; any path/line window: `rtk read --tail-lines N <file>`; native `read` `{"path": "<file>:-N"}` also works.',
  less: 'project: `mcp__lean_ctx_ctx_read` {"path": "<file>"}; any path: `rtk read <file>`.',
  more: 'project: `mcp__lean_ctx_ctx_read` {"path": "<file>"}; any path: `rtk read <file>`.',
  ls: 'project: `mcp__lean_ctx_ctx_tree` {"path": "<dir>"}; any path: `rtk ls <dir>`; native `read` on the dir stays as fallback.',
  grep: '`grep` tool: {"pattern": "…", "path": "…"}; for command OUTPUT capture to an in-root `.tmp/` file first, or use the command\'s own filter (e.g. `git log --grep=`).',
  rg: '`grep` tool: {"pattern": "…", "path": "…"}.',
  ripgrep: '`grep` tool: {"pattern": "…", "path": "…"}.',
  ag: '`grep` tool: {"pattern": "…", "path": "…"}.',
  ack: '`grep` tool: {"pattern": "…", "path": "…"}.',
  find: '`mcp__lean_ctx_ctx_glob` {"pattern":"**/<name>","paths":["<dir>"]} (fallback: `write` that JSON to `xd://mcp__lean_ctx_ctx_glob`); directory listings: `mcp__lean_ctx_ctx_tree` {"path":"<dir>"} or `rtk ls <dir>`; native `read` on the directory when neither is mounted.',
  fd: '`mcp__lean_ctx_ctx_glob` {"pattern":"**/<name>","paths":["<dir>"]} (fallback: `write` that JSON to `xd://mcp__lean_ctx_ctx_glob`).',
  locate:
    '`mcp__lean_ctx_ctx_glob` {"pattern":"**/<name>","paths":["<dir>"]} (fallback: `write` that JSON to `xd://mcp__lean_ctx_ctx_glob`).',
  sed: 'in-place edits (`-i`): one anchored `mcp__lean_ctx_ctx_read` then `mcp__lean_ctx_ctx_patch` (fallback: `mcp__lean_ctx_ctx_call {"name":"ctx_patch","arguments":{...}}` or `write` that JSON to `xd://mcp__lean_ctx_ctx_call`; if neither is mounted, report to the parent instead of retrying); stream `sed` — rerun it as the leading command.',
  awk: 'in-place edits (`-i inplace`): one anchored `mcp__lean_ctx_ctx_read` then `mcp__lean_ctx_ctx_patch` (fallback: `mcp__lean_ctx_ctx_call {"name":"ctx_patch","arguments":{...}}` or `write` that JSON to `xd://mcp__lean_ctx_ctx_call`; if neither is mounted, report to the parent instead of retrying); stream `awk` — rerun it as the leading command.',
  sort: "harmless bare — rerun as the command head so the interceptor sees it.",
  uniq: "harmless bare — rerun as the command head so the interceptor sees it.",
  wc: "harmless bare — rerun as the command head so the interceptor sees it.",
  diff: "harmless bare — rerun as the command head so the interceptor sees it.",
};
const DEFAULT_TOOL_FIX =
  "use the dedicated harness tool for this binary (read/grep/glob/edit per agent/config.yml bashInterceptor).";

const WRITE_TARGET_FIX =
  "redirect into an in-root `.tmp/` scratch path; for existing out-of-root files use the native `edit` tool; installs go through the project installer.";

const INTERPRETER_FIX =
  "write the code to a re-executable script — native `write` into an in-root `./.tmp/` dir — then run it via bash: `python ./.tmp/x.py` or `bun ./.tmp/x.ts`.";

/** Collapse whitespace and bound the evidence span length. */
function truncSpan(text: string, max = 90): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** Append matched-span + fix evidence to a static reason base. */
function withEvidence(base: string, matched: string, seg: string, fix: string): string {
  return `${base}\nmatched: \`${truncSpan(matched)}\` in segment \`${truncSpan(seg)}\`\nfix: ${fix}`;
}

/** Full git-mutating block message for one matched subcommand. */
function gitReason(sub: string, seg: string): string {
  const label = sub.startsWith("-") ? `branch ${sub}` : `git ${sub}`;
  const fix = GIT_FIX[sub] ?? (sub.startsWith("config") ? GIT_CONFIG_FIX : GIT_BRANCH_FIX);
  return withEvidence(GIT_MUTATING_REASON, label, seg, fix);
}

/**
 * Test a single segment for git mutating subcommands after normalizing
 * chain-prefix (`cd … && …`) and git global-option prefixes
 * (`git -C /repo push …`). When the normalization yields an empty string,
 * the segment was purely chain-prefix noise — fall through.
 */
const GIT_MUTATING_RE = new RegExp(GIT_MUTATING);

/** Extract `git <sub>` from any of the four invocation forms in `text`. */
const GIT_INVOCATION_REGEXES = [COMMAND_GIT, BUILTIN_GIT, SHELL_C_GIT, FULL_PATH_GIT];

function extractGitSub(text: string): string | undefined {
  for (const re of GIT_INVOCATION_REGEXES) {
    const sub = re.exec(text)?.[1];
    if (sub) return sub;
  }
  return undefined;
}

/** Run one normalized variant of `seg` through the git-mutating check; first hit wins. */
function gitReasonForNormalized(text: string, seg: string, inChain: boolean): string | undefined {
  const direct = extractGitSub(text);
  if (direct) return gitReason(direct, seg);
  const bareSub = GIT_MUTATING_RE.exec(text)?.[1];
  if (bareSub && inChain) return gitReason(bareSub, seg);
  return undefined;
}

/** After chain-prefix stripping, look for git subcommands in both forms. */
function gitReasonForDeChained(
  deChained: string,
  seg: string,
  inChain: boolean,
): string | undefined {
  const reason = gitReasonForNormalized(deChained, seg, inChain);
  if (reason) return reason;
  // `git -C /repo push …` — global-option prefix breaks `\bgit\s+push` adjacency;
  // only flag when the prefix was actually stripped.
  const deGitOpt = stripGitOptionPrefix(deChained);
  if (!deGitOpt || deGitOpt === deChained) return undefined;
  const optSub = GIT_MUTATING_RE.exec(deGitOpt)?.[1] ?? FULL_PATH_GIT.exec(deGitOpt)?.[1];
  return optSub ? gitReason(optSub, seg) : undefined;
}
function gitMutatingForSegment(seg: string, inChain: boolean): string | undefined {
  if (!seg || seg.startsWith("#")) return undefined;
  const orig = gitReasonForNormalized(seg, seg, inChain);
  if (orig) return orig;
  // Chain-prefix hides `git` from bashInterceptor's `^` anchor (`cd /repo && git push`).
  // Also `git -C /repo push` is caught via the deGitOpt path inside the helper.
  return gitReasonForDeChained(stripChainPrefix(seg), seg, inChain);
}

export function gitMutatingReason(cmd: string): string | undefined {
  if (!cmd || cmd.startsWith("#")) return undefined;
  const segments = splitCommandSegments(cmd);
  const inChain = segments.length > 1;
  // No separators present — single-command path; preserve the existing fast
  // path (avoids the segment-split cost in the common case) and the
  // single-segment semantic (raw `git push` is bashInterceptor's job, not
  // the evasion guard's — we only escalate on chain-prefix / global-option
  // disguises).
  if (!inChain) {
    const only = segments[0] ?? cmd;
    return gitMutatingForSegment(only, false);
  }
  for (const seg of segments) {
    const reason = gitMutatingForSegment(seg, true);
    if (reason) return reason;
  }
  return undefined;
}

// ---- commit-identity override guard ----------------------------------------
//
// Authorship is not a tool-level convenience: a silent `--author`/env/`-c`
// override forges attribution (the loop-lore incident: 26 `dev` commits landed
// as `gate <gate@example.com>`). The shapes below rewrite the commit identity
// for the invocation and are blocked on every evasion reach:
//   - `git commit --author=…` (option anywhere in the commit argv)
//   - leading identity env, including through `export` (`export FOO=x && git
//     commit` persists FOO into the session shell, poisoning later commits)
//   - `git -c user.name=…/user.email=…`
//   - the env config-injection family: `EMAIL` (honoured when user.email is
//     unset), `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_<n>`/`GIT_CONFIG_VALUE_<n>`,
//     `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM` (point
//     the config read at an attacker-chosen file), and `GIT_COMMITTER_DATE`
//     (aligned with the already-blocked `GIT_AUTHOR_DATE`)
//   - identity patterns inside quoted payloads of history rewrites (`git
//     rebase --exec '…'`, `git filter-branch --env-filter '…'`) — a payload
//     of pure `--reset-author` amend carries no override pattern and stays
//     allowed by design
// `git commit --amend --reset-author` stays identity-allowed — it is the
// sanctioned correction path (the separate git-mutating history gate still
// owns plain `--amend`). Read-only git (`git log --author=<x>` filters,
// `git config --get user.name`) stays allowed. The .githooks identity gate
// (pre-commit/commit-msg) re-checks the RESOLVED identity at commit time —
// this guard stops the tool call, the hooks stop the commit.

export const IDENTITY_OVERRIDE_REASON =
  "git commit identity override (`--author`, `GIT_AUTHOR_*`/`GIT_COMMITTER_*`/`EMAIL`/`GIT_CONFIG_*` env, or " +
  "`git -c user.name|user.email`) silently rewrites authorship/attribution. Identity overrides " +
  "require the user's explicit consent — state the exact author/email and stop; do not silently " +
  "rewrite authorship.";

const IDENTITY_OVERRIDE_FIX =
  "commit with the repo-configured identity; if a different author is genuinely required, ask the " +
  "user (state the exact name/email) — do not silently rewrite authorship. Correcting an " +
  "already-made commit is `git commit --amend --reset-author --no-edit`, run by the user (agents: ask).";

/** Env vars that set the commit author/committer for the invocation. */
const IDENTITY_ENV_KEYS: Record<string, true> = {
  GIT_AUTHOR_NAME: true,
  GIT_AUTHOR_EMAIL: true,
  GIT_AUTHOR_DATE: true,
  GIT_COMMITTER_NAME: true,
  GIT_COMMITTER_EMAIL: true,
  GIT_COMMITTER_DATE: true,
  GIT_CONFIG_COUNT: true,
  GIT_CONFIG_PARAMETERS: true,
  GIT_CONFIG_GLOBAL: true,
  GIT_CONFIG_SYSTEM: true,
};
/** Generic-name env keys that are identity overrides only on a git reach. */
const IDENTITY_ENV_GIT_ONLY_KEYS: Record<string, true> = { EMAIL: true };
/** Git config keys that rewrite the commit identity. */
const IDENTITY_CONFIG_KEY_RE = /^user\.(?:name|email)=/;
/** Leading wrappers skipped before an inline env assignment (`export` persists). */
const IDENTITY_ENV_WRAPPER_RE = /^(?:sudo|env|nohup|command|builtin|export)$/;

/**
 * Whether `key` rewrites commit identity beyond the fixed IDENTITY_ENV_KEYS
 * map: the config-index triple (`GIT_CONFIG_KEY_0`/`GIT_CONFIG_VALUE_0`…).
 */
function isIdentityEnvKey(key: string): boolean {
  return IDENTITY_ENV_KEYS[key] === true || /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key);
}

/** Shape 1: `git commit … --author[=| ]…` (option anywhere in the commit argv). */
function commitAuthorOverride(tokens: string[]): string | undefined {
  const gitIdx = tokens.findIndex((t) => t === "git" || t.endsWith("/git"));
  if (gitIdx < 0) return undefined;
  const rest = tokens.slice(gitIdx + 1);
  const commitIdx = rest.indexOf("commit");
  if (commitIdx < 0) return undefined;
  return rest.slice(commitIdx + 1).find((t) => t === "--author" || t.startsWith("--author="));
}

/** Shape 2: leading `GIT_AUTHOR_*`/`GIT_COMMITTER_*`/config-index env assignment. */
function identityEnvOverride(tokens: string[], gitPresent: boolean): string | undefined {
  for (const tok of tokens) {
    if (IDENTITY_ENV_WRAPPER_RE.test(tok) || tok.startsWith("-")) continue;
    const eq = tok.indexOf("=");
    if (eq <= 0) return undefined; // first real command token — no assignment prefix
    const key = tok.slice(0, eq);
    if (isIdentityEnvKey(key)) return key;
    // EMAIL is a generic variable name honoured by non-git tools too — it is
    // an identity override only when the segment actually invokes git.
    if (IDENTITY_ENV_GIT_ONLY_KEYS[key] === true && gitPresent) return key;
  }
  return undefined;
}

/** Shape 3: `git -c user.name=…` / `git -c user.email=…` one-shot identity override. */
function identityConfigOverride(tokens: string[]): string | undefined {
  const gitIdx = tokens.findIndex((t) => t === "git" || t.endsWith("/git"));
  if (gitIdx < 0) return undefined;
  const rest = tokens.slice(gitIdx + 1);
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i] ?? "";
    if (tok === "-c") {
      const next = rest[i + 1] ?? "";
      if (IDENTITY_CONFIG_KEY_RE.test(next)) return `-c ${next.split("=")[0]}`;
      continue;
    }
    if (tok.startsWith("-c") && IDENTITY_CONFIG_KEY_RE.test(tok.slice(2))) {
      return `-c ${tok.slice(2).split("=")[0]}`;
    }
  }
  return undefined;
}

/**
 * Quoted payload flags whose value is shell code git will run later — one
 * atomic token to the outer tokenizers, so the leading-env and `-c` detectors
 * never see the inner assignment. `--exec` belongs to `git rebase`; the
 * four `-filter` flags to `git filter-branch`.
 */
const IDENTITY_PAYLOAD_RE =
  /(?:--exec|--env-filter|--msg-filter|--tree-filter|--index-filter)\s+(?:'([^']*)'|"([^"]*)"|(\S+))/g;

/**
 * Identity overrides smuggled inside those payloads (`git rebase --exec
 * 'GIT_AUTHOR_NAME=x git commit --amend'`). Gated on a git rebase /
 * filter-branch reach so `echo --exec 'GIT_AUTHOR_NAME=x'` stays benign.
 */
function identityPayloadOverride(seg: string): { matched: string } | undefined {
  const reach =
    (/\bgit\b[^\n]*\brebase\b/.test(seg) && /--exec\b/.test(seg)) ||
    (/\bgit\b[^\n]*\bfilter-branch\b/.test(seg) && /--(?:env|msg|tree|index)-filter\b/.test(seg));
  if (!reach) return undefined;
  IDENTITY_PAYLOAD_RE.lastIndex = 0;
  for (const m of seg.matchAll(IDENTITY_PAYLOAD_RE)) {
    const flag = (m[0].match(/^\S+/) ?? [""])[0] ?? "";
    const payload = m[1] ?? m[2] ?? m[3] ?? "";
    if (payload && identityOverrideForSegment(payload)) {
      return { matched: `${flag} '${payload}'` };
    }
  }
  return undefined;
}

/** First identity-override shape present in one segment, or undefined. */
function identityOverrideForSegment(seg: string): { matched: string } | undefined {
  const tokens = words(seg);
  if (tokens.length === 0) return undefined;
  const gitPresent = tokens.some((t) => t === "git" || t.endsWith("/git"));
  const envKey = identityEnvOverride(tokens, gitPresent);
  if (envKey) return { matched: `${envKey}=` };
  const author = commitAuthorOverride(tokens);
  if (author) return { matched: author };
  const cfg = identityConfigOverride(tokens);
  if (cfg) return { matched: cfg };
  return undefined;
}

/**
 * Block silent commit-identity overrides (`--author`, `GIT_AUTHOR_*`/
 * `GIT_COMMITTER_*` env, `git -c user.name|user.email`) on every evasion reach.
 */
export function identityOverrideReason(cmd: string): string | undefined {
  if (!cmd || cmd.startsWith("#")) return undefined;
  for (const seg of splitCommandSegments(cmd)) {
    const hit = identityOverrideForSegment(seg);
    if (hit) {
      return withEvidence(IDENTITY_OVERRIDE_REASON, hit.matched, seg, IDENTITY_OVERRIDE_FIX);
    }
    const payload = identityPayloadOverride(seg);
    if (payload) {
      return withEvidence(IDENTITY_OVERRIDE_REASON, payload.matched, seg, IDENTITY_OVERRIDE_FIX);
    }
  }
  return undefined;
}

/**
 * Non-git evasion paths — chained-prefix `cd /repo && <INTERCEPTED>` hiding
 * the intercepted binary from bashInterceptor's `^\s*<bin>\s+` anchor, plus
 * `command`/`builtin`/`bash -c`/full-path evasion wrappers on INTERCEPTED.
 *
 * Wrapper-prefix strip (`env` / `sudo` / `nohup`, with optional args) is
 * applied after `stripChainPrefix` so `cd /repo && env cat /etc/passwd`
 * reduces to `cat /etc/passwd` and trips `INTERCEPTED_TOKEN_RE` on the
 * second pass. Mirrors the inner-prefix logic in SHELL_C but applied at
 * the chain-prefix layer for the `cd /repo && wrapper <bin>` shape.
 */
// Short flags known to take a separate value token (consumed together with
// the value). Stays narrow: `-u`/`-g` (sudo user/group), `-E`/`-U` (env).
// Other short flags (`-i`) take no value and must not consume the next token.
const VALUE_TAKING_SHORT_FLAGS = new Set(["u", "g", "E", "U"]);

/**
 * Strip a leading `sudo`/`env`/`nohup` wrapper (and its flag/arg prefixes)
 * so the remainder starts with the binary the wrapper is invoking. Returns
 * the original segment unchanged when the wrapper does NOT precede an
 * INTERCEPTED binary — `env VAR=val /etc/passwd` is benign and should not be
 * flattened to `/etc/passwd`. Used after `stripChainPrefix` so
 * `cd /repo && env cat /etc/passwd` reduces to `cat /etc/passwd` and trips
 * `INTERCEPTED_TOKEN_RE` on the second pass.
 */
/** Tokenize whitespace-separated tokens (no shell parsing). */
function tokenize(tail: string): string[] {
  const tokens: string[] = [];
  const re = /(\s+)|(\S+)/g;
  let tm: RegExpExecArray | null = re.exec(tail);
  while (tm !== null) {
    if (tm[2]) tokens.push(tm[2]);
    tm = re.exec(tail);
  }
  return tokens;
}

/**
 * Walk `tokens` until an INTERCEPTED binary is found; track consumed
 * positions so the caller can slice the wrapper+flag prefix off the front.
 * Returns the token index where the intercepted binary lives (consumed
 * prefix is `tokens[0..i]`).
 */
function findInterceptedIndex(tokens: string[]): number {
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i] ?? "";
    if (INTERCEPTED.has(tok)) return i;
    const sm = /^(-[a-zA-Z])$/.exec(tok);
    if (sm && VALUE_TAKING_SHORT_FLAGS.has((sm[1] ?? "").slice(1))) {
      const next = tokens[i + 1];
      if (next && !next.startsWith("-") && !INTERCEPTED.has(next)) {
        i += 2;
        continue;
      }
    }
    i++;
  }
  return -1;
}

/** Sum the character widths of `tokens[0..count)` plus one separator each. */
function tokensCharWidth(tokens: string[], count: number): number {
  let n = 0;
  for (let k = 0; k < count; k++) n += (tokens[k] ?? "").length + 1;
  return n;
}

function stripWrapperPrefix(seg: string): string {
  const m = seg.match(/^\s*(sudo|env|nohup)\b\s+/);
  if (!m) return seg;
  const tail = seg.slice(m[0].length);
  const tokens = tokenize(tail);
  const i = findInterceptedIndex(tokens);
  if (i < 0) return seg;
  return tail.slice(tokensCharWidth(tokens, i)).trimStart();
}

/**
 * Non-git evasion paths — chained-prefix `cd /repo && <INTERCEPTED>` hiding
 * the intercepted binary from bashInterceptor's `^\s*<bin>\s+` anchor, plus
 * `command`/`builtin`/`bash -c`/full-path evasion wrappers on INTERCEPTED.
 */
/** Detect one of the four INTERCEPTED-binary wrappers in a segment. */
function wrapperHitOn(seg: string): { kind: string; bin: string } | undefined {
  const command = COMMAND_EXEC.exec(seg);
  if (command?.[1]) return { kind: "command", bin: command[1] };
  const builtin = BUILTIN_EXEC.exec(seg);
  if (builtin?.[1]) return { kind: "builtin", bin: builtin[1] };
  const shellC = SHELL_C.exec(seg);
  if (shellC?.[1]) return { kind: "shell-c", bin: shellC[1] };
  const fullPath = FULL_PATH.exec(seg);
  if (fullPath?.[1]) return { kind: "full-path", bin: fullPath[1] };
  return undefined;
}

/** Build a wrapper-form block reason (command/builtin/shell-c/full-path). */
function wrapperReasonFor(kind: string, bin: string, seg: string): string {
  return withEvidence(
    EVASION_REASON,
    bin,
    seg,
    `${WRAPPER_FIX[kind] ?? ""} ${TOOL_FIX[bin] ?? DEFAULT_TOOL_FIX}`.trim(),
  );
}

/** When `seg` chains to an INTERCEPTED binary, return CHAIN_REASON; else undefined. */
function chainEvasionReasonFor(seg: string): string | undefined {
  const deChained = stripChainPrefix(seg);
  // Wrapper-strip too: `cd /repo && env cat …` reduces to `cat …` only
  // after both chain- AND wrapper-prefix removal.
  const deWrapped = stripWrapperPrefix(deChained);
  if (!deWrapped) return undefined;
  const INTERCEPTED_TOKEN_RE = new RegExp(`^\\s*(${BIN_ALT})\\b`);
  const bin = INTERCEPTED_TOKEN_RE.exec(deWrapped)?.[1];
  if (!bin) return undefined;
  return withEvidence(CHAIN_REASON, bin, seg, TOOL_FIX[bin] ?? DEFAULT_TOOL_FIX);
}

/** When `seg` resolves to a wrapper-form evasion (raw or after stripChainPrefix), build the reason. */
function wrapperEvasionReasonFor(seg: string): string | undefined {
  const hit = wrapperHitOn(seg);
  if (hit) return wrapperReasonFor(hit.kind, hit.bin, seg);
  const deChained = stripChainPrefix(seg);
  if (!deChained || deChained === seg) return undefined;
  const chainedHit = wrapperHitOn(deChained);
  if (!chainedHit) return undefined;
  return wrapperReasonFor(chainedHit.kind, chainedHit.bin, seg);
}

function nonGitEvasion(segments: string[]): string | undefined {
  const inChain = segments.length > 1;
  if (inChain) {
    for (const seg of segments) {
      const chainReason = chainEvasionReasonFor(seg);
      if (chainReason) return chainReason;
    }
  }
  for (const seg of segments) {
    const wrapperReason = wrapperEvasionReasonFor(seg);
    if (wrapperReason) return wrapperReason;
  }
  return undefined;
}

/**
 * Unescape shell-quote escapes and strip the outer quote pair, if present.
 */
function extractInner(match: RegExpMatchArray): string {
  const rawInner = (match[3] ?? match[4] ?? match[5] ?? "").replace(/\\(["'\\])/g, "$1");
  return rawInner.replace(/^(['"])(.*)\1$/, "$2");
}

/**
 * Check the un-quoted inner payload of a `<wrapper> -c "…"` invocation for
 * either an INTERCEPTED binary or a git mutating subcommand — both are
 * violations that the outer wrapper would have hidden from the line-anchored
 * bashInterceptor. Returns the block reason, or undefined when benign.
 */
function checkInnerPayload(inner: string): string | undefined {
  const INTERCEPTED_TOKEN_RE = new RegExp(`^\\s*(${BIN_ALT})\\b`);
  for (const seg of splitCommandSegments(inner)) {
    const bin = INTERCEPTED_TOKEN_RE.exec(seg)?.[1];
    if (bin) {
      return withEvidence(EVASION_REASON, bin, seg, TOOL_FIX[bin] ?? DEFAULT_TOOL_FIX);
    }
    const sub = GIT_MUTATING_RE.exec(seg)?.[1];
    if (sub) return gitReason(sub, seg);
  }
  return undefined;
}

/** Is `match[1]` a recognized shell-passthrough wrapper (bash/rtk/xd/…)? */
function isPassthroughWrapper(match: RegExpMatchArray): boolean {
  const wrapper = match[1];
  return !!wrapper && wrapper in SHELL_PASSTHROUGH;
}

/** Recurse into the inner payload of one shell-string-flag match. */
function reasonForShellStringMatch(match: RegExpMatchArray): string | undefined {
  const inner = extractInner(match);
  if (!inner) return undefined;
  // Reuse SHELL_STRING_FLAG + isPassthroughWrapper to spot a second
  // `<wrapper> -c "…"` inside the inner payload — no bespoke parser. Fresh
  // regex per scan: matchAll needs /g and a shared lastIndex would leak.
  for (const nested of inner.matchAll(new RegExp(SHELL_STRING_FLAG, "g"))) {
    if (isPassthroughWrapper(nested)) return NESTED_WRAPPER_REASON;
  }
  return evasionReason(inner) ?? checkInnerPayload(inner);
}

/**
 * Walk the command string for `<wrapper> -c "<inner>"` / `--command "<inner>"`
 * / `-e "<inner>"` / `--eval "<inner>"` shapes where the wrapper is in
 * SHELL_PASSTHROUGH. For each match, recursively run `evasionReason` on the
 * inner payload. If the inner payload would itself be a violation (chain
 * prefix hiding an intercepted binary, git mutating subcommand, etc.) the
 * outer wrapper is also a violation — the wrapper binary replaces bash and
 * so bashInterceptor never sees the inner command.
 *
 * The captured inner payload is unescaped (`\\"` / `\\'` / `\\\\` → the
 * literal char) before recursion so the recursive call sees what bash
 * would actually execute. `bash -c "lean-ctx -c \\"cat\\""` regex-captures
 * `lean-ctx -c \\"cat\\"` (literal backslash-quote); without unescape the
 * bare-intercepted-token check sees `\\"cat\\"` and misses `cat`.
 *
 * Without this, `lean-ctx -c "cd /repo && tail -60 foo.log"` slips past
 * bashInterceptor (tail is chained behind a prefix, not line-anchored) and
 * past SHELL_C (wrapper is `lean-ctx`, not bash/sh/zsh/dash).
 */
function shellStringFlagReason(cmd: string): string | undefined {
  for (const match of cmd.matchAll(new RegExp(SHELL_STRING_FLAG, "g"))) {
    if (!isPassthroughWrapper(match)) continue;
    const reason = reasonForShellStringMatch(match);
    if (reason) return reason;
  }
  return undefined;
}

// ---- out-of-root write-target guard ----------------------------------------
//
// Policy: agents must not write to system folders. The structured `write`
// tool is already gated to in-root `.tmp/` scratch (lean-ctx-native-reroute);
// this closes the same shape arriving through bash: unquoted redirection
// targets (`>`, `>>`, `2>`, `&>`, …) and `tee` file arguments that resolve
// OUTSIDE the project root. `/dev/null`-family sinks and fd dups (`2>&1`)
// are exempt; in-root targets (including `.tmp/` scratch) stay allowed, so
// test pipelines and the installer flow are unaffected. Static-analysis
// limits apply: targets hidden in `$(...)`/process substitution are not
// resolved.

export const WRITE_TARGET_REASON =
  "bash writes outside the project root are blocked — scratch files belong in an in-root `.tmp/` dir; " +
  "for existing out-of-root files use the native `edit` tool, for installs the project installer.";

export const GIT_META_WRITE_REASON =
  "writing `.git/config` (or its lock) from agent flows is blocked — persistent git config is the " +
  "user's to change (ask); the repo-local identity is canonical and the pre-commit identity gate " +
  "verifies it at commit time.";

const GIT_META_WRITE_FIX =
  "never write `.git/config` from any tool; identity corrections go through the user " +
  "(`git commit --amend --reset-author --no-edit`, run by the user or asked for).";

/** True when the resolved path is some repo's `.git/config` (or `.git/config.lock`). */
export function isGitMetaConfigPath(abs: string): boolean {
  return /(?:^|[\\/])\.git[\\/]config(?:\.lock)?$/i.test(abs);
}

/** In-root git-meta config target (`~/repo/.git/config` tilde forms included). */
function isGitMetaConfigTarget(raw: string): boolean {
  const target = raw.startsWith("~") ? resolve(homedir(), raw.slice(1)) : resolve(raw);
  return isGitMetaConfigPath(target);
}

const DEV_SINK_RE = /^\/dev\/(?:null|stdout|stderr|stdin|fd\/\d+)$/;

function outsideRoot(abs: string): boolean {
  const rel = relative(process.cwd(), abs);
  return rel !== "" && (rel.startsWith("..") || isAbsolute(rel));
}

function isBlockedWriteTarget(raw: string): boolean {
  const target = raw.startsWith("~") ? resolve(homedir(), raw.slice(1)) : resolve(raw);
  if (DEV_SINK_RE.test(target)) return false;
  return outsideRoot(target);
}

/** Quote-aware word split of a segment (quotes stripped, escapes resolved). */
function words(seg: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q: string | null = null;
  let i = 0;
  while (i < seg.length) {
    const step = wordsStep(seg, i, q, cur);
    q = step.q;
    cur = step.cur;
    if (step.flushed) out.push(step.flushed);
    i = step.nextI;
  }
  if (cur) out.push(cur);
  return out;
}
type WordsStep = { q: string | null; cur: string; flushed: string | null; nextI: number };

/** Single-character decision in the quote-aware word splitter. */
function wordsStep(seg: string, i: number, qIn: string | null, curIn: string): WordsStep {
  const ch = seg[i] ?? "";
  if (qIn) return wordsInQuote(seg, i, ch, qIn, curIn);
  if (ch === "'" || ch === '"') return { q: ch, cur: curIn, flushed: null, nextI: i + 1 };
  if (ch === "\\" && i + 1 < seg.length) {
    return { q: null, cur: curIn + (seg[i + 1] ?? ""), flushed: null, nextI: i + 2 };
  }
  if (/\s/.test(ch)) {
    return { q: null, cur: "", flushed: curIn || null, nextI: i + 1 };
  }
  return { q: null, cur: curIn + ch, flushed: null, nextI: i + 1 };
}

/** Inside a quoted run: closing quote ends it, anything else is literal. */
function wordsInQuote(_seg: string, i: number, ch: string, q: string, curIn: string): WordsStep {
  if (ch === q) return { q: null, cur: curIn, flushed: null, nextI: i + 1 };
  return { q, cur: curIn + ch, flushed: null, nextI: i + 1 };
}

/** Step `i` past a quoted region (single/double quotes) starting at `seg[i]`. */
function skipQuotedRegion(seg: string, i: number): number {
  const q = seg[i];
  if (q !== "'" && q !== '"') return i;
  let k = i + 1;
  while (k < seg.length && seg[k] !== q) k++;
  return k + 1;
}

/** Read one shell word starting at `seg[j]`; returns `[word, newIndex]`. */
function readRedirectWord(seg: string, j: number): [string, number] {
  let word = "";
  let q: string | null = null;
  let k = j;
  while (k < seg.length) {
    const c = seg[k] ?? "";
    if (q) {
      if (c === q) q = null;
      else word += c;
      k++;
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      k++;
      continue;
    }
    if (/\s/.test(c) || ";|&<>".includes(c)) break;
    word += c;
    k++;
  }
  return [word, k];
}

/**
 * From index `i` (already on `>`), parse the redirection op (`>>`/`>`/`&>`/
 * `2>&-`/`>&1`) and the following target word (if any). Returns
 * `[target, newIndex]` — `target` is empty when the redirect is an fd dup
 * or has no word to read.
 */
function parseOneRedirect(seg: string, i: number): [string, number] {
  let j = i + 1;
  if (seg[j] === ">") j++;
  if (seg[j] === "&") {
    const after = seg[j + 1] ?? "";
    if (/\d/.test(after) || after === "-") {
      return ["", j + 2]; // fd dup — no filesystem target
    }
    j++; // `&>file` — both streams into a file
  }
  while (j < seg.length && /\s/.test(seg[j] ?? "")) j++;
  const [word, k] = readRedirectWord(seg, j);
  return [word, k];
}

/**
 * Unquoted redirection write targets in one command segment:
 * `>f` `>>f` `2>f` `&>f` `1>>f`. Quoted `>` chars never match; fd dups
 * (`>&1`, `2>&-`) are skipped — they never touch the filesystem.
 */
function redirectTargets(seg: string): string[] {
  const targets: string[] = [];
  let i = 0;
  while (i < seg.length) {
    const ch = seg[i];
    if (ch === "'" || ch === '"') {
      i = skipQuotedRegion(seg, i);
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch !== ">") {
      i++;
      continue;
    }
    const [word, next] = parseOneRedirect(seg, i);
    if (word) targets.push(word);
    i = Math.max(next, i + 1);
  }
  return targets;
}

/** Scan one segment for any redirection write target landing outside the root. */
function redirectWriteReasonFor(seg: string): string | undefined {
  for (const target of redirectTargets(seg)) {
    if (isGitMetaConfigTarget(target)) {
      return withEvidence(GIT_META_WRITE_REASON, target, seg, GIT_META_WRITE_FIX);
    }
    if (isBlockedWriteTarget(target)) {
      return withEvidence(WRITE_TARGET_REASON, target, seg, WRITE_TARGET_FIX);
    }
  }
  return undefined;
}

/** Scan one segment for any `tee <file>` argument landing outside the root. */
function teeWriteReasonFor(seg: string): string | undefined {
  const tokens = words(seg);
  const teeIdx = tokens.findIndex((t) => t === "tee" || t.endsWith("/tee"));
  if (teeIdx < 0) return undefined;
  for (const tok of tokens.slice(teeIdx + 1)) {
    if (tok.startsWith("-")) continue;
    if (isGitMetaConfigTarget(tok)) {
      return withEvidence(GIT_META_WRITE_REASON, tok, seg, GIT_META_WRITE_FIX);
    }
    if (isBlockedWriteTarget(tok)) {
      return withEvidence(WRITE_TARGET_REASON, tok, seg, WRITE_TARGET_FIX);
    }
  }
  return undefined;
}

/**
 * Block bash file writes landing outside the project root: redirection
 * targets and `tee` file arguments. Complements the `write`-tool gate —
 * without this, `echo x > ~/file` smuggles the same write past it.
 */
export function bashWriteReason(cmd: string): string | undefined {
  for (const seg of splitCommandSegments(cmd)) {
    const redirect = redirectWriteReasonFor(seg);
    if (redirect) return redirect;
    const tee = teeWriteReasonFor(seg);
    if (tee) return tee;
  }
  return undefined;
}

export const INTERPRETER_INLINE_REASON =
  "inline interpreter code (`-c`/`-e`/`--eval`/heredoc-to-stdin) bypasses the disabled `eval` tooling — " +
  "write a re-executable script under an in-root `.tmp/` dir and run it " +
  "(`python .tmp/x.py`, `bun .tmp/x.ts`)";

/** Interpreters whose inline-code / stdin modes are gated by the eval policy. */
const INTERPRETERS = new Set([
  "python",
  "python3",
  "node",
  "bun",
  "deno",
  "tsx",
  "ts-node",
  "perl",
  "ruby",
]);

/** Wrappers skipped before the interpreter token; `timeout` consumes a duration. */
const INTERP_WRAPPERS = new Set(["sudo", "env", "nohup", "nice", "time", "timeout"]);

/** Short flags whose NEXT token is a value, not the program operand. */
const INTERP_VALUE_FLAGS = new Set(["-m", "-W", "-X", "--input-type"]);

/**
 * Short-flag clusters that carry inline code. `-c`/`-e` plus perl/ruby
 * combined forms (`-pe`, `-ne`); node/bun hosts add `-p`/`--print`, which
 * evaluate an expression (perl's `-p` is a loop flag, not code — excluded).
 */
function inlineFlagsFor(head: string): (token: string) => boolean {
  const jsHost = head === "node" || head === "bun" || head === "tsx" || head === "ts-node";
  return (token) =>
    token === "--eval" ||
    token === "--command" ||
    token === "--exec" ||
    (jsHost && (token === "-p" || token === "--print")) ||
    /^-[a-zA-Z]*[ce]$/.test(token);
}
/**
 * One segment is an interpreter reading inline code: flag-based (`-c`/`-e`/
 * `--eval` before the program operand), heredoc-to-stdin (`interp … <<`),
 * stdin dash (`interp -`), or a bare interpreter (stdin/REPL mode, so a
 * piped `echo x | python` is caught — the segment split keeps pipe stages).
 * deno's `eval` is a subcommand, not a flag.
 */
function interpreterInlineForSegment(seg: string): boolean {
  const tokens = words(seg);
  const headIdx = skipInterpWrappers(tokens);
  if (headIdx >= tokens.length) return false;
  const head = tokens[headIdx];
  if (head === undefined || !INTERPRETERS.has(head)) return false;
  if (head === "deno" && tokens[headIdx + 1] === "eval") return true;
  return looksLikeInlineCode(tokens, headIdx, inlineFlagsFor(head));
}

/** Skip leading `sudo`/`env`/`timeout …`/etc. before the interpreter token. */
function skipInterpWrappers(tokens: string[]): number {
  let i = 0;
  while (i < tokens.length && tokens[i] !== undefined && INTERP_WRAPPERS.has(tokens[i] as string)) {
    const tok = tokens[i] as string;
    i += 1;
    if (tok === "timeout") i += 1; // consume the duration value
  }
  return i;
}

/** Walk interpreter-relative tokens for inline-code shapes. */
function looksLikeInlineCode(
  tokens: string[],
  headIdx: number,
  inlineFlag: (token: string) => boolean,
): boolean {
  let valueNext = false;
  for (const token of tokens.slice(headIdx + 1)) {
    if (valueNext) {
      valueNext = false;
      continue;
    }
    if (token === "--") return false;
    if (inlineFlag(token)) return true;
    if (token === "-" || token.startsWith("<")) return true;
    if (!token.startsWith("-")) return false; // script/module operand — file-based run
    valueNext = INTERP_VALUE_FLAGS.has(token);
  }
  return tokens.length === headIdx + 1; // bare interpreter → stdin/REPL mode
}
/**
 * eval-policy guard: no inline interpreter code anywhere in the command —
 * chained-prefix segments (`cd x && python -c …`) included via
 * splitCommandSegments, `bash -c "python -c …"` inners via the recursive
 * evasionReason evaluation in shellStringFlagReason.
 */
export function interpreterInlineReason(cmd: string): string | undefined {
  if (!cmd || cmd.startsWith("#")) return undefined;
  for (const seg of splitCommandSegments(cmd)) {
    if (interpreterInlineForSegment(seg)) {
      return withEvidence(INTERPRETER_INLINE_REASON, "inline-code flag", seg, INTERPRETER_FIX);
    }
  }
  return undefined;
}

/**
 * True when `raw` resolves to the bash tool's own cwd (session cwd: repo root
 * or worktree). Strips surrounding quotes, expands a leading `~` via
 * `homedir()` (mirroring `isBlockedWriteTarget`), then `resolve()`s against
 * `process.cwd()`. False on empty input or any throw. Never throws.
 */
function sameDirAsCwd(raw: string): boolean {
  try {
    let target = raw.trim();
    if (!target) return false;
    if (
      target.length >= 2 &&
      ((target.startsWith('"') && target.endsWith('"')) ||
        (target.startsWith("'") && target.endsWith("'")))
    ) {
      target = target.slice(1, -1);
    }
    if (!target) return false;
    const abs = target.startsWith("~") ? resolve(homedir(), target.slice(1)) : resolve(target);
    return abs === process.cwd();
  } catch {
    return false;
  }
}

export const REDUNDANT_CWD_REASON =
  "redundant cwd routing: bash already runs in the session cwd (repo root or worktree) — " +
  "re-stating it with a `cd`/`-C`/`--git-dir`/`--work-tree`/`GIT_DIR`/path-routing flag hides the real " +
  "command from interception/review.";

const REDUNDANT_CWD_FIX =
  "drop the flag/prefix/env, run the bare command; deliberate cross-repo routing stays allowed.";

/** `cd <path>` / `pushd <path>` head; group 1 is the (possibly quoted) path. */
const CD_PREFIX_RE = /^\s*(?:cd|pushd)(?:\s+-|\s+--)?\s+("[^"]*"|'[^']*'|\S+)/;
/** `git -C <path>` space form (quote-aware); group 1 is the path. */
const GIT_CWD_C_RE = /\bgit\s+-C\s+("[^"]*"|'[^']*'|\S+)/;
/** `git --git-dir=<p>` / `--work-tree=<p>` (quote-aware); group 1 is the value. */
const GIT_DIR_EQ_RE = /--git-dir=("[^"]*"|'[^']*'|\S+)/;
const WORK_TREE_EQ_RE = /--work-tree=("[^"]*"|'[^']*'|\S+)/;
/** Inline `GIT_DIR=<p>` / `GIT_WORK_TREE=<p>`: leading assignment or after `env`. */
const GIT_DIR_ENV_RE = /(?:^|\s)(?:env\s+)?GIT_DIR=("[^"]*"|'[^']*'|\S+)/;
const GIT_WORK_TREE_ENV_RE = /(?:^|\s)(?:env\s+)?GIT_WORK_TREE=("[^"]*"|'[^']*'|\S+)/;
/** Generic `<bin> --flag <path>` / `--flag=<path>` path-routing flags. */
const ROUTING_FLAG_RE =
  /--(cwd|workdir|work-dir|directory|dir|prefix)(?:=("[^"]*"|'[^']*'|\S+)|\s+("[^"]*"|'[^']*'|\S+))/;
/** Bare `-C <path>` on non-git binaries (quote-aware); group 1 is the path. */
const BARE_C_RE = /(?:^|\s)-C\s+("[^"]*"|'[^']*'|\S+)/;

/** True when `raw` resolves to `<cwd>/.git` (the `--git-dir`/`GIT_DIR` repo-dir form). */
function isCwdDotGit(raw: string): boolean {
  try {
    let target = raw.trim();
    if (
      target.length >= 2 &&
      ((target.startsWith('"') && target.endsWith('"')) ||
        (target.startsWith("'") && target.endsWith("'")))
    ) {
      target = target.slice(1, -1);
    }
    if (!target) return false;
    const abs = target.startsWith("~") ? resolve(homedir(), target.slice(1)) : resolve(target);
    return abs === resolve(process.cwd(), ".git");
  } catch {
    return false;
  }
}

/** `cd`/`pushd` chained prefix; only meaningful when a successor segment follows. */
function cdPrefixHit(seg: string, hasSuccessor: boolean): string | undefined {
  if (!hasSuccessor) return undefined;
  const cd = CD_PREFIX_RE.exec(seg);
  if (cd?.[1] !== undefined && sameDirAsCwd(cd[1])) {
    return withEvidence(REDUNDANT_CWD_REASON, cd[0].trim(), seg, REDUNDANT_CWD_FIX);
  }
  return undefined;
}

/** `git -C <path>` space form. */
function gitCFlagHit(seg: string): string | undefined {
  const cFlag = GIT_CWD_C_RE.exec(seg);
  if (cFlag?.[1] !== undefined && sameDirAsCwd(cFlag[1])) {
    return withEvidence(REDUNDANT_CWD_REASON, cFlag[0].trim(), seg, REDUNDANT_CWD_FIX);
  }
  return undefined;
}

/** `--git-dir=<p>` plus inline `GIT_DIR=<p>` env form; both accept `<cwd>` or `<cwd>/.git`. */
function gitDirEqHit(seg: string): string | undefined {
  const gitDir = GIT_DIR_EQ_RE.exec(seg);
  if (gitDir?.[1] !== undefined && (sameDirAsCwd(gitDir[1]) || isCwdDotGit(gitDir[1]))) {
    return withEvidence(REDUNDANT_CWD_REASON, gitDir[0].trim(), seg, REDUNDANT_CWD_FIX);
  }
  const gitDirEnv = GIT_DIR_ENV_RE.exec(seg);
  if (gitDirEnv?.[1] !== undefined && (sameDirAsCwd(gitDirEnv[1]) || isCwdDotGit(gitDirEnv[1]))) {
    return withEvidence(REDUNDANT_CWD_REASON, gitDirEnv[0].trim(), seg, REDUNDANT_CWD_FIX);
  }
  return undefined;
}

/** `--work-tree=<p>` plus inline `GIT_WORK_TREE=<p>` env form. */
function workTreeEqHit(seg: string): string | undefined {
  const workTree = WORK_TREE_EQ_RE.exec(seg);
  if (workTree?.[1] !== undefined && sameDirAsCwd(workTree[1])) {
    return withEvidence(REDUNDANT_CWD_REASON, workTree[0].trim(), seg, REDUNDANT_CWD_FIX);
  }
  const workTreeEnv = GIT_WORK_TREE_ENV_RE.exec(seg);
  if (workTreeEnv?.[1] !== undefined && sameDirAsCwd(workTreeEnv[1])) {
    return withEvidence(REDUNDANT_CWD_REASON, workTreeEnv[0].trim(), seg, REDUNDANT_CWD_FIX);
  }
  return undefined;
}

/** Generic `<bin> --flag <path>` / `--flag=<path>` path-routing flags. */
function routingFlagHit(seg: string): string | undefined {
  const routing = ROUTING_FLAG_RE.exec(seg);
  if (routing) {
    const value = routing[2] ?? routing[3];
    if (value !== undefined && sameDirAsCwd(value)) {
      return withEvidence(REDUNDANT_CWD_REASON, routing[0].trim(), seg, REDUNDANT_CWD_FIX);
    }
  }
  return undefined;
}

/** Bare `-C <path>` on non-git binaries (keeps the non-git guard). */
function bareCHit(seg: string): string | undefined {
  if (/\bgit\b/.test(seg)) return undefined;
  const bareC = BARE_C_RE.exec(seg);
  if (bareC?.[1] !== undefined && sameDirAsCwd(bareC[1])) {
    return withEvidence(REDUNDANT_CWD_REASON, bareC[0].trim(), seg, REDUNDANT_CWD_FIX);
  }
  return undefined;
}

/** Check one segment for redundant-cwd routing; first hit wins. */
function redundantCwdForSegment(seg: string, hasSuccessor: boolean): string | undefined {
  return (
    cdPrefixHit(seg, hasSuccessor) ??
    gitCFlagHit(seg) ??
    gitDirEqHit(seg) ??
    workTreeEqHit(seg) ??
    routingFlagHit(seg) ??
    bareCHit(seg)
  );
}

/**
 * Redundant-cwd guard: block path-routing flags/prefixes that merely re-state
 * the bash tool's own cwd. Fail-open (try/catch → undefined).
 */
export function redundantCwdReason(cmd: string): string | undefined {
  try {
    if (!cmd || cmd.startsWith("#")) return undefined;
    const segments = splitCommandSegments(cmd);
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i] ?? "";
      const hit = redundantCwdForSegment(seg, i < segments.length - 1);
      if (hit) return hit;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function evasionReason(cmd: string): string | undefined {
  if (!cmd || cmd.startsWith("#")) return undefined;
  const shellFlag = shellStringFlagReason(cmd);
  if (shellFlag) return shellFlag;
  const identity = identityOverrideReason(cmd);
  if (identity) return identity;
  const git = gitMutatingReason(cmd);
  if (git) return git;
  const write = bashWriteReason(cmd);
  if (write) return write;
  const inline = interpreterInlineReason(cmd);
  if (inline) return inline;
  const segments = splitCommandSegments(cmd);
  const nonGit = nonGitEvasion(segments);
  if (nonGit) return nonGit;
  return redundantCwdReason(cmd);
}
/**
 * MCP reach of the identity guard: lean-ctx's `ctx_shell`/`ctx_execute` take a
 * command plus an `env` map, so an identity override routed through them
 * never touches the bash tool this file's other detectors cover. Same policy,
 * same keys — checked on the tool input instead of the line.
 */
export function mcpIdentityReason(
  toolName: string,
  input: Record<string, unknown>,
): string | undefined {
  if (!/ctx_(?:shell|execute)$/.test(toolName)) return undefined;
  const command = String(input.command ?? input.code ?? "");
  const reason = identityOverrideReason(command);
  if (reason) return reason;
  const env = input.env;
  if (env && typeof env === "object" && !Array.isArray(env)) {
    const gitPresent = /(?:^|[\s;&|])git(?:\s|$)/.test(command);
    for (const [key, value] of Object.entries(env as Record<string, unknown>)) {
      // EMAIL is an identity override only on a git reach (same rule as inline).
      const emailOk = key === "EMAIL" && !gitPresent;
      const identityKey = isIdentityEnvKey(key) || key in IDENTITY_ENV_GIT_ONLY_KEYS;
      if (identityKey && !emailOk) {
        return withEvidence(
          IDENTITY_OVERRIDE_REASON,
          `${key}=${String(value)}`,
          `${toolName} env`,
          IDENTITY_OVERRIDE_FIX,
        );
      }
    }
  }
  return undefined;
}

/** @public — omp host loads this hook by path and calls the default export; no in-repo importer exists. */
export default function (pi: HookAPI): void {
  pi.on("tool_call", (event) => {
    if (event.toolName === "bash") {
      const command = String(event.input?.command ?? "");
      const reason = evasionReason(command);
      if (!reason) return;
      return { block: true, reason };
    }
    const mcp = mcpIdentityReason(event.toolName, event.input ?? {});
    if (mcp) return { block: true, reason: mcp };
    return undefined;
  });
}
