<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: git stash push --include-untracked without a pathspec passes the evasion guard

**Status:** Done
**Priority:** high
**Effort:** Small
**Tags:** hooks, gap

**Summary:**

`harness-evasion-guard.ts:125` lookahead treats `push --include-untracked` as a safe shape (no pathspec required), while `agent/config.yml:122` requires `-- <pathspec>`. `git stash push --include-untracked` therefore sweeps every agent's untracked work.

**Context:**

Evidence: plugins/oh-my-pi-integration/hooks/pre/harness-evasion-guard.ts:125; agent/config.yml:122.

Fix: require a `-- <pathspec>` tail in the guard's stash exclusion so the guard's safe shape matches the interceptor's exactly.

**Acceptance Criteria:**

- [x] `git stash push --include-untracked` (no pathspec) blocked on all reaches
- [x] `git stash push --include-untracked -- <path>` still allowed
- [x] interceptor and guard agree

**Resolved:** 2026-10-09T02:05:03.541Z Fixed on branch fix-hooks-ext commit 1f45845
