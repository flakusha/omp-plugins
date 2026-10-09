<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: evasion guard GIT_MUTATING_SUB misses destructive git subcommands

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** hooks, gap

**Summary:**

`harness-evasion-guard.ts:123-134` covers only push/stash/reset --hard/clean -fd/branch -D/commit --amend/config. Verified passing: `git filter-branch ...`, `git reflog expire --expire=now --all`, `git gc --prune=now`, `git update-ref -d refs/heads/x`, `git rm -rf src/`, `git checkout -f branch`, `git submodule deinit --all`.

**Context:**

Evidence: plugins/oh-my-pi-integration/hooks/pre/harness-evasion-guard.ts:123-134.

Fix: extend GIT_MUTATING_SUB with those destructive shapes plus per-subcommand fix text, while keeping the read-only siblings allowed.

**Acceptance Criteria:**

- [x] `git filter-branch ...`, `git reflog expire --expire=now --all`, `git gc --prune=now`, `git update-ref -d refs/heads/x`, `git rm -rf src/`, `git checkout -f branch`, `git submodule deinit --all` blocked on chain/evasion reaches with per-subcommand fix messages
- [x] read-only variants (`git reflog show`, bare `git gc`, `git rm --cached`, `git checkout <branch>`) stay allowed

**Resolved:** 2026-10-09T02:05:03.624Z Fixed on branch fix-hooks-ext commit 1f45845
