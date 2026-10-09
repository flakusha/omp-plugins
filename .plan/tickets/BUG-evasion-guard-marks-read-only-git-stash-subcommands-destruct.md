<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: evasion guard marks read-only git stash subcommands destructive

**Status:** Done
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

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
**Resolved:** 2026-10-09T03:35:46.246Z Re-verified on fix-stash-readonly (fix-hooks-ext lineage): list/show exemptions already present in both layers; live probe of the guard function — `stash list`/`show`/`show -p stash@{1}`/`show --stat stash@{0}`/`--help`/`help`/`-h` on bare/chained/bash -c/command reaches: PASS; bare stash + chain/evasion reaches: BLOCK(git-mutating) — correct, bare form equals push; `stash branch tmp stash@{0}` blocked (not in allowlist). Master check: master's guard GIT_MUTATING_SUB and agent/config.yml:122 also exempt list|show — the reported premise does not reproduce there; resolution for a stale runtime is the merge of the fix-hooks-ext lineage.

Residue fixed on fix-stash-readonly (commit d44fd0a): `git stash help`/`-h`/`--help` were the only real false positives (not in the stash allowlist on guard GIT_MUTATING_SUB or the config.yml mirror). Added -h|--help|help to both layers, updated fix-text/messages, extended harness-evasion-guard tests (F8 read-only/mutating matrix + config.yml mirror sync test); guard file suite 93 pass / 0 fail; typecheck clean; lint + 2 suite failures pre-exist identically on pristine fix-hooks-ext (documented in commit body).

Decision: closing — the reported core was already resolved on this lineage (merge delivers it to master), and the only reproducing gap (help/-h/--help) is now fixed and pinned by tests on fix-stash-readonly.
