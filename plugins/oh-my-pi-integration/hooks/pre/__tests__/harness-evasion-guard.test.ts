// Test cases for the harness-evasion guard (pre-hook).
//
// Coverage matrix:
//   - command/builtin/bash -c/full-path wrappers over INTERCEPTED binaries
//     (ls/cat/grep/find/etc.) are blocked.
//   - `git push`/`git stash`/`git reset --hard`/`git clean -fd`/
//     `git branch -D`/`git commit --amend` on all four evasion forms are
//     blocked; read-only git stays allowed.
//   - Pathspec-scoped `git stash push -- <files>` is allowed.
//   - CHAINED PREFIXES: `cd /repo && git push …`, `set -e; git push`,
//     `cd a || git reset --hard` are blocked (the existing `bash -c "cd &&"`
//     guard still passes — this closes the unwrapped-shell gap).
//   - `git` GLOBAL-OPTION PREFIXES: `git -C /repo push …`,
//     `git -c safe.directory='*' push …`, `git --git-dir=/x/.git stash`,
//     `git --work-tree=/x push …` are blocked even though `git <subcmd>`
//     adjacency is broken by the option.
//   - COMMIT-IDENTITY OVERRIDES: `git commit --author=…`, leading
//     `GIT_AUTHOR_*`/`GIT_COMMITTER_*` env assignments (including through
//     `export`), `EMAIL` on a git reach, the `GIT_CONFIG_COUNT`/`KEY_n`/
//     `VALUE_n` env triple, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_GLOBAL`/
//     `GIT_CONFIG_SYSTEM`, and `git -c user.name|user.email` are blocked on
//     all reaches (silent authorship rewrite); identity payloads inside
//     `rebase --exec`/`filter-branch --*-filter` quotes are blocked; the MCP
//     `ctx_shell`/`ctx_execute` reach is covered via mcpIdentityReason;
//     read-only identity inspection
//     (`git log --author=…`, `git config --get user.name`) stays allowed.
//   - `.git/config`/`.git/config.lock` are blocked write targets even in-root
//     (identity is repo-configured; persistent config is the user's).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bashWriteReason,
  CHAIN_REASON,
  EVASION_REASON,
  evasionReason,
  GIT_META_WRITE_REASON,
  GIT_MUTATING_REASON,
  gitMutatingReason,
  IDENTITY_OVERRIDE_REASON,
  INTERPRETER_INLINE_REASON,
  identityOverrideReason,
  interpreterInlineReason,
  mcpIdentityReason,
  NESTED_WRAPPER_REASON,
  REDUNDANT_CWD_REASON,
  redundantCwdReason,
  splitCommandSegments,
  stripChainPrefix,
  stripGitOptionPrefix,
  WRITE_TARGET_REASON,
} from "../harness-evasion-guard";

describe("splitCommandSegments", () => {
  test("returns the input as one segment when no separators exist", () => {
    expect(splitCommandSegments("git status")).toEqual(["git status"]);
    expect(splitCommandSegments("ls -la")).toEqual(["ls -la"]);
  });

  test("splits on &&, ||, ;, |, and \\n", () => {
    expect(splitCommandSegments("cd /a && git status")).toEqual(["cd /a", "git status"]);
    expect(splitCommandSegments("cd /a ; git status")).toEqual(["cd /a", "git status"]);
    expect(splitCommandSegments("cd /a || git status")).toEqual(["cd /a", "git status"]);
    expect(splitCommandSegments("cd /a | git status")).toEqual(["cd /a", "git status"]);
    expect(splitCommandSegments("cd /a\n  git status")).toEqual(["cd /a", "git status"]);
  });

  test("respects single- and double-quoted regions", () => {
    expect(splitCommandSegments("echo 'a && b' && git push")).toEqual([
      "echo 'a && b'",
      "git push",
    ]);
    expect(splitCommandSegments(`echo "a; b" && git push`)).toEqual([`echo "a; b"`, "git push"]);
    expect(splitCommandSegments("cmd \"arg='val'\" && cat x")).toEqual([
      `cmd "arg='val'"`,
      "cat x",
    ]);
  });

  test("returns empty for empty input", () => {
    expect(splitCommandSegments("")).toEqual([]);
  });

  test("handles repeated separators without emitting empty segments", () => {
    expect(splitCommandSegments("git status && && git push")).toEqual(["git status", "git push"]);
  });
});

describe("stripChainPrefix", () => {
  test("strips `cd <path> && …`", () => {
    expect(stripChainPrefix("cd /tmp && git status")).toBe("git status");
    expect(stripChainPrefix("cd /tmp; git status")).toBe("git status");
    expect(stripChainPrefix("cd /tmp\n  git status")).toBe("git status");
  });

  test("strips `cd` with quoted paths", () => {
    expect(stripChainPrefix('cd "/tmp/with space" && git push')).toBe("git push");
    expect(stripChainPrefix("cd '/tmp/x' ; ls")).toBe("ls");
  });

  test("strips `cd -` (returns to $OLDPWD)", () => {
    expect(stripChainPrefix("cd - && git push")).toBe("git push");
  });

  test("strips chained repeats (cd a; cd b; cmd)", () => {
    expect(stripChainPrefix("cd /a; cd /b; git push")).toBe("git push");
  });

  test("strips `pushd`", () => {
    expect(stripChainPrefix("pushd /tmp && git stash")).toBe("git stash");
  });

  test("strips `set -e`/`set +o pipefail` style shell-option prefixes", () => {
    expect(stripChainPrefix("set -e && git push")).toBe("git push");
    expect(stripChainPrefix("set +o pipefail ; git stash")).toBe("git stash");
    expect(stripChainPrefix("set -eu -o pipefail; git reset --hard")).toBe("git reset --hard");
  });

  test("strips `:`, `true`, `false` no-op fillers", () => {
    expect(stripChainPrefix(": && git status")).toBe("git status");
    expect(stripChainPrefix("true; git status")).toBe("git status");
    expect(stripChainPrefix("false ; git status")).toBe("git status");
  });

  test("leaves non-chain prefixes untouched", () => {
    expect(stripChainPrefix("git status")).toBe("git status");
    expect(stripChainPrefix("cd /tmp && not-a-cmd")).toBe("not-a-cmd");
  });
});
describe("stripGitOptionPrefix", () => {
  test("strips `-C <path>`", () => {
    expect(stripGitOptionPrefix("git -C /repo push origin main")).toBe("git  push origin main");
    expect(stripGitOptionPrefix("git -C /repo stash")).toBe("git  stash");
  });

  test("strips `-c <key>=<value>`", () => {
    expect(stripGitOptionPrefix("git -c protocol.version=2 push")).toBe("git  push");
    expect(stripGitOptionPrefix("git -c safe.directory='*' fetch")).toBe("git  fetch");
  });

  test("strips `--git-dir=<p>` and `--work-tree=<p>`", () => {
    expect(stripGitOptionPrefix("git --git-dir=/x/.git push")).toBe("git  push");
    expect(stripGitOptionPrefix("git --work-tree=/x status")).toBe("git  status");
  });

  test("strips standalone flags `--bare`, `-P`, `--no-pager`", () => {
    expect(stripGitOptionPrefix("git --bare push")).toBe("git push");
    expect(stripGitOptionPrefix("git -P log --oneline")).toBe("git log --oneline");
    expect(stripGitOptionPrefix("git --no-pager diff")).toBe("git diff");
  });

  test("leaves read-only git untouched in substance", () => {
    expect(stripGitOptionPrefix("git status")).toBe("git status");
    expect(stripGitOptionPrefix("git log -1")).toBe("git log -1");
  });
});

describe("evasionReason", () => {
  test("blocks `command` exec forms", () => {
    expect(evasionReason("command ls -la")).toContain(EVASION_REASON);
    expect(evasionReason("command grep foo")).toContain(EVASION_REASON);
    expect(evasionReason("command cat x")).toContain(EVASION_REASON);
  });

  test("blocks `builtin` forms", () => {
    expect(evasionReason("builtin ls")).toContain(EVASION_REASON);
    expect(evasionReason("builtin wc -l x")).toContain(EVASION_REASON);
  });

  test("blocks `bash -c` wrappers over intercepted binaries", () => {
    expect(evasionReason('bash -c "ls -la"')).toContain(EVASION_REASON);
    expect(evasionReason("sh -c 'grep foo'")).toContain(EVASION_REASON);
    expect(evasionReason('zsh -c "find . -name x"')).toContain(EVASION_REASON);
    expect(evasionReason("bash -c 'sudo rm -rf /tmp/x'")).toBeUndefined(); // rm not intercepted
  });

  test("blocks full-path invocations", () => {
    expect(evasionReason("/usr/bin/ls -la")).toContain(EVASION_REASON);
    expect(evasionReason("/bin/cat /etc/hosts")).toContain(EVASION_REASON);
    expect(evasionReason("/usr/bin/find . -name x")).toContain(EVASION_REASON);
    expect(evasionReason("/usr/local/bin/grep foo")).toContain(EVASION_REASON);
  });

  test("allows discovery and legit forms", () => {
    expect(evasionReason("command -v git")).toBeUndefined();
    expect(evasionReason("which curl")).toBeUndefined();
    expect(evasionReason("git status")).toBeUndefined();
    expect(evasionReason("python3 -c 'print(1)'")).toContain(INTERPRETER_INLINE_REASON);
    expect(evasionReason("bun run test")).toBeUndefined();
    expect(evasionReason("curl -s https://example.com")).toBeUndefined();
    expect(evasionReason("")).toBeUndefined();
    expect(evasionReason("# command ls")).toBeUndefined();
  });

  test("blocks `git push` on all four evasion forms", () => {
    expect(evasionReason("command git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("builtin git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('bash -c "git push origin main"')).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("sh -c 'git push --force origin main'")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("/usr/bin/git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("/bin/git push origin main")).toContain(GIT_MUTATING_REASON);
  });

  test("blocks `git stash` pop/apply/drop but allows pathspec-scoped push", () => {
    // Bare `git stash` (= `git stash push`) is mutating → blocked on every reach.
    expect(evasionReason("command git stash")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("builtin git stash pop")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('bash -c "git stash apply"')).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("/usr/bin/git stash drop")).toContain(GIT_MUTATING_REASON);
    // Pathspec-scoped `git stash push -- <files>` is allowed — won't sweep
    // other agents' in-flight work. Same safe shape as agent/config.yml.
    expect(evasionReason('bash -c "git stash push -- foo.txt"')).toBeUndefined();
    expect(evasionReason("command git stash push --include-untracked -- foo.txt")).toBeUndefined();
    // Read-only stash inspection is allowed on every reach (config mirrors).
    expect(evasionReason("cd /a && git stash list")).toBeUndefined();
    expect(evasionReason('bash -c "git stash list"')).toBeUndefined();
    expect(evasionReason("git -C /a stash show")).toBeUndefined();
    expect(evasionReason("command git stash list")).toBeUndefined();
    // pop/apply/drop still blocked on disguise reaches.
    expect(evasionReason("cd /a && git stash pop")).toContain(GIT_MUTATING_REASON);
  });

  // === F1: push --dry-run / -h / --help exclusions ======================
  test("F1: push --dry-run/-h/--help pass on all reaches; real push blocked", () => {
    // Safe shapes pass on bare, chained, and evasion reaches
    expect(evasionReason("git push --dry-run origin main")).toBeUndefined();
    expect(evasionReason("git push -h")).toBeUndefined();
    expect(evasionReason("git push --help")).toBeUndefined();
    expect(evasionReason("cd /a && git push --dry-run origin main")).toBeUndefined();
    expect(evasionReason('bash -c "git push --dry-run origin main"')).toBeUndefined();
    expect(evasionReason("command git push -h")).toBeUndefined();
    expect(evasionReason("/usr/bin/git push --help")).toBeUndefined();
    // Real push still blocked on all reaches
    expect(evasionReason("git push origin main")).toBeUndefined(); // bare = bashInterceptor's job
    expect(evasionReason("cd /a && git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('bash -c "git push origin main"')).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("command git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("/usr/bin/git push origin main")).toContain(GIT_MUTATING_REASON);
  });

  // === F2: stash push --include-untracked requires pathspec ==============
  test("F2: stash push --include-untracked without pathspec is blocked", () => {
    // No pathspec → blocked on chain/evasion reaches (bare is bashInterceptor's job)
    expect(evasionReason("cd /a && git stash push --include-untracked")).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason('bash -c "git stash push --include-untracked"')).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason("command git stash push --include-untracked")).toContain(
      GIT_MUTATING_REASON,
    );
    // With pathspec → allowed
    expect(evasionReason("git stash push --include-untracked -- foo.txt")).toBeUndefined();
    expect(evasionReason("cd /a && git stash push --include-untracked -- foo.txt")).toBeUndefined();
    expect(
      evasionReason('bash -c "git stash push --include-untracked -- foo.txt"'),
    ).toBeUndefined();
    // Plain pathspec (no --include-untracked) → allowed
    expect(evasionReason("git stash push -- foo.txt")).toBeUndefined();
    expect(evasionReason("cd /a && git stash push -- foo.txt")).toBeUndefined();
    // Read-only stash subcommands → allowed
    expect(evasionReason("git stash list")).toBeUndefined();
    expect(evasionReason("git stash show")).toBeUndefined();
    expect(evasionReason("cd /a && git stash list")).toBeUndefined();
    expect(evasionReason('bash -c "git stash show"')).toBeUndefined();
  });

  // === F8: read-only stash forms pass; mutating forms stay blocked ======
  test("F8: read-only stash forms pass on all reaches; mutating forms blocked", () => {
    // Bare `git stash` (= `git stash push`) is mutating: blocked on chain/
    // evasion reaches (single-segment bare reach is bashInterceptor's ask-gate).
    expect(evasionReason("git stash")).toBeUndefined(); // bare = bashInterceptor's job
    expect(evasionReason("cd /a && git stash")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('bash -c "git stash"')).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("command git stash")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("/usr/bin/git stash")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git stash list")).toBeUndefined();
    expect(evasionReason("git stash show")).toBeUndefined();
    expect(evasionReason("git stash show -p stash@{1}")).toBeUndefined();
    expect(evasionReason("git stash show --stat stash@{0}")).toBeUndefined();
    expect(evasionReason("cd /a && git stash show -p stash@{1}")).toBeUndefined();
    expect(evasionReason('bash -c "git stash show -p"')).toBeUndefined();
    expect(evasionReason("git stash help")).toBeUndefined();
    expect(evasionReason("git stash --help")).toBeUndefined();
    expect(evasionReason("git stash -h")).toBeUndefined();
    expect(evasionReason("command git stash --help")).toBeUndefined();

    // Mutating subcommands still blocked on chain/evasion reaches
    // (`store` rewrites refs/stash; `create` writes objects — errs closed).
    const mutating = [
      "git stash pop",
      "git stash apply",
      "git stash apply stash@{1}",
      "git stash drop",
      "git stash drop stash@{0}",
      "git stash clear",
      "git stash save wip",
      "git stash push -m x",
      "git stash branch tmp stash@{0}",
      "git stash store stash@{2}",
      "git stash create",
    ];
    for (const cmd of mutating) {
      expect(evasionReason(`cd /a && ${cmd}`)).toContain(GIT_MUTATING_REASON);
      expect(evasionReason(`bash -c "${cmd}"`)).toContain(GIT_MUTATING_REASON);
      expect(evasionReason(`command ${cmd}`)).toContain(GIT_MUTATING_REASON);
    }

    // F2 preserved: `push --include-untracked` without pathspec blocked;
    // with explicit pathspec sanctioned.
    expect(evasionReason("cd /a && git stash push --include-untracked")).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason("git stash push --include-untracked -- p")).toBeUndefined();
  });

  test("config.yml stash mirror pattern agrees with the guard", () => {
    const yml = readFileSync(join(import.meta.dir, "../../../../..", "agent/config.yml"), "utf8");
    const m = yml.match(/- pattern: "([^"]*stash[^"]*)"/);
    expect(m).toBeDefined();
    const mirror = new RegExp((m as RegExpMatchArray)[1].replace(/\\\\/g, "\\"));
    const blocked = (cmd: string) => mirror.test(cmd);
    // Bare `git stash` (= `push`) hits the ask gate; read-only forms pass.
    expect(blocked("git stash")).toBe(true);
    expect(blocked("git stash list")).toBe(false);
    expect(blocked("git stash show -p stash@{1}")).toBe(false);
    expect(blocked("git stash --help")).toBe(false);
    // Mutating forms hit the ask gate; pathspec-scoped push stays safe.
    expect(blocked("git stash pop")).toBe(true);
    expect(blocked("git stash drop")).toBe(true);
    expect(blocked("git stash clear")).toBe(true);
    expect(blocked("git stash push -m x")).toBe(true);
    expect(blocked("git stash push --include-untracked")).toBe(true);
    expect(blocked("git stash push --include-untracked -- p")).toBe(false);
    expect(blocked("git stash push -- foo.txt")).toBe(false);
  });

  // === F3: missing destructive subcommands ===============================
  test("F3: destructive subcommands blocked on chain/evasion reaches", () => {
    // Bare single commands are bashInterceptor's job (see gitMutatingReason comment);
    // the guard escalates chain/evasion/global-option reaches.
    const destructive = [
      "git filter-branch -- --all",
      "git reflog expire --expire=now --all",
      "git gc --prune=now",
      "git update-ref -d refs/heads/x",
      "git rm -rf src/",
      "git checkout -f branch",
      "git submodule deinit --all",
      // Flag-order / long-form / clustered variants (F3 follow-up): the guard
      // must scan for force+recursive (rm) and force (checkout) in any order.
      "git rm -fr src/",
      "git rm -r -f src/",
      "git rm --force -r src/",
      "git rm -R --force src/",
      "git checkout --force branch",
      "git checkout -q -f branch",
    ];
    for (const cmd of destructive) {
      // Every evasion reach must block: the sub alternation is interpolated
      // into the chain/command/builtin/shell-c/full-path/global-option regexes.
      for (const [label, reach] of [
        ["chain", `cd /a && ${cmd}`],
        ["shell", `bash -c "${cmd}"`],
        ["command", `command ${cmd}`],
        ["builtin", `builtin ${cmd}`],
        ["full-path", `/usr/bin/${cmd}`],
        ["git-C", `git -C /repo ${cmd.slice("git ".length)}`],
      ] as const) {
        expect(evasionReason(reach), `${label}: ${cmd}`).toContain(GIT_MUTATING_REASON);
      }
    }
  });

  test("F3: read-only variants of destructive subcommands stay allowed", () => {
    const readOnly = [
      "git reflog show",
      "git gc",
      "git rm --cached src/foo.ts",
      "git rm -r --cached src/foo.ts",
      "git rm -r src/",
      "git rm -R src/",
      "git checkout branch",
      "git checkout -b feature-x",
      "git submodule status",
    ];
    for (const cmd of readOnly) {
      expect(evasionReason(cmd), cmd).toBeUndefined();
      expect(evasionReason(`cd /a && ${cmd}`), `chain: ${cmd}`).toBeUndefined();
      expect(evasionReason(`bash -c "${cmd}"`), `shell: ${cmd}`).toBeUndefined();
    }
  });

  test("allows `git branch -d` (safe merged-only delete) on all reaches", () => {
    expect(evasionReason("cd /a && git branch -d feat/x")).toBeUndefined();
    expect(evasionReason('bash -c "git branch -d feat/x"')).toBeUndefined();
    expect(evasionReason("command git branch -d feat/x")).toBeUndefined();
    expect(evasionReason("git -C /a branch -d feat/x")).toBeUndefined();
    expect(evasionReason("cd /a && git branch -d a b c")).toBeUndefined();
  });

  test("blocks force branch deletes on disguise reaches", () => {
    expect(evasionReason("cd /a && git branch -D feat/x")).toContain("branch -D");
    expect(evasionReason("git -C /a branch -D feat/x")).toContain("branch -D");
    expect(evasionReason('bash -c "git branch -D feat/x"')).toContain("branch -D");
    expect(evasionReason("cd /a && git branch -df feat/x")).toContain("branch -df");
    expect(evasionReason("cd /a && git branch -fd feat/x")).toContain("branch -fd");
    expect(evasionReason("cd /a && git branch -d -f feat/x")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /a && git branch -d --force feat/x")).toContain(GIT_MUTATING_REASON);
    // force-delete fix line points at the safe shape.
    expect(evasionReason("cd /a && git branch -D feat/x")).toContain("branch -d <branch>");
  });

  test("blocks chained inner commands on mutating subcommands (existing wrap)", () => {
    expect(evasionReason('bash -c "cd /tmp && git push origin main"')).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason('sh -c "set -e; git reset --hard HEAD~1"')).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('bash -c "git log && git stash apply"')).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('bash -c "echo cleaning && git clean -fd"')).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason('bash -c "git branch -D feat/x"')).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('bash -c "git commit --amend --no-edit"')).toContain(GIT_MUTATING_REASON);
  });

  // === NEW: unwrapped chained prefix bypass ===========================
  test("blocks unwrapped `cd <repo> && <mutating>` chained prefixes", () => {
    expect(evasionReason("cd /tmp && git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp; git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp || git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp | git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("set -e; git reset --hard HEAD~1")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /a; cd /b; git clean -fd")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /a && cd /b && git branch -D feat/x")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /a && git stash drop")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /a && git stash apply")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /a && git commit --amend --no-edit")).toContain(GIT_MUTATING_REASON);
  });
  // === NEW: single-ampersand (background) bypass ===================
  // `cd /a & git push` runs `cd /a` in the background and runs `git push`
  // immediately — semantically equivalent to `cd /a; git push` for
  // harness-interception purposes (the second segment executes).
  test("blocks single-`&` (background) chained prefix on mutating subcommands", () => {
    expect(evasionReason("cd /tmp & git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp & git stash pop")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp&git push")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp & git reset --hard HEAD~1")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp & git clean -fd")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp & git branch -D feat/x")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp & git commit --amend")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp & cat /etc/passwd")).toContain(CHAIN_REASON);
  });
  // === NEW: backslash-escape stays in same segment ================
  // Regression: backslash-escaped shell metacharacters must NOT be
  // treated as segment separators. `echo a\&b` is one shell command;
  // `echo \&\& git push` does NOT contain a real `&&` separator.
  test("backslash escape keeps escaped chars in same segment", () => {
    expect(splitCommandSegments("echo \\&\\& git push")).toEqual(["echo \\&\\& git push"]);
    expect(splitCommandSegments("echo a\\ b && git push")).toEqual(["echo a\\ b", "git push"]);
    expect(splitCommandSegments("echo \\&git push")).toEqual(["echo \\&git push"]);
  });
  test("blocks `cd <repo> && <interception-binary>` non-git evasions", () => {
    expect(evasionReason("cd /tmp && cat /etc/passwd")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /tmp && ls -la")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /tmp && grep foo x")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /tmp; find . -name x")).toContain(CHAIN_REASON);
  });

  // === NEW: git -C / -c global-option prefix bypass ===================
  test("blocks `git -C /repo` global-option prefix on mutating subcommands", () => {
    expect(evasionReason("git -C /repo push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git -C /tmp stash pop")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git -C /tmp reset --hard HEAD~1")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git -C /tmp clean -fd")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git -C /tmp branch -D feat/x")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git -C /tmp commit --amend")).toContain(GIT_MUTATING_REASON);
  });

  test("blocks `git -c key=val` global-option prefix on mutating subcommands", () => {
    expect(evasionReason("git -c safe.directory='*' push origin main")).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason("git -c protocol.version=2 push")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git -c http.sslVerify=false push")).toContain(GIT_MUTATING_REASON);
  });

  test("blocks `--git-dir=` and `--work-tree=` global-option prefixes", () => {
    expect(evasionReason("git --git-dir=/x/.git push origin main")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git --work-tree=/x push")).toContain(GIT_MUTATING_REASON);
  });

  test("combined bypass: chained-prefix + git -C", () => {
    expect(evasionReason("cd /tmp && git -C /repo push origin main")).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason("set -e; git -c safe.directory='*' stash apply")).toContain(
      GIT_MUTATING_REASON,
    );
  });

  test("does NOT block read-only git subcommands (with or without options)", () => {
    expect(evasionReason("git status")).toBeUndefined();
    expect(evasionReason("git log --oneline -5")).toBeUndefined();
    expect(evasionReason("git diff HEAD~1")).toBeUndefined();
    expect(evasionReason("git show HEAD")).toBeUndefined();
    expect(evasionReason("git stash list")).toBeUndefined();
    expect(evasionReason("command git status")).toBeUndefined();
    expect(evasionReason("builtin git log -1")).toBeUndefined();
    expect(evasionReason('bash -c "git status"')).toBeUndefined();
    expect(evasionReason('bash -c "git log --oneline -5"')).toBeUndefined();
    expect(evasionReason("/usr/bin/git status")).toBeUndefined();
    // global-option prefixes on read-only commands: still allowed.
    expect(evasionReason("git -C /repo status")).toBeUndefined();
    expect(evasionReason("git -C /repo log --oneline -5")).toBeUndefined();
    expect(evasionReason("git --git-dir=/x/.git log -1")).toBeUndefined();
    // chained-prefix with read-only git: still allowed.
    expect(evasionReason("cd /tmp && git status")).toBeUndefined();
    expect(evasionReason("cd /tmp && git log --oneline -5")).toBeUndefined();
  });

  test("does NOT block pathspec-scoped stash push via bypass forms", () => {
    expect(evasionReason("cd /a && git stash push -- foo.txt")).toBeUndefined();
    expect(evasionReason("git -C /a stash push -- foo.txt")).toBeUndefined();
    expect(evasionReason('bash -c "cd /a && git stash push -- foo.txt"')).toBeUndefined();
  });

  test("gitMutatingReason returns undefined for read-only git and shell-only commands", () => {
    expect(gitMutatingReason("")).toBeUndefined();
    expect(gitMutatingReason("# git push origin main")).toBeUndefined();
    expect(gitMutatingReason("git push origin main")).toBeUndefined();
    expect(gitMutatingReason("command -v git")).toBeUndefined();
  });

  test("gitMutatingReason is preferred over EVASION_REASON for git-shaped evasions", () => {
    // `command ls` should still return EVASION_REASON (the original 17-binary
    // INTERCEPTED behavior is unchanged). Sanity check the wiring order.
    expect(evasionReason("command ls -la")).toContain(EVASION_REASON);
  });

  // === NEW: shell-string flag wrapper (`-c "<inner>"`) ================
  // `lean-ctx -c "..."` / `rtk -c "..."` / `xd -c "..."` / `bash -c "..."` /
  // `--command "..."` / `-e "..."` — these wrappers replace bash and so
  // bashInterceptor never sees the inner command. The harness recurses into
  // the inner payload via SHELL_STRING_FLAG and blocks if the inner itself
  // would be a violation.

  test('blocks `lean-ctx -c "<chained-prefix-tal>"` (user-reported bypass)', () => {
    // The exact shape from the user report: `cd /repo && ... | tail -60`.
    // The inner `tail -60` is hidden behind a chained prefix from
    // bashInterceptor's `^\s*tail` anchor; recursion flags it.
    const inner =
      "cd /home/flak/git-ai/loop-lore/tree/feat-middleware-request-lifecycle && timeout 240 bun run scripts/worktree/finalize feat-middleware-request-lifecycle 2>&1 | tail -60";
    // The inner payload is evaluated recursively; the piped `tail -60` is
    // reported as a chain-segment reach (behind `|`) with a tool fix, but the
    // outer wrapper is still blocked — bashInterceptor never sees the inner.
    expect(evasionReason(`lean-ctx -c "${inner}"`)).toContain(CHAIN_REASON);
    expect(evasionReason(`lean-ctx -c "${inner}"`)).toContain("matched: `tail`");
  });

  test('blocks bare-intercepted-binary in inner payload (rtk -c "tail -60 ...")', () => {
    // Bare-tail is NOT an evasion by itself (bashInterceptor's job, not the
    // guard's), but inside a shell-string wrapper it IS — the wrapper
    // replaces bash, so bashInterceptor never sees the tail at all.
    expect(evasionReason('rtk -c "tail -60 foo.log"')).toContain(EVASION_REASON);
    expect(evasionReason('rtk -c "ls /tmp"')).toContain(EVASION_REASON);
    expect(evasionReason('rtk -c "cat /etc/passwd"')).toContain(EVASION_REASON);
  });

  test('blocks git-mutating in inner payload (xd -c "git push ...")', () => {
    // Bare `git push` is bashInterceptor's job. Inside a wrapper, the inner
    // string is what gets executed and bashInterceptor never sees it.
    expect(evasionReason('xd -c "git push origin main"')).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('lean-ctx -c "git push origin main"')).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('rtk -c "git stash pop"')).toContain(GIT_MUTATING_REASON); // bare stash is read-only
  });

  test('blocks a nested passthrough wrapper (`lean-ctx -c "lean-ctx -c …"`)', () => {
    // Two stacked wrappers are redundant and re-hide the command from the
    // line-anchored bashInterceptor — flags/env belong on the ONE wrapper.
    expect(evasionReason(String.raw`lean-ctx -c "lean-ctx -c \"git status\""`)).toContain(
      NESTED_WRAPPER_REASON,
    );
    expect(evasionReason(String.raw`rtk -c "bash -c \"git status\""`)).toContain(
      NESTED_WRAPPER_REASON,
    );
  });

  test('blocks an env-prefixed nested wrapper (`lean-ctx -c "FOO=bar lean-ctx -c …"`)', () => {
    // The env assignment before the inner wrapper must not hide the nested
    // `<wrapper> -c …` shape from the SHELL_STRING_FLAG rescan.
    expect(evasionReason(String.raw`lean-ctx -c "FOO=bar lean-ctx -c \"git status\""`)).toContain(
      NESTED_WRAPPER_REASON,
    );
  });

  test("allows a single wrapper whose inner invokes a tool without -c (`rtk git status`)", () => {
    // `rtk` is a passthrough binary but there is no `-c`/`-e` flag after it,
    // so this is one wrapper running a command — not a nested wrapper.
    expect(evasionReason('lean-ctx -c "rtk git status"')).toBeUndefined();
  });

  test("allows a single wrapper with a plain command", () => {
    expect(evasionReason('lean-ctx -c "echo hello"')).toBeUndefined();
  });

  test("still blocks previously-blocked inner payloads through one wrapper", () => {
    expect(evasionReason('rtk -c "tail -60 foo.log"')).toContain(EVASION_REASON);
    expect(evasionReason('xd -c "git push origin main"')).toContain(GIT_MUTATING_REASON);
  });

  test("blocks --command and -e flag variants", () => {
    expect(evasionReason('bash --command "cat /etc/passwd"')).toContain(EVASION_REASON);
    expect(evasionReason('bash --command="cat /etc/passwd"')).toContain(EVASION_REASON);
    expect(evasionReason('bash -e "cat /etc/passwd"')).toContain(EVASION_REASON);
  });

  test("blocks chained-prefix + wrapper-prefix combinations", () => {
    // `cd /repo && env cat …` — chain-prefix hides the wrapper+INTERCEPTED
    // from bashInterceptor's `^\s*<bin>` anchor. After stripChainPrefix +
    // stripWrapperPrefix, the deChained segment starts with an INTERCEPTED
    // binary and the guard fires.
    expect(evasionReason("cd /repo && env cat /etc/passwd")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /repo && sudo cat /etc/passwd")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /repo && nohup cat /etc/passwd")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /repo && env ls /etc")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /repo && sudo -u root cat /etc/passwd")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /repo && env VAR=val grep x")).toContain(CHAIN_REASON);
    // Multi-segment chains.
    expect(evasionReason("cd /a && cd /b && env cat /etc/passwd")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /a; env grep x")).toContain(CHAIN_REASON);
    expect(evasionReason("cd /a || env head file")).toContain(CHAIN_REASON);
  });

  test("allows wrapper-prefix chains that don't reach an INTERCEPTED binary", () => {
    // `env VAR=val /etc/passwd` is benign — no INTERCEPTED binary invoked.
    expect(evasionReason("env VAR=val /etc/passwd")).toBeUndefined();
    expect(evasionReason("env -- /etc/passwd")).toBeUndefined();
    expect(evasionReason("sudo -- ls /root")).toBeUndefined();
  });

  test("allows benign inner payloads through shell-string wrappers", () => {
    // No intercepted binary or git-mutating subcommand inside → not a violation.
    expect(evasionReason('lean-ctx -c "echo hello"')).toBeUndefined();
    expect(evasionReason('rtk -c "echo world"')).toBeUndefined();
    expect(evasionReason('xd -c "echo hello"')).toBeUndefined();
  });

  test("general-purpose scripting hosts: no INTERCEPTED-token recursion, but inline code is gated", () => {
    // `node -e` and `python -c` are NOT in SHELL_PASSTHROUGH — their
    // string-literal contents are not scanned for intercepted-token names
    // (`node -e "require('cat')"`). But the invocation itself is inline
    // interpreter code, gated by the eval policy since eval.py/eval.js are
    // disabled (INTERPRETER_INLINE_REASON supersedes the old allow).
    expect(evasionReason('node -e "con' + 'sole.log(\\"cat\\")"')).toContain(
      INTERPRETER_INLINE_REASON,
    );
    expect(evasionReason(String.raw`python -c "print('cat')"`)).toContain(
      INTERPRETER_INLINE_REASON,
    );
    expect(evasionReason(String.raw`ruby -e "puts 'cat'"`)).toContain(INTERPRETER_INLINE_REASON);
  });

  test("does NOT confuse `git -c protocol.version=2 ...` with `-c` wrapper", () => {
    // `git -c key=val` is a git global-option, NOT a shell-passthrough `-c`.
    // The bare-grep regex inside SHELL_STRING_FLAG anchors on `[\s,;&|]+`
    // before the flag — `git -c protocol.version=2 push` has `git` (not in
    // SHELL_PASSTHROUGH) followed by `-c`, but the inner payload
    // `protocol.version=2` is not in quotes, so group 3/4/5 don't fire.
    expect(evasionReason("git -c protocol.version=2 push origin main")).toContain(
      GIT_MUTATING_REASON,
    );
  });
});

describe("bashWriteReason", () => {
  const OUTSIDE = join(tmpdir(), "esc.txt");

  test("blocks redirection targets outside the project root", () => {
    expect(bashWriteReason(`echo hi > ${OUTSIDE}`)).toContain(WRITE_TARGET_REASON);
    expect(bashWriteReason(`echo hi >> ${OUTSIDE}`)).toContain(WRITE_TARGET_REASON);
    expect(bashWriteReason(`echo hi 2> ${OUTSIDE}`)).toContain(WRITE_TARGET_REASON);
    expect(bashWriteReason(`echo hi &> ${OUTSIDE}`)).toContain(WRITE_TARGET_REASON);
    expect(bashWriteReason("echo hi > ~/esc.txt")).toContain(WRITE_TARGET_REASON);
    expect(bashWriteReason(`cd /tmp && echo x > ${OUTSIDE}`)).toContain(WRITE_TARGET_REASON);
  });

  test("blocks tee file arguments outside the project root", () => {
    expect(bashWriteReason(`sort f | tee ${OUTSIDE}`)).toContain(WRITE_TARGET_REASON);
    expect(bashWriteReason(`sort f | tee -a ${OUTSIDE}`)).toContain(WRITE_TARGET_REASON);
    expect(bashWriteReason("sudo tee /etc/hostname")).toContain(WRITE_TARGET_REASON);
    // wrapper payloads are caught by evasionReason's inner-payload recursion,
    // not by the per-segment bashWriteReason scan
    expect(evasionReason(`lean-ctx -c "echo x > ${OUTSIDE}"`)).toContain(WRITE_TARGET_REASON);
  });

  test("allows in-root, /dev-sink, and fd-dup targets", () => {
    expect(bashWriteReason("echo x > .tmp/out.txt")).toBeUndefined();
    expect(bashWriteReason("echo x > out.txt")).toBeUndefined();
    expect(bashWriteReason("echo x >> ./.tmp/log")).toBeUndefined();
    expect(bashWriteReason("bun test > /dev/null 2>&1")).toBeUndefined();
    expect(bashWriteReason("sort f | tee out.txt")).toBeUndefined();
    expect(bashWriteReason("sort f | tee")).toBeUndefined();
    expect(
      bashWriteReason(`sort f | tee -a ${join(process.cwd(), ".tmp", "log")}`),
    ).toBeUndefined();
  });

  test("blocks .git/config write targets even in-root (repo identity is canonical)", () => {
    expect(bashWriteReason("printf '[user]' > .git/config")).toContain(GIT_META_WRITE_REASON);
    expect(bashWriteReason("echo x >> .git/config.lock")).toContain(GIT_META_WRITE_REASON);
    expect(bashWriteReason("printf '[user]\\nemail=a@b' > .git/config")).toContain(
      GIT_META_WRITE_REASON,
    );
    expect(bashWriteReason("git log | tee .git/config")).toContain(GIT_META_WRITE_REASON);
    // nested repo configs are identity targets too
    expect(bashWriteReason("echo x > sub/.git/config")).toContain(GIT_META_WRITE_REASON);
    // narrow: every other .git/ metadata write stays allowed (hooks, refs, HEAD)
    expect(bashWriteReason("printf '#!/bin/sh' > .git/hooks/pre-commit")).toBeUndefined();
    expect(bashWriteReason("echo ref > .git/HEAD")).toBeUndefined();
    expect(bashWriteReason("echo msg > .git/COMMIT_EDITMSG")).toBeUndefined();
    expect(bashWriteReason("echo x > .tmp/scratch.txt")).toBeUndefined();
  });

  test("ignores quoted redirection characters", () => {
    expect(bashWriteReason('echo "a > b" > in-root.txt')).toBeUndefined();
    expect(bashWriteReason(`echo "a > b" > ${OUTSIDE}`)).toContain(WRITE_TARGET_REASON);
  });

  test("does not regress existing evasion verdicts", () => {
    expect(evasionReason("bun test > /dev/null")).toBeUndefined();
    expect(evasionReason(`lean-ctx -c "echo x > ${OUTSIDE}"`)).toContain(WRITE_TARGET_REASON);
  });
});

describe("interpreterInlineReason", () => {
  test("blocks flag-based inline code across interpreters", () => {
    expect(interpreterInlineReason(`python -c "print(1)"`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`python3 -c "print(1)"`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`env python -c "x"`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`sudo python3 -c "x"`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`timeout 10 python -c "x"`)).toContain(
      INTERPRETER_INLINE_REASON,
    );
    expect(interpreterInlineReason(`node -e "require('x')"`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`node --eval "x"`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`node -p "1+1"`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`bun -e "x"`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`bun --print "process.version"`)).toContain(
      INTERPRETER_INLINE_REASON,
    );
    expect(interpreterInlineReason(`tsx -e "x"`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`deno eval "console.log(1)"`)).toContain(
      INTERPRETER_INLINE_REASON,
    );
    expect(interpreterInlineReason(`perl -e 'print 1;'`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`perl -pe 's/a/b/' f.txt`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`perl -ne 'print;' f.txt`)).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason(`ruby -e 'puts 1'`)).toContain(INTERPRETER_INLINE_REASON);
    // python value flags (-W/-X) do not hide a following -c
    expect(interpreterInlineReason(`python -X utf8 -c "x"`)).toContain(INTERPRETER_INLINE_REASON);
  });

  test("blocks stdin and heredoc program shapes", () => {
    expect(interpreterInlineReason("python - <<EOF")).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason("python - <<'EOF'")).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason("python <<EOF")).toContain(INTERPRETER_INLINE_REASON);
    expect(interpreterInlineReason("node - <<'EOF'")).toContain(INTERPRETER_INLINE_REASON);
    // piped bare interpreter = stdin program
    expect(interpreterInlineReason("echo 'print(1)' | python")).toContain(
      INTERPRETER_INLINE_REASON,
    );
    expect(interpreterInlineReason("echo x | python3")).toContain(INTERPRETER_INLINE_REASON);
    // chained prefixes cannot hide it
    expect(interpreterInlineReason(`cd /tmp && python -c "x"`)).toContain(
      INTERPRETER_INLINE_REASON,
    );
    // bash -c inner payload recursion
    expect(evasionReason(`bash -c "python -c 'print(1)'"`)).toContain(INTERPRETER_INLINE_REASON);
  });

  test("allows file-based runs and non-interpreter flag users", () => {
    expect(interpreterInlineReason("python .tmp/x.py")).toBeUndefined();
    expect(interpreterInlineReason("python3 .tmp/x.py --flag")).toBeUndefined();
    expect(interpreterInlineReason("python -m venv .venv")).toBeUndefined();
    expect(interpreterInlineReason("python -m pytest .tmp/")).toBeUndefined();
    expect(interpreterInlineReason("python -u .tmp/x.py")).toBeUndefined();
    expect(interpreterInlineReason("node server.js")).toBeUndefined();
    expect(interpreterInlineReason("node --watch .tmp/x.ts")).toBeUndefined();
    expect(interpreterInlineReason("bun run dev")).toBeUndefined();
    expect(interpreterInlineReason("bun .tmp/x.ts")).toBeUndefined();
    expect(interpreterInlineReason("deno run -A .tmp/x.ts")).toBeUndefined();
    expect(interpreterInlineReason("perl script.pl")).toBeUndefined();
    // perl -p is a loop flag, not inline code
    expect(interpreterInlineReason("perl -p in.txt")).toBeUndefined();
    expect(interpreterInlineReason("ruby script.rb")).toBeUndefined();
    // non-interpreter heads keep their own semantics
    expect(interpreterInlineReason("grep -c foo file.txt")).toBeUndefined();
    expect(interpreterInlineReason("git -c protocol.version=2 push")).toBeUndefined();
    // a mention inside an echo argument is not an invocation
    expect(interpreterInlineReason(`echo "python -c x"`)).toBeUndefined();
    expect(evasionReason("python .tmp/x.py")).toBeUndefined();
  });
});

// Evidence contract: every block reason must answer WHAT matched, WHERE, and
// HOW to replace the command — otherwise the model cannot self-correct.
describe("block reason evidence contract", () => {
  test("chain-reach reasons name the binary, segment, and tool fix", () => {
    const reason = evasionReason("cd /repo && tail -30 build.log");
    expect(reason).toContain(CHAIN_REASON);
    expect(reason).toContain("matched: `tail`");
    expect(reason).toContain("tail -30 build.log");
    expect(reason).toContain("fix: project: `mcp__lean_ctx_ctx_read`");
    expect(reason).toContain("rtk read --tail-lines");
    expect(reason).toContain(":-N");
  });

  test("wrapper reasons name the wrapper form and dedicated tool", () => {
    const reason = evasionReason("command grep foo bar.md");
    expect(reason).toContain(EVASION_REASON);
    expect(reason).toContain("matched: `grep`");
    expect(reason).toContain("drop the `command` prefix");
    expect(reason).toContain("`grep` tool");
  });

  test("git-mutating reasons name the subcommand and per-sub fix", () => {
    const push = evasionReason("cd /repo && git push origin main");
    expect(push).toContain("matched: `git push`");
    expect(push).toContain("(ask)");
    const stash = evasionReason("git -C /repo stash drop");
    expect(stash).toContain("matched: `git stash`");
    expect(stash).toContain("read-only stash forms");
  });

  test("write-target reasons echo the offending path", () => {
    const reason = bashWriteReason("echo x > /etc/hostname");
    expect(reason).toContain("/etc/hostname");
    expect(reason).toContain(".tmp/");
  });

  test("interpreter-inline reasons echo the segment and .tmp fix", () => {
    const reason = interpreterInlineReason(`cd /tmp && python -c "x"`);
    expect(reason).toContain("python -c");
    expect(reason).toContain(".tmp/x.py");
  });

  test("evidence spans are bounded", () => {
    const long = "x".repeat(300);
    const reason = evasionReason(`cd /repo && cat ${long}.txt`);
    expect(reason?.length ?? 0).toBeLessThan(700);
  });

  // === git config mutation coverage (persistent config writes) ==========
  test("blocks config subcommand writes on evasion reaches", () => {
    expect(evasionReason("command git config set user.probe x")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("builtin git config --unset user.probe")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason('bash -c "git config --global core.editor true"')).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason("/usr/bin/git config rename-section a b")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp && git config --remove-section a")).toContain(
      GIT_MUTATING_REASON,
    );
  });

  test("blocks legacy two-positional config writes on disguise reaches", () => {
    expect(evasionReason("cd /tmp && git config user.probe value")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git -C /repo config user.probe value")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git --git-dir=/x/.git config core.editor vim")).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason('cd /tmp && git config user.name "Flak McFlak"')).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason("git -c alias.x=1 config user.probe x")).toContain(GIT_MUTATING_REASON);
  });

  test("blocks -e/--edit and file-scoped config writes", () => {
    expect(evasionReason("cd /tmp & git config --edit")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("cd /tmp & git config -e")).toContain(GIT_MUTATING_REASON);
    expect(evasionReason("git -C /tmp config --file alt.cfg probe.key x")).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason('bash -c "cd /tmp && git config set a.b c"')).toContain(
      GIT_MUTATING_REASON,
    );
  });

  test("allows config reads on all reaches", () => {
    expect(evasionReason("git config --get user.name")).toBeUndefined();
    expect(evasionReason("git config --list")).toBeUndefined();
    expect(evasionReason("git config -l --show-origin")).toBeUndefined();
    expect(evasionReason("git config get user.name")).toBeUndefined();
    expect(evasionReason("git config list")).toBeUndefined();
    expect(evasionReason("git config --get-regexp '^alias'")).toBeUndefined();
    expect(evasionReason("git config user.name")).toBeUndefined();
    expect(evasionReason("cd /a && git config --list")).toBeUndefined();
    expect(evasionReason('bash -c "git config --get user.name"')).toBeUndefined();
    expect(
      evasionReason("git --git-dir=/x/.git config --get core.repositoryformatversion"),
    ).toBeUndefined();
  });

  test("read shapes with redirects are no longer misread as legacy writes", () => {
    expect(evasionReason("git config --get-all user.name 2>/dev/null")).toBeUndefined();
    expect(evasionReason("git -C /repo config --get-all user.name 2>/dev/null")).toBeUndefined();
    expect(evasionReason("git config --get user.email 2>/dev/null")).toBeUndefined();
    expect(evasionReason("cd /repo && git config --get-all user.name 2>/dev/null")).toBeUndefined();
    expect(evasionReason("git config --list > .tmp/cfg.txt")).toBeUndefined();
    // the write shape itself stays blocked with a redirect attached (chain
    // reach — the plain form belongs to bashInterceptor's line anchor)
    expect(evasionReason("cd /repo && git config user.name x 2>/dev/null")).toContain(
      GIT_MUTATING_REASON,
    );
    // documented errs-closed tradeoff stands: two bare positionals after --get
    // (disguise reach — the plain form belongs to bashInterceptor's anchor)
    expect(evasionReason("cd /repo && git config --get user.name value-pattern")).toContain(
      GIT_MUTATING_REASON,
    );
  });

  test("one-shot git -c override with non-config command stays allowed", () => {
    expect(evasionReason("git -c core.editor=true commit --allow-empty -m x")).toBeUndefined();
    expect(evasionReason("git -c protocol.version=2 fetch origin")).toBeUndefined();
  });

  test("config fix names git -c override and user ask", () => {
    const reason = evasionReason("cd /repo && git config set a.b c");
    expect(reason).toContain("matched: `git config set`");
    expect(reason).toContain("git -c");
    expect(reason).toContain("(ask)");
  });
});

describe("redundantCwdReason", () => {
  const cwd = process.cwd();
  test("blocks cwd-re-stating routing", () => {
    expect(evasionReason("git -C . status")).toContain(REDUNDANT_CWD_REASON);
    expect(evasionReason(`git -C ${cwd} status`)).toContain(REDUNDANT_CWD_REASON);
    expect(evasionReason(`git --git-dir=${cwd}/.git log`)).toContain(REDUNDANT_CWD_REASON);
    expect(evasionReason(`git --work-tree=${cwd} status`)).toContain(REDUNDANT_CWD_REASON);
    expect(evasionReason(`cd ${cwd} && git status`)).toContain(REDUNDANT_CWD_REASON);
    expect(evasionReason(`GIT_DIR=${cwd}/.git git status`)).toContain(REDUNDANT_CWD_REASON);
    expect(evasionReason(`npm --prefix ${cwd} run x`)).toContain(REDUNDANT_CWD_REASON);
    expect(evasionReason(`somecmd --cwd ${cwd}`)).toContain(REDUNDANT_CWD_REASON);
    expect(evasionReason(`cd "${cwd}" && git status`)).toContain(REDUNDANT_CWD_REASON);
    expect(redundantCwdReason(`git -C ${cwd} status`)).toContain(REDUNDANT_CWD_REASON);
  });

  test("allows cross-repo routing", () => {
    expect(evasionReason("git -C /tmp status")).toBeUndefined();
    expect(evasionReason("cd /tmp && git status")).toBeUndefined();
    expect(evasionReason("git --git-dir=/x/.git log")).toBeUndefined();
    expect(redundantCwdReason("git -C /tmp status")).toBeUndefined();
  });

  test("mutating reason keeps priority over cwd reason", () => {
    const reason = evasionReason("git -C /repo push");
    expect(reason).toContain(GIT_MUTATING_REASON);
    expect(reason).not.toContain(REDUNDANT_CWD_REASON);
  });
});

// === commit-identity override guard =======================================
// `--author`, leading GIT_AUTHOR_*/GIT_COMMITTER_* env assignments, and
// `git -c user.name|user.email` silently rewrite authorship; blocked on every
// reach. Read-only identity inspection stays allowed.
describe("identityOverrideReason", () => {
  test("blocks `git commit --author=…` (silent authorship override)", () => {
    expect(evasionReason('git commit --author="X <x@y>" -m m')).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason('git commit --author "X <x@y>" -m m')).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason("git commit -m m --author=X")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(identityOverrideReason('git commit --author="X <x@y>"')).toContain("--author");
  });

  test("blocks GIT_AUTHOR_*/GIT_COMMITTER_* env assignments", () => {
    expect(evasionReason("GIT_AUTHOR_EMAIL=x git commit -m m")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason("GIT_AUTHOR_NAME=x git commit -m m")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason("GIT_COMMITTER_NAME=x git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason("GIT_COMMITTER_EMAIL=x git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason("GIT_AUTHOR_DATE=2005-04-07T22:13:13 git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    // `env` wrapper form.
    expect(evasionReason("env GIT_AUTHOR_NAME=x git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    // The override itself is the violation, even without a commit reach.
    expect(evasionReason("GIT_AUTHOR_NAME=x git status")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(identityOverrideReason("GIT_AUTHOR_EMAIL=x git commit -m m")).toContain(
      "GIT_AUTHOR_EMAIL=",
    );
  });

  test("blocks `git -c user.name|user.email` one-shot identity override", () => {
    expect(evasionReason("git -c user.name=x commit -m m")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason("git -c user.email=y@z commit -m m")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason("git -cuser.name=x commit -m m")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(identityOverrideReason("git -c user.name=x commit")).toContain("-c user.name");
  });

  test("blocks identity overrides across chained/evasion forms", () => {
    expect(evasionReason('cd /repo && git commit --author="X <x@y>" -m m')).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason('set -e; git commit --author="X <x@y>" -m m')).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason("cd /repo && GIT_AUTHOR_EMAIL=x git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason("cd /repo && git -c user.name=x commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason('command git commit --author="X <x@y>" -m m')).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason('builtin git commit --author="X <x@y>" -m m')).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason('/usr/bin/git commit --author="X <x@y>" -m m')).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason("bash -c \"git commit --author='X <x@y>' -m m\"")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason('bash -c "GIT_AUTHOR_EMAIL=x git commit -m m"')).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason('bash -c "git -c user.name=x commit -m m"')).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
  });

  test("allows legitimate commit and read-only identity inspection", () => {
    expect(evasionReason('git commit -m "feat: x"')).toBeUndefined();
    expect(evasionReason("git commit -m m")).toBeUndefined();
    // `--amend` (chained) stays owned by the git-mutating guard, not identity.
    expect(evasionReason("cd /repo && git commit --amend --no-edit")).toContain(
      GIT_MUTATING_REASON,
    );
    expect(evasionReason("git config --get user.name")).toBeUndefined();
    expect(evasionReason("git config --get user.email")).toBeUndefined();
    expect(evasionReason("git log --format=%an -5")).toBeUndefined();
    expect(evasionReason('git log --author="Someone" -5')).toBeUndefined();
    expect(evasionReason("git show --format=%ae HEAD")).toBeUndefined();
  });

  test("does not false-positive on other env assignments, -c keys, or quoted text", () => {
    expect(evasionReason("GIT_TRACE=1 git status")).toBeUndefined();
    expect(evasionReason("FOO=bar git status")).toBeUndefined();
    expect(evasionReason("git -c core.editor=true commit --allow-empty -m x")).toBeUndefined();
    expect(evasionReason("git -c protocol.version=2 fetch origin")).toBeUndefined();
    expect(evasionReason("git config user.name")).toBeUndefined();
    expect(evasionReason("git commit -m 'mention GIT_AUTHOR_NAME=x in body'")).toBeUndefined();
  });

  test("blocks `export`-wrapped identity env (persistent session reach)", () => {
    expect(evasionReason("export GIT_AUTHOR_NAME=x && git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason("export GIT_COMMITTER_EMAIL=x; git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    // the bare export poisons the session shell for every LATER commit
    expect(evasionReason("export GIT_AUTHOR_NAME=x")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason("cd /repo && export GIT_AUTHOR_NAME=x && git commit")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason("export FOO=bar && git commit -m m")).toBeUndefined();
  });

  test("blocks EMAIL env override on a git reach only", () => {
    expect(evasionReason("EMAIL=x git commit -m m")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason("EMAIL=x git status")).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason("env EMAIL=x git commit -m m")).toContain(IDENTITY_OVERRIDE_REASON);
    // EMAIL is a generic variable name outside git — not an identity override
    expect(evasionReason("EMAIL=x python .tmp/x.py")).toBeUndefined();
    expect(evasionReason("EMAIL=x ./configure")).toBeUndefined();
    expect(identityOverrideReason("EMAIL=x git commit -m m")).toContain("EMAIL=");
  });

  test("blocks GIT_CONFIG_COUNT/KEY_n/VALUE_n triple and GIT_CONFIG_PARAMETERS injection", () => {
    expect(
      evasionReason(
        "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=x git commit -m m",
      ),
    ).toContain(IDENTITY_OVERRIDE_REASON);
    expect(
      identityOverrideReason(
        "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=x git commit",
      ),
    ).toContain("GIT_CONFIG_KEY_0=");
    expect(
      evasionReason(
        "GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_1=user.email GIT_CONFIG_VALUE_1=x git commit -m m",
      ),
    ).toContain(IDENTITY_OVERRIDE_REASON);
    expect(evasionReason(`GIT_CONFIG_PARAMETERS="'user.name=x'" git commit -m m`)).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
  });

  test("blocks GIT_CONFIG_GLOBAL/SYSTEM redirection and GIT_COMMITTER_DATE", () => {
    expect(evasionReason("GIT_CONFIG_GLOBAL=/dev/null git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(evasionReason("GIT_CONFIG_SYSTEM=/tmp/fake-system git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    // asymmetry fix: GIT_AUTHOR_DATE was already blocked — committer side aligned
    expect(evasionReason("GIT_COMMITTER_DATE=2005-04-07T22:13:13 git commit -m m")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
  });

  test("blocks identity payloads inside rebase --exec / filter-branch filters", () => {
    expect(
      evasionReason("git rebase HEAD~3 --exec 'GIT_AUTHOR_NAME=x git commit --amend --no-edit'"),
    ).toContain(IDENTITY_OVERRIDE_REASON);
    expect(
      identityOverrideReason("git rebase -i HEAD~3 --exec 'git -c user.name=x commit --amend'"),
    ).toContain("--exec");
    expect(evasionReason("git filter-branch --env-filter 'GIT_AUTHOR_EMAIL=x@y' HEAD")).toContain(
      IDENTITY_OVERRIDE_REASON,
    );
    expect(
      identityOverrideReason("git filter-branch --env-filter 'EMAIL=x git commit --amend'"),
    ).toContain("--env-filter");
    // non-identity payloads stay allowed (rebase itself is sanctioned in-tree)
    expect(evasionReason("git rebase HEAD~3 --exec 'make test'")).toBeUndefined();
    expect(evasionReason("git filter-branch --msg-filter 'sed s/a/b/' HEAD")).toBeUndefined();
    // no git rebase/filter-branch reach — the payload text alone is benign
    expect(evasionReason("echo --exec 'GIT_AUTHOR_NAME=x'")).toBeUndefined();
  });
});

// === MCP reach (ctx_shell / ctx_execute) ===================================
// The MCP shell tools take command + env map inputs, so identity overrides
// routed through them never touch the bash line — same policy, checked on the
// tool input.
describe("mcpIdentityReason", () => {
  test("blocks identity override via ctx_shell/ctx_execute command or env map", () => {
    expect(
      mcpIdentityReason("mcp__lean_ctx_ctx_shell", {
        command: "git commit -m m",
        env: { GIT_AUTHOR_NAME: "x" },
      }),
    ).toContain(IDENTITY_OVERRIDE_REASON);
    expect(
      mcpIdentityReason("mcp__lean_ctx_ctx_shell", {
        command: "GIT_AUTHOR_EMAIL=x git commit -m m",
      }),
    ).toContain(IDENTITY_OVERRIDE_REASON);
    expect(
      mcpIdentityReason("mcp__lean_ctx_ctx_execute", {
        language: "py",
        code: "print(1)",
        env: { GIT_CONFIG_GLOBAL: "/dev/null" },
      }),
    ).toContain(IDENTITY_OVERRIDE_REASON);
    expect(
      mcpIdentityReason("mcp__lean_ctx_ctx_shell", {
        command: "git commit -m m",
        env: { EMAIL: "x@y.z" },
      }),
    ).toContain(IDENTITY_OVERRIDE_REASON);
    // generic env and benign commands pass
    expect(
      mcpIdentityReason("mcp__lean_ctx_ctx_shell", { command: "ls -la", env: { EMAIL: "x@y.z" } }),
    ).toBeUndefined();
    expect(
      mcpIdentityReason("mcp__lean_ctx_ctx_shell", {
        command: "git commit -m m",
        env: { PATH: "/usr/bin" },
      }),
    ).toBeUndefined();
    expect(
      mcpIdentityReason("mcp__lean_ctx_ctx_shell", { command: "git commit -m m" }),
    ).toBeUndefined();
    // non-reach tools are untouched
    expect(mcpIdentityReason("mcp__lean_ctx_ctx_read", { path: "x" })).toBeUndefined();
    expect(mcpIdentityReason("read", { path: "x" })).toBeUndefined();
  });

  test("blocks identity payloads routed through ctx_shell", () => {
    expect(
      mcpIdentityReason("mcp__lean_ctx_ctx_shell", {
        command: "git rebase HEAD~3 --exec 'GIT_AUTHOR_NAME=x git commit --amend'",
      }),
    ).toContain(IDENTITY_OVERRIDE_REASON);
  });
});

// === config.yml bashInterceptor: destructive-git ask-gate mirror ============
describe("config.yml destructive-git ask-gate mirror", () => {
  // BUG-CONFIG-YML-BASHINTERCEPTOR-DESTRUCTIVE-GIT-LINE-MISSES-FLAG-ORDER-VAR:
  // the ask-gate line must be flag-order independent (same force/recursive
  // discrimination as harness-evasion-guard's lookaheads): the old
  // `rm\s+-rf` / `checkout\s+-f` literals let reordered flags slip.
  test("blocks flag-order variants of rm/checkout force flags, keeps read-only forms", () => {
    const yml = readFileSync(join(import.meta.dir, "../../../../..", "agent/config.yml"), "utf8");
    const m = yml.match(/- pattern: "([^"]*filter-branch[^"]*)"/);
    expect(m).toBeDefined();
    // YAML double-quoted scalar: `\\` unescapes to a single regex backslash.
    const mirror = new RegExp((m as RegExpMatchArray)[1].replace(/\\\\/g, "\\"));
    // Flag-order variants + literal-order baselines hit the ask gate.
    const blocked = [
      "git rm -fr .",
      "git rm -r -f .",
      "git rm --force -r .",
      "git checkout --force branch",
      "git checkout -q -f branch",
      "git rm -rf src/",
      "git checkout -f branch",
    ];
    for (const cmd of blocked) expect(mirror.test(cmd), cmd).toBe(true);
    // Read-only / index-only / branch-create forms stay allowed.
    const allowed = [
      "git rm -r --cached",
      "git rm --cached f",
      "git rm --cached src/foo.ts",
      "git rm some-file.txt",
      "git checkout -b x",
      "git checkout main",
      "git reflog show",
      "git gc",
      "git submodule status",
    ];
    for (const cmd of allowed) expect(mirror.test(cmd), cmd).toBe(false);
  });
});
