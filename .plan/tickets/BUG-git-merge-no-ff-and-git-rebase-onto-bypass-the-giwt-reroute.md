<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: git merge --no-ff and git rebase --onto bypass the giwt reroute

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** hooks, gap

**Summary:**

`git-giwt-reroute.ts:220,222` regexes `^git\s+merge\s+([^\s-]\S*)$` / `^git\s+rebase\s+([^\s-]\S*)$` reject any leading `-`, so flag forms bypass giwt's ledger/guards in-worktree.

**Context:**

Evidence: plugins/oh-my-pi-integration/hooks/pre/git-giwt-reroute.ts:220,222.

Fix: allow leading-flag forms in both regexes (or handle them explicitly) so merge/rebase with flags still route through giwt.

**Acceptance Criteria:**

- [x] `git merge --no-ff feature` and `git rebase --onto main feature` rewrite to the giwt equivalents
- [x] simple forms unchanged

**Resolved:** 2026-10-09T02:05:03.792Z Fixed on branch fix-hooks-ext commit 1f45845
