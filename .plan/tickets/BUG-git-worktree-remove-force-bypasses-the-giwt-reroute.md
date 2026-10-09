<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: git worktree remove --force bypasses the giwt reroute

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** hooks, gap

**Summary:**

`plugins/oh-my-pi-integration/hooks/pre/git-giwt-reroute.ts:211` requires `isSingleShellWord(rest)`, so `git worktree remove --force /tmp/wt` is not rewritten to `giwt remove` and skips giwt's gates.

**Context:**

Evidence: plugins/oh-my-pi-integration/hooks/pre/git-giwt-reroute.ts:211.

Fix: accept flag-bearing rest shapes (or block them) so the reroute still applies to `--force` forms.

**Acceptance Criteria:**

- [x] `git worktree remove --force <path>` rewrites to `giwt remove --force <path>` (or blocks)
- [x] bare `git worktree remove <path>` unchanged

**Resolved:** 2026-10-09T02:05:03.709Z Fixed on branch fix-hooks-ext commit 1f45845
