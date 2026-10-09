<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: MODEL-ROSTER.md minimax sonic pin is stale

**Status:** Done
**Priority:** high
**Effort:** Small
**Tags:** docs, drift

**Summary:**

`docs/MODEL-ROSTER.md:76` says minimax sonic = `minimax-code/MiniMax-M2.5-lightning:low`; `profiles/minimax/agent/config.fragment.yml:31` pins `minimax-code/MiniMax-M2.7-highspeed:low`.

**Context:**

Evidence: docs/MODEL-ROSTER.md:76; profiles/minimax/agent/config.fragment.yml:31.

Fix: update the doc row to the fragment's pin, and back it with a check/test so drift is caught.

**Acceptance Criteria:**

- [x] doc matches the fragment
- [x] a check/test asserts doc pins match fragments

**Resolved:** 2026-10-09T02:05:13.630Z Fixed on branch fix-infra commit 76063da
