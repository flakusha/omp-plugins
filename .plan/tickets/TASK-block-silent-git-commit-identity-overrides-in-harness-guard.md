<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# TASK: Block silent git commit identity overrides in harness guard

**Status:** Done
**Resolved:** 2026-10-08T00:00:00Z 75db510 implemented this ticket's three shapes (--author, leading GIT_AUTHOR_*/GIT_COMMITTER_* env, `git -c user.name|user.email`, all evasion reaches, 6 tests); the residual leak set (L1 `export`-wrapped env, L2 `EMAIL`, L3 GIT_CONFIG_COUNT/KEY_n/VALUE_n triple + GIT_CONFIG_PARAMETERS, L4 GIT_CONFIG_GLOBAL/SYSTEM, GIT_COMMITTER_DATE asymmetry, L5 `.git/config` write-tool/redirect/tee targets, L6/L7 identity payloads inside `rebase --exec`/`filter-branch --*-filter` quotes, L9 ctx_shell/ctx_execute MCP reach, L10 read-shape `--get-all`+redirect false positive) closed in the follow-up identity-hardening commit set: harness-evasion-guard `fix(guards)` commit + `.githooks` repo-canonical identity gate (pre-commit Step 0 + commit-msg trailer checks) `feat(hooks)` commit. Attribution policy: repo-configured identity only — agent attribution lives in the receipt/ledger, never git metadata.
**Priority:** high
**Effort:** Medium

**Summary:**

Extended harness-evasion-guard.ts to block: (1) git commit --author=... overrides, (2) GIT_AUTHOR_NAME/EMAIL/COMMITTER_NAME/EMAIL env assignments, (3) git -c user.name=... -c user.email=... one-shot identity overrides. All evasion forms covered (plain, chained, command/builtin/bash -c/full-path). Read-only git stays allowed. 6 new tests, full suite 821 pass.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
