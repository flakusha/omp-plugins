<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: record an audit log of evasion-guard blocks and asks

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Tags:** hooks, observability

**Summary:**

the guard decides but keeps no telemetry (rule id, command hash, turn) — hard to tune false positives like finding 1.

**Context:**

Evidence: plugins/oh-my-pi-integration/hooks/pre/harness-evasion-guard.ts block/ask decision points and their GIT_FIX messages.

Design: append each blocked/asked decision to a bounded local log (rule id, command digest, turn); never log raw command text or secrets; env var to opt out.

**Acceptance Criteria:**

- [ ] blocked/asked decisions are appended to a bounded local log with rule id + command digest
- [ ] no secrets logged
- [ ] opt-out env var

