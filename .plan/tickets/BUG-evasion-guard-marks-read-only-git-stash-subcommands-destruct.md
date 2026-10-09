<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: evasion guard marks read-only git stash subcommands destructive

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Tags:** hooks, false-positive

**Summary:**

## Context
The harness evasion guard classifies every `git stash ...` invocation as destructive. `git stash list` (and other read-only forms like `show`, `help`, bare `git stash`) never mutate state, yet agents are blocked or prompted for them — a false positive.

## Acceptance Criteria
- Read-only stash forms (`list`, `show`, bare `git stash`, `help`) pass the guard with no prompt.
- Mutating stash forms (`push`, `save`, `pop`, `apply`, `drop`, `clear`, `branch`, `store`, `create`) remain blocked/asked.
- F2 behavior preserved: `git stash push --include-untracked` without pathspec still blocked; with explicit pathspec sanctioned.
- config.yml mirror pattern kept in sync with the guard regex.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
