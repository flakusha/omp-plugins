<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: add --json output and --source/--priority filters to /find-work

**Status:** In Progress
**Priority:** low
**Effort:** Medium
**Tags:** find-work, feature

**Summary:**

`/find-work` renders only human-readable text (`extensions/commands/find-work/render.ts:67-102`); no machine-readable output or source/priority filtering.

**Context:**

Evidence: extensions/commands/find-work/render.ts:67-102.

Fix: serialize the ticket list to JSON behind `--json`; add repeatable `--source`/`--priority` filters applied before rendering; document both in the usage string.

**Acceptance Criteria:**

- [ ] `--json` emits valid JSON with all ticket fields
- [ ] `--source` and `--priority` filters work (repeatable)
- [ ] flags documented

