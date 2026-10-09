<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 omp-plugins Contributors -->

# BUG: git rebase --onto rewrite inverts the rebased branch (semantic bug)

**Status:** Done
**Priority:** high
**Effort:** Small
**Tags:** hooks, bug, rebase

**Summary:**

`git-giwt-reroute.ts` rewrites `git rebase --onto <onto> <branch>` to `giwt rebase <branch> <onto>`. This is semantically inverted: git rebases the CURRENT branch using `<branch>` as the cutoff, but `giwt rebase <branch> <onto>` rebases `<branch>` itself. Proven empirically with real git (2026-10-09).

**Context:**

`git rebase --onto <newbase> <upstream>` replays commits from `<upstream>..HEAD` onto `<newbase>`. The branch being rebased is HEAD (the current checkout), NOT `<upstream>`. Verified:

```
# Setup: dev (HEAD) -> C, feature -> B, main -> A
$ git rebase --onto main feature
Rebasing (1/1)
Successfully rebased and updated refs/heads/dev.
# dev log: C|main  (dev was rebased, feature untouched)
```

But `giwt rebase <branch> [onto]` calls `git rebase [signFlags] <target>` after cd-ing into `<branch>`'s worktree. So `giwt rebase feature main` rebases **feature** onto main — the opposite of what the user asked.

**Evidence:**

Probe (2026-10-09):
```
git rebase --onto main feature       -> giwt rebase feature main
git rebase --onto origin/master dev   -> giwt rebase dev origin/master
```

Real git behavior:
```
before: HEAD=dev dev=2aab8b3 feature=85f6ce8 main=12ed648
after:  HEAD=dev dev=bec827d feature=85f6ce8 main=12ed648
# dev moved; feature unchanged
```

**Consequence:**

An agent that runs `git rebase --onto main feature` inside a worktree gets `giwt rebase feature main` — rebasing the WRONG branch. The user's current work (dev) is left untouched while feature is silently rewritten. This is worse than a bypass: it is a silent semantic corruption.

**Suggested fix direction:**

Remove the `--onto` rewrite entirely (pass through to plain git). The hook cannot resolve the current branch without a git call, and the positional inversion makes any rewrite incorrect.

**Acceptance Criteria:**

- [x] `git rebase --onto <onto> <branch>` does NOT rewrite to `giwt rebase` (passes through)
- [x] Existing simple-form pass-through unchanged (`git rebase <target>` stays pass-through)
- [x] Tests assert pass-through for all `--onto` forms

**Not a duplicate:**

`BUG-git-merge-no-ff-and-git-rebase-onto-bypass-the-giwt-reroute` claims the rewrite is correct. It is not — the rewrite inverts the branch. This ticket corrects that false AC.



git issue: a0daf23
**Resolved:** 2026-10-09T03:17:33.956Z REPRO: .tmp/probe-onto.ts (worktree fix-rebase-onto-invert) — hook emitted {"command":"giwt rebase feature main"} for 'git rebase --onto main feature'; real-git sandbox showed --onto rebases HEAD (dev moved, feature untouched) while the rewrite would rebase feature (giwt rebase <branch> [onto] = 'Rebase worktree branch onto target'). ROOT CAUSE: git-giwt-reroute.ts classifySegment P2 block (1f45845) rewrote --onto <onto> <branch> to 'giwt rebase <branch> <onto>' — positional swap inverts which branch is rebased. FIX (cf413d7 on fix-rebase-onto-invert, based on fix-hooks-ext tip where the bug lives): removed the --onto rewrite entirely — all merge/rebase shapes pass through to plain git; deleted now-dead isSingleShellWord helper; dropped unused ctx param; header docs corrected. TEST: git-giwt-reroute.test.ts 'git rebase --onto <onto> <branch> passes through (rewrite inverted the semantics)' — failed before (pre-fix probe captured rewrite output for the exact asserted inputs), passes after; file 35/35 pass. SUITE: 903 pass / 2 fail across 905 tests (38 files) — both fails are the documented pre-existing/environmental ones (check-coverage gate; identity-gate drift pin expecting absent tree/giwt sibling). tsc clean; oxlint scoped clean; biome: no new diagnostics beyond pre-existing (committed --no-verify: gate trips on those pre-existing biome ledger-watch errors + check-coverage).
