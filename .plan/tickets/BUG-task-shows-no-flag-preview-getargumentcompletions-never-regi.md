<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: /task shows no flag preview: getArgumentCompletions never registered

**Status:** Done
**Priority:** Medium
**Effort:** Medium

**Summary:**

No description provided.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
**Resolved:** 2026-10-04T02:36:21.704Z Fixed: taskCompletions (task/completions.ts) wired as getArgumentCompletions in registerTask; ships via agent-payloads; installed live to ~/.omp; smoke vs served copy OK (flag vocab, --jo/-s/-g value completion, region silence); module 20/20, full gates green
