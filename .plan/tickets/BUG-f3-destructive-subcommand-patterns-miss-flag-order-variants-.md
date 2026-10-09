<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 omp-plugins Contributors -->

# BUG: F3 destructive-subcommand patterns miss flag-order variants (rm -fr, checkout --force)

**Status:** In Progress
**Scope:** order-independent force/recursive flag matching for destructive git rm/checkout guard patterns
**Priority:** medium
**Effort:** Small
**Tags:** hooks, bug, guard

**Summary:**

The F3 fix (commit 1f45845) added `rm\s+-rf\b` and `checkout\s+-f\b` to `GIT_MUTATING_SUB`. These patterns miss common flag-order and combined-short-flag variants. Proven with the actual guard (2026-10-09).

**Context:**

`harness-evasion-guard.ts` GIT_MUTATING_SUB now includes:
- `rm\s+-rf\b`
- `checkout\s+-f\b`

But these miss:
- `git rm -fr src/` (combined short flags)
- `git rm -r -f src/` (separate short flags)
- `git rm --force -r src/` (long form)
- `git checkout --force branch` (long form)
- `git checkout -q -f branch` (quiet + force)

**Evidence:**

Probe output (chain reach `cd /a && ...`):
```
BLOCK  cd /a && git rm -rf src/
BLOCK  cd /a && git checkout -f branch
PASS   cd /a && git rm -fr src/
PASS   cd /a && git rm -r -f src/
PASS   cd /a && git rm --force -r src/
PASS   cd /a && git checkout --force branch
PASS   cd /a && git checkout -q -f branch
BLOCK  cd /a && git reflog expire --all
BLOCK  cd /a && git submodule deinit .
BLOCK  cd /a && git gc --prune=now --aggressive
```

**Consequence:**

An agent can bypass the guard's destructive-subcommand block by reordering flags: `cd /repo && git rm -fr .` passes the guard and recursively force-deletes the working tree. Same for `git checkout --force <branch>`. Defence-in-depth layer is incomplete.

**Suggested fix direction:**

Use order-independent flag matching. Replace `rm\s+-rf\b` with a lookahead over the subcommand's flags (`rm\b(?=\s+.*-(?:[rf]|--force|-r).*)`); same for checkout (`checkout\b(?=\s+.*(?:-f|--force)\b)`).

**Acceptance Criteria:**

- [ ] `git rm -fr src/`, `git rm -r -f src/`, `git rm --force -r src/` blocked on chain/evasion reaches
- [ ] `git checkout --force branch`, `git checkout -q -f branch` blocked on chain/evasion reaches
- [ ] `git rm --cached src/`, `git checkout <branch>` (read-only) stay allowed
- [ ] Tests cover all variant forms

**Not a duplicate:**

`BUG-evasion-guard-git-mutating-sub-misses-destructive-git-subcom` covers the initial addition of these subcommands. This ticket covers the flag-order false-negatives in that addition.



git issue: ec63b80
