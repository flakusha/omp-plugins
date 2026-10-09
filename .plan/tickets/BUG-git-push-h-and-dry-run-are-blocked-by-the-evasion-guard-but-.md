<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: git push -h and --dry-run are blocked by the evasion guard but documented as allowed

**Status:** Done
**Priority:** high
**Effort:** Small
**Tags:** hooks, false-positive

**Summary:**

`plugins/oh-my-pi-integration/hooks/pre/harness-evasion-guard.ts:124` matches bare `push\b` with no exclusion for `--dry-run`/`-h`/`--help`; `:375` (GIT_FIX.push) claims "`git push --dry-run` and `git push -h` are allowed (information only)". `agent/config.yml:125` DOES exclude them via lookaheads. So on chain/evasion reaches the guard blocks `git push -h` and `git push --dry-run origin main`.

**Context:**

Evidence: plugins/oh-my-pi-integration/hooks/pre/harness-evasion-guard.ts:124, :375; agent/config.yml:125.

Fix: give the `push` alternative in GIT_MUTATING_SUB the same lookaheads the bashInterceptor pattern already uses (`(?!\s+--dry-run)(?!\s+(-h|--help)\b)`), and keep GIT_FIX.push's wording aligned with what the guard actually lets through. This false positive fired while filing this ticket: the title text `git push -h` matched GIT_MUTATING on a `giwt ticket` command line.

**Acceptance Criteria:**

- [x] `git push -h`, `git push --help`, `git push --dry-run origin main` pass on bare, chained, and evasion reaches
- [x] fix message no longer contradicts behavior

**Resolved:** 2026-10-09T02:05:03.456Z Fixed on branch fix-hooks-ext commit 1f45845
