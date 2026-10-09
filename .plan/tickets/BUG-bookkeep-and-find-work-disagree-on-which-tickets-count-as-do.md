<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: /bookkeep and /find-work disagree on which tickets count as done

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** bookkeep, find-work

**Summary:**

`extensions/commands/bookkeep/discover.ts:14-15` (DONE_LEAD_RE) vs `extensions/commands/find-work/keywords.ts:92-93` (STATUS_DONE_RE) differ in vocabulary: DONE_LEAD_RE has `deferred|cancelled|abandoned` and requires `won't fix|do`; STATUS_DONE_RE has `postponed|duplicate(?:-of)?` and accepts bare `won't`. Result: /bookkeep completions list tickets that /find-work hides, and vice versa.

**Context:**

Evidence: extensions/commands/bookkeep/discover.ts:14-15; extensions/commands/find-work/keywords.ts:92-93.

Fix: single-source the done vocabulary in one module imported by both commands.

**Acceptance Criteria:**

- [x] one shared constant (or aligned regexes) used by both
- [x] agreement pinned by a test

**Resolved:** 2026-10-09T02:05:03.953Z Fixed on branch fix-hooks-ext commit 1f45845
