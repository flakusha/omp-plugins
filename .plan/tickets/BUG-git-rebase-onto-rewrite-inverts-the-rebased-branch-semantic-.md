<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: git rebase --onto rewrite inverts the rebased branch (semantic bug)

**Status:** In Progress
**Scope:** remove semantically inverted git rebase --onto rewrite (passes through instead)
**Priority:** high
**Effort:** Medium
**Tags:** hooks, bug

**Summary:**

<!-- SPDX-License: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 omp-plugins Contributors -->

# BUG: git rebase --onto rewrite inverts the rebased branch (semantic bug)

**Status:** In Progress
**Priority:** high
**Effort:** Small
**Tags:** hooks, bug, rebase

**Summary:**
`git-giwt-reroute.ts` rewrites `git rebase --onto <onto> <branch>` to `giwt rebase <branch> <onto>`. This is semantically inverted: git rebases the CURRENT branch using `<branch>` as the cutoff, but `giwt rebase <branch> <onto>` rebases `<branch>` itself. Proven empirically with real git (2026-10-09).

**Context:**

`git rebase --onto <newbase> <upstream>` replays commits from `<upstream>..HEAD` onto `<newbase>`. The branch being rebased is HEAD (the current checkout), NOT `<upstream>`. Verified:

```
# Setup: dev (HEAD) → C, feature → B, main → A
$ git rebase --onto main feature
Rebasing (1/1)
Successfully rebased and updated refs/heads/dev.
# dev log: C|main  (dev was rebased, feature untouched)
```

But `giwt rebase <branch> [onto]` calls `git rebase [signFlags] <target>` after cd-ing into `<branch>`'s worktree. So `giwt rebase feature main` rebases **feature** onto main — the opposite of what the user asked.

**Evidence:**

Probe (2026-10-09, /home/flak/git-ai/.tmp/probe-reroute.ts):
```
git rebase --onto main feature       -> giwt rebase feature main
git rebase --onto origin/master dev   -> giwt rebase dev origin/master
```

Real git behavior (probe-onto2.sh):
```
before: HEAD=dev dev=2aab8b3 feature=85f6ce8 main=12ed648
after:  HEAD=dev dev=bec827d feature=85f6ce8 main=12ed648
# dev moved; feature unchanged
```

**Consequence:**
An agent that runs `git rebase --onto main feature` inside a worktree gets `giwt rebase feature main` — rebasing the WRONG branch. The user's current work (dev) is left untouched while feature is silently rewritten. This is worse than a bypass: it is a silent semantic corruption.

**Suggested fix direction:**
Remove the `--onto` rewrite entirely (pass through to plain git). The hook cannot resolve the current branch without a git call, and the positional inversion makes any rewrite incorrect. The existing ticket `BUG-git-merge-no-ff-and-git-rebase-onto-bypass-the-giwt-reroute` is marked Done but its AC "rewrites to the giwt equivalents" is wrong — the rewrite is semantically inverted.

**Acceptance Criteria:**
- [ ] `git rebase --onto <onto> <branch>` does NOT rewrite to `giwt rebase` (passes through)
- [ ] Existing simple-form pass-through unchanged (`git rebase <target>` stays pass-through)
- [ ] Tests assert pass-through for all `--onto` forms

**Not a duplicate:**
`BUG-git-merge-no-ff-and-git-rebase-onto-bypass-the-giwt-reroute` claims the rewrite is correct. It is not — the rewrite inverts the branch. This ticket corrects that false AC.

