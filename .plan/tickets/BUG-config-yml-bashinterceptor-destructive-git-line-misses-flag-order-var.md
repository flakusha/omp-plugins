<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 omp-plugins Contributors -->

# BUG: agent/config.yml bashInterceptor destructive-git line misses flag-order variants

**Status:** Done
**Priority:** medium
**Effort:** Small
**Tags:** hooks, config, guard

**Summary:**

`agent/config.yml` `bashInterceptor.patterns` carries the destructive-git line `git\s+(?:filter-branch|reflog\s+expire|gc\s+--prune=now|update-ref\s+-d|rm\s+-rf|checkout\s+-f|submodule\s+deinit)\b`. The `rm\s+-rf` / `checkout\s+-f` literals match one flag order only, so flag-reorder variants slip the interceptor. Same defect class as `BUG-f3-destructive-subcommand-patterns-miss-flag-order-variants-` (fixed in the hook by `cd785d9`), but in the SECOND guard layer, which `cd785d9` did not touch.

**Context:**

`harness-evasion-guard.ts` (the hook layer) was widened by `cd785d9` to an order-independent force/recursive discriminator. The `agent/config.yml` bashInterceptor line is a separate, earlier layer still carrying the narrow literals. The line exists at `agent/config.yml:128` on branches `fix-hooks-ext`, `fix-f3-flag-order`, `fix-rebase-onto-invert`; it is absent on `master`.

**Evidence:**

Interceptor line 128 (destructive-git alternation), 2026-10-09 probe:
- BLOCK: `git rm -rf …`, `git checkout -f …`
- SLIP (false negative): `git rm -fr …`, `git rm -r -f …`, `git rm --force -r …`, `git checkout --force …`, `git checkout -q -f …`

**Consequence:**

`git rm -fr .` (command-initial) passes the interceptor even though the hook layer now blocks it. Defence-in-depth is incomplete: a command-initial destructive git command relies on this layer, which misses the reordered flags.

**Suggested fix direction:**

Widen line 128 to the discriminator the hook now uses (`cd785d9`): `rm` requires BOTH force (`-[a-z]*f` cluster or `--force`) AND recursive (`-[a-z]*[rR]` cluster or `--recursive`); `checkout` requires force. The interceptor is a single alternation, so inline the fragments into that shape. Verify no false positives.

**Acceptance Criteria:**

- [x] `git rm -fr`, `git rm -r -f`, `git rm --force -r`, `git checkout --force`, `git checkout -q -f` blocked at the interceptor layer
- [x] `git rm --cached <p>`, `git checkout <branch>`, `git rm some-file.txt` stay allowed
- [x] Tests cover the variant forms at the interceptor layer

**Not a duplicate:**

- `BUG-f3-destructive-subcommand-patterns-miss-flag-order-variants-` covers the HOOK layer (`harness-evasion-guard.ts`), fixed by `cd785d9`.
- `BUG-evasion-guard-git-mutating-sub-misses-destructive-git-subcom` covers the initial addition of these subcommands to the hook.
This ticket covers the SECOND layer (`agent/config.yml` bashInterceptor), which neither touched.
**Resolved:** 2026-10-09T04:52:53.774Z Fixed via merge of fix-config-flag-order e72e926: config.yml ask-gate uses order-independent force/recursive lookaheads matching the guard; new mirror test pins 7 must-block + 9 must-pass forms; before/after probe showed 5 order-variant slips → all blocked
