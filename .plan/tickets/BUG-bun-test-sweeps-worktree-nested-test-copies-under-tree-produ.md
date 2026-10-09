<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: bun test sweeps worktree-nested test copies under tree/, producing spurious failures

**Status:** In Progress
**Scope:** fix worktree-unsafe giwt sibling path in identity-gate test and stop bun test sweeping tree/** test copies
**Priority:** medium
**Effort:** Medium
**Tags:** test-infra, worktree

**Summary:**

`bun test` run from the primary checkout discovers the copies of the test suite that live inside git worktrees under `tree/` (for example `tree/fix-infra/scripts/__tests__/...` and `tree/fix-hooks-ext/scripts/__tests__/...`).

Measured on master with those two worktrees present:
- `bun test scripts/__tests__/identity-gate.test.ts` ran 87 tests across 3 files (primary + 2 worktree copies) instead of 29 across 1
- `bun test scripts/__tests__/checkers-cli.test.ts` ran 18 tests across 3

The worktree copies fail for the reason in the sibling ticket (identity-gate resolves the giwt sibling repo by relative path), so the primary suite reports failures that have nothing to do with the primary tree. Downstream, `check-coverage` runs the full suite as a child, so its gate reports "test suite failed; coverage gate not evaluated" whenever worktrees exist.

**Context:**

Evidence (measured on master, with `tree/fix-infra` and `tree/fix-hooks-ext` checked out):
- `bun test scripts/__tests__/identity-gate.test.ts` — 87 tests / 3 files, expected 29 / 1
- `bun test scripts/__tests__/checkers-cli.test.ts` — 18 tests / 3 files
- `check-coverage` inherits the pollution: its child suite fails, so the gate reports "test suite failed; coverage gate not evaluated"

The runner has no worktree awareness: `bun test` walks the whole checkout, and `tree/<branch>` copies are ordinary directories containing full copies of the suite.

Fix direction: give the runner an exclusion — a `bunfig.toml` `test.root`/ignore, or the configured worktree dir added to the test exclusion. Note that the repo worktree dir comes from giwt settings `paths.tree` (currently `tree`), so tie the exclusion to that config rather than hardcoding the directory blindly if avoidable.

**Acceptance Criteria:**

- [ ] the test runner does not discover `tree/**` (a `bunfig.toml` `test.root`/ignore, or the configured worktree dir added to the test exclusion)
- [ ] a full `bun test` from the primary checkout while `tree/<branch>` worktrees exist runs only the tests belonging to the primary tree
- [ ] `check-coverage` no longer reports "test suite failed; coverage gate not evaluated" merely because worktrees exist

