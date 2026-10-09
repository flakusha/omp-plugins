<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: add a doc-vs-config drift check (roster pins, profile refs, setupVersion)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Tags:** check-gate, docs

**Summary:**

findings 10 and 13 show docs drifting from profiles/ and config.yml with nothing catching it.

**Context:**

Evidence: docs/MODEL-ROSTER.md:76 and PROFILE-LOADER-RESOLUTION.md:297,300 (see the two drift BUG tickets).

Design: a check (or test) that parses the two docs and diffs their model pins / profile paths / setupVersion against profiles/ and agent/config.yml.

**Acceptance Criteria:**

- [ ] a check (or test) parses docs/MODEL-ROSTER.md + PROFILE-LOADER-RESOLUTION.md and fails when model pins / profile paths / setupVersion disagree with profiles/ and agent/config.yml

