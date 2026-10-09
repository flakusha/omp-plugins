<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: add --json output and --source/--priority filters to /find-work

**Status:** Done
**Priority:** low
**Effort:** Medium
**Tags:** find-work, feature

**Summary:**

`/find-work` renders only human-readable text (`extensions/commands/find-work/render.ts:67-102`); no machine-readable output or source/priority filtering.

**Context:**

Evidence: extensions/commands/find-work/render.ts:67-102.

Fix: serialize the ticket list to JSON behind `--json`; add repeatable `--source`/`--priority` filters applied before rendering; document both in the usage string.

**Acceptance Criteria:**

- [x] `--json` emits valid JSON with all ticket fields
- [x] `--source` and `--priority` filters work (repeatable)
- [x] flags documented

**Resolved:** 2026-10-09T03:30:58.613Z Implemented on feat-find-work-annotations (90957c0): repeatable --source KEY / --priority Pn filters validated against the spec vocabulary (FIND_WORK_SOURCE_KEYS / P0-P6), accumulating + deduped, applied in filterTickets at the head of the present pipeline before demote/cap/render; --json emits the roster via renderRosterJson and short-circuits ask dialogs, agent/orchestrate turns, list/table rendering, and the prose empty message (empty roster -> []). Flags documented in findWorkUsage + the command description; drift-guard + parse + filter + handler tests (find-work.test.ts 184 pass); gates clean (typecheck, biome, oxlint, size, shipment); full suite 904/906 with only the pre-existing identity-gate drift pin + check-coverage failures. Live probe: /find-work --json --source .plan emits the JSON roster on this repo.
