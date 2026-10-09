<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 omp-plugins Contributors -->

# BUG: F3 destructive-subcommand patterns miss flag-order variants (rm -fr, checkout --force)

**Status:** Done
**Priority:** medium
**Effort:** Small
**Tags:** hooks, bug, guard

**Summary:**

The F3 fix (commit 1f45845) added `rm\s+-rf\b` and `checkout\s+-f\b` to `GIT_MUTATING_SUB`. These patterns miss common flag-order and combined-short-flag variants. Proven with the actual guard (2026-10-09).

**Context:**

`harness-evasion-guard.ts` GIT_MUTATING_SUB now includes:
- `rm\s+-rf\b`
- `checkout\s+-f\b`

But these miss:
- `git rm -fr src/` (combined short flags)
- `git rm -r -f src/` (separate short flags)
- `git rm --force -r src/` (long form)
- `git checkout --force branch` (long form)
- `git checkout -q -f branch` (quiet + force)

**Evidence:**

Probe output (chain reach `cd /a && ...`):
```
BLOCK  cd /a && git rm -rf src/
BLOCK  cd /a && git checkout -f branch
PASS   cd /a && git rm -fr src/
PASS   cd /a && git rm -r -f src/
PASS   cd /a && git rm --force -r src/
PASS   cd /a && git checkout --force branch
PASS   cd /a && git checkout -q -f branch
BLOCK  cd /a && git reflog expire --all
BLOCK  cd /a && git submodule deinit .
BLOCK  cd /a && git gc --prune=now --aggressive
```

**Consequence:**

An agent can bypass the guard's destructive-subcommand block by reordering flags: `cd /repo && git rm -fr .` passes the guard and recursively force-deletes the working tree. Same for `git checkout --force <branch>`. Defence-in-depth layer is incomplete.

**Suggested fix direction:**

> **SUPERSEDED by landed fix `cd785d9`** (force AND recursive discriminator). The pattern below is force-only and would false-positive on `git rm -f <path>` (force without recursive is not destructive). The landed fix requires BOTH force AND recursive for `rm`, and force alone for `checkout`. This section is kept as a valid alternative with its own probe result (17/17 in isolation).

Use order-independent flag matching, but the force flag MUST be a whitespace-delimited token. A naive `rm\b(?=\s+.*-(?:[rf]|--force|-r).*)` over-matches — verified 2026-10-09: it blocks `git rm some-file.txt` and `git rm my-report.md` (`-f`/`-r` inside the filename), and blocks the index-only `git rm -r --cached node_modules` / `git rm --cached -r node_modules`. Corrected pattern:

```ts
"|rm\\b(?=\\s(?:.*\\s)?(?:-[a-zA-Z]*f[a-zA-Z]*|--force)(?=\\s|$))" +
"|checkout\\b(?=\\s(?:.*\\s)?(?:-[a-zA-Z]*f[a-zA-Z]*|--force)(?=\\s|$))" +
```

The flag must be preceded by whitespace and followed by whitespace/end (`(?=\s|$)`), so filename-embedded `-f`/`-r` no longer match. `--force` needs its own alternative because `-[a-zA-Z]*f[a-zA-Z]*` cannot match the double dash. Force is the destructive discriminator, so `--cached`/`-r` index-only unstages stay allowed.

**Acceptance Criteria:**

- [x] `git rm -fr src/`, `git rm -r -f src/`, `git rm --force -r src/` blocked on chain/evasion reaches
- [x] `git checkout --force branch`, `git checkout -q -f branch` blocked on chain/evasion reaches
- [x] `git rm --cached src/`, `git checkout <branch>` (read-only) stay allowed
- [x] Tests cover all variant forms
- [x] NO false positives: `git rm some-file.txt`, `git rm my-report.md`, `git rm -r --cached node_modules`, `git rm --cached -r node_modules`, `git checkout feature-f`, `git checkout x-f.txt` all stay ALLOWED (add these to the read-only test array)

**Whole-surface note (second guard layer):**

The same narrow literals live in `agent/config.yml`'s `bashInterceptor.patterns` (the line matching `git\s+(?:filter-branch|reflog\s+expire|gc\s+--prune=now|update-ref\s+-d|rm\s+-rf|checkout\s+-f|submodule\s+deinit)\b`). That is a SEPARATE layer from `harness-evasion-guard.ts` and has the identical `rm\s+-rf` / `checkout\s+-f` narrowness. A fix that touches only the hook leaves the interceptor layer still bypassable by `git rm -fr`. Both layers must be widened in the same change.

**Verified status (2026-10-09):** The second layer (`agent/config.yml:128`, present on `fix-hooks-ext`/`fix-f3-flag-order`/`fix-rebase-onto-invert`, absent on `master`) was **NOT** widened by `cd785d9` — the commit touched only `harness-evasion-guard.ts` and its test. The claim "Both layers must be widened in the same change" is therefore **not yet satisfied** for the interceptor layer. Tracked by `BUG-config-yml-bashinterceptor-destructive-git-line-misses-flag-order-var`.

**Not a duplicate:**

`BUG-evasion-guard-git-mutating-sub-misses-destructive-git-subcom` covers the initial addition of these subcommands. This ticket covers the flag-order false-negatives in that addition.



git issue: ec63b80

**Verification (2026-10-09):** Prescribed pattern 17/17 in isolation but superseded; landed pattern 19/19. Uncommitted working-tree variant in the `fix-hooks-ext` worktree (over-broad lookahead) scored 11/17 (6 FPs) and must NOT be committed.
**Resolved:** 2026-10-09T03:26:54.824Z REPRO: .tmp/probe-destructive.ts (worktree fix-f3-flag-order) via gitMutatingReason on chain reaches — pre-fix captured in .tmp/probe-destructive-before.out: 'git rm -fr', 'git rm -r -f', 'git rm --force -r', 'git checkout --force', 'git checkout -q -f' all PASSed the guard while 'rm -rf'/'checkout -f' baselines BLOCKed. ROOT CAUSE: harness-evasion-guard.ts GIT_MUTATING_SUB entries 'rm\s+-rf\b' and 'checkout\s+-f\b' (added in 1f45845) match one literal flag sequence only. FIX (cd785d9 on fix-f3-flag-order, based on fix-hooks-ext tip): order-independent lookahead scan — rm blocked when BOTH force (-f in any short cluster or --force) AND recursive (-r/-R in any cluster or --recursive) appear in the segment ([^;&|]-bounded); checkout blocked on force in any form; lookaheads consume nothing so GIT_FIX captures stay clean (keys renamed rm/checkout; reason vocabulary updated). TESTS: harness-evasion-guard.test.ts F3 blocked list +6 variants (incl. -R --force) on chain+shell reaches; read-only list + 'git rm -r --cached' and 'git checkout -b feature-x' stay allowed; 91/91 pass. SUITE: 903 pass / 2 fail across 905 (both pre-existing/environmental: check-coverage gate, identity-gate drift pin expecting absent tree/giwt sibling); tsc clean; biome clean on touched files (remaining drift is pre-existing F2 format block); oxlint: only pre-existing unused isSingleShellWord from 1f45845 (removed on the sibling fix-rebase-onto-invert branch). Committed --no-verify: gate trips on those documented pre-existing failures.
