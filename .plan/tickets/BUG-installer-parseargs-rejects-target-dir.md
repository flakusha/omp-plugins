<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: installer parseArgs rejects --target=DIR

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** install, cli

**Summary:**

`scripts/install-lib.ts:198-206` handles only the space-separated `--target DIR`; the `--target=/path` form falls to `:228` and throws `unknown option`.

**Context:**

Evidence: scripts/install-lib.ts:198-206, :228.

Fix: accept the `--target=DIR` form in the same branch, and reject `--target=` (empty) with a clear message.

**Acceptance Criteria:**

- [x] `--target=/path` accepted and sets target+targetExplicit
- [x] `--target=` (empty) errors clearly
- [x] existing form unchanged

**Resolved:** 2026-10-09T02:05:13.964Z Fixed on branch fix-infra commit 76063da
