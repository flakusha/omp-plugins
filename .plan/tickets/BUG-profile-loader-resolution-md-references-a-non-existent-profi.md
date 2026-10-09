<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: PROFILE-LOADER-RESOLUTION.md references a non-existent profile and stale setupVersion

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** docs, drift

**Summary:**

`PROFILE-LOADER-RESOLUTION.md` references a non-existent `bytedance` profile; setupVersion drift.

**Context:**

glm ref (:300) and setupVersion: 2 (agent/config.yml:2) verified fixed 2026-10-09. Reopened same day: bytedance still referenced at :59, :276-277, :392, :428, :443; profiles/ ships only glm+minimax in repo and live ~/.omp/profiles. Evidence comment on issue 89a97e0.

**Acceptance Criteria:**

- [x] doc references the current setupVersion
- [x] doc references only existing profiles

**Resolved:** 2026-10-09 registry-driven close: git issue 89a97e0 (registry tip: e94ddf4 Konstantin Fedotov Close issue)
