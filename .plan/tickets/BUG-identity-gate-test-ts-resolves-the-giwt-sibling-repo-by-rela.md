<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: identity-gate.test.ts resolves the giwt sibling repo by relative path and fails inside any worktree

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** test-infra, worktree

**Summary:**

`scripts/__tests__/identity-gate.test.ts:482` builds the giwt hook path as `import.meta.dir/../../../giwt/.githooks/commit-msg`. From the primary checkout `scripts/__tests__` climbs `../../../` to `/home/flak/git-ai`, where the sibling `/home/flak/git-ai/giwt` exists, so the test passes (29/29, exit 0). From any worktree at `tree/<branch>/` the same climb resolves to `<repo>/tree/` and looks for `<repo>/tree/giwt`, which does not exist, giving `ENOENT ... /home/flak/git-ai/omp-plugins/tree/giwt/.githooks/commit-msg` — one failure per worktree copy.

Measured: exit 1 with that exact ENOENT message in both `tree/fix-infra` and `tree/fix-hooks-ext`.

**Context:**

Evidence: scripts/__tests__/identity-gate.test.ts:482 (the relative sibling-repo path). Measured from `tree/fix-infra` and `tree/fix-hooks-ext`: exit 1 with `ENOENT ... /home/flak/git-ai/omp-plugins/tree/giwt/.githooks/commit-msg`. Measured from the primary checkout: 29/29, exit 0.

The relative `../../../giwt` only works by accident of directory depth: it assumes `scripts/__tests__` sits exactly three levels below the directory holding the `giwt` sibling. A worktree at `tree/<branch>/` adds levels, so the same climb lands inside the repo instead of beside it.

Fix direction (pick one): resolve the giwt repo from `git rev-parse --show-toplevel` and climb from there (worktree-aware); or honour an env override for the giwt repo path; or skip the giwt-dependent assertions with an explicit skip message when the sibling repo is absent.

**Acceptance Criteria:**

- [x] the giwt sibling repo is resolved in a worktree-safe way (toplevel-relative, env override, or skip-with-message when absent)
- [x] `bun test scripts/__tests__/identity-gate.test.ts` passes from the primary checkout (29/29)
- [x] the same command passes from a `tree/<branch>` worktree with no ENOENT

**Resolved:** 2026-10-09T02:55:28.957Z Fixed on fix-test-infra cc5f2fa: giwt sibling resolved via git rev-parse --git-common-dir from the primary .git (worktree-aware), GIWT_REPO_DIR env override first. Evidence: from tree/fix-test-infra 'bun test scripts/__tests__/identity-gate.test.ts' -> 29 pass 0 fail, 1 file, exit 0 (was ENOENT tree/giwt/.githooks/commit-msg). Pre-commit gate on cc5f2fa: PASS tests (894/0).
