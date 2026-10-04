---
name: no-redundant-cwd-routing
description: "When a bash command re-states the session cwd (git -C <cwd>/-C ., --git-dir/--work-tree pointing at cwd, cd/pushd-to-cwd chain prefixes, inline GIT_DIR=/GIT_WORK_TREE= at cwd, generic --cwd/--dir/--prefix/-C at cwd): blocked — the bash tool already runs in the session cwd (repo root or worktree); re-stating it hides the real command from interception/review; run the bare command instead; deliberate cross-repo routing stays allowed with a stated reason"
condition: ["^(?=[\\s\\S]*git\\s+-C\\s)(?=[\\s\\S]*--git-dir)(?=[\\s\\S]*--work-tree)(?=[\\s\\S]*GIT_DIR=)(?=[\\s\\S]*GIT_WORK_TREE=)(?=[\\s\\S]*--cwd)(?=[\\s\\S]*(cd|pushd)\\s+\\.?[\\s\\S]{0,40}&&)(?=[\\s\\S]*redundant (cwd|directory)|re-?stating the (cwd|working directory)|current (repo|worktree) root|already (run|runs) in (the )?(session )?cwd)"]
scope: ["tool:bash", "text"]
---

The bash tool already runs in the session cwd — the repo root or the active worktree. Prefixing a command with path-routing that re-states that same cwd adds nothing except a hidden route around interception/review: the routing flags move the effective target out of the visible command name, so segment-level checks see a different shape than the one that runs.

BLOCKED (verified redundant): `git -C <session-cwd> …`, `git -C . …`, `--git-dir=<cwd>/.git`, `--work-tree=<cwd>`, `cd <cwd> && …` / `pushd <cwd> && …` chain prefixes, inline `GIT_DIR=<cwd>/.git` / `GIT_WORK_TREE=<cwd>` env assignments, and generic tool flags that point at the session cwd (`--cwd <cwd>`, `--dir <cwd>`, `--prefix <cwd>`, `-C <cwd>` on non-git tools).

SANCTIONED:
- The bare command: cwd is already correct, so `git status`, `bun test`, `make lint` etc. run exactly where the routing flags would have pointed — drop the flag/prefix/env and run it plainly.
- Deliberate cross-repo routing stays allowed: `git -C ../other-repo …` or `cd /srv/other && …` is fine when the target is genuinely a different repo/worktree; state the reason in the same message.

NEVER EVADE: `harness-evasion-guard` exposes `redundantCwdReason(cmd)` / `REDUNDANT_CWD_REASON` and wires the check into `evasionReason` (after `nonGitEvasion`, so all safety blocks keep priority); a block carries a `matched: … fix: …` line. BLOCKED-COMMAND PROTOCOL applies (see `harness-tooling-discipline`): read the `fix:` line and apply it verbatim — drop the redundant routing and run the bare command; never retry cosmetic variants of the blocked shape.
