<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: check-shipment does not assert every extensions/*.ts file is listed in AGENT_PAYLOADS

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Tags:** check-gate, install

**Summary:**

`scripts/agent-payloads.ts:8-118` is a hand-maintained [srcRel,dstRel] list; `scripts/install-lib.ts:665-672` iterates it blindly, so a new source file that is never listed silently does not ship.

**Context:**

Evidence: scripts/agent-payloads.ts:8-118; scripts/install-lib.ts:665-672.

Fix: add a check-gate assertion comparing the on-disk `extensions/**/*.ts` set against AGENT_PAYLOADS in both directions (missing entries and stale entries).

**Acceptance Criteria:**

- [x] a check walks `plugins/oh-my-pi-integration/extensions/**/*.ts` and fails on any file missing from (or stale in) AGENT_PAYLOADS

**Resolved:** 2026-10-09T02:05:13.796Z Fixed on branch fix-infra commit 76063da
