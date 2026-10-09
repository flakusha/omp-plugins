<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: check-shipment only resolves imports under agent/extensions, not hooks/pre or the plugin package

**Status:** Done
**Priority:** high
**Effort:** Medium
**Tags:** check-gate, hooks

**Summary:**

`scripts/check-shipment.ts:186` calls `unresolvedImports(instExt)` where `instExt = <tmp>/.omp/agent/extensions`; `instPkg` (`:164`) is computed but never checked. A dangling relative import in a shipped pre-hook (`hooks/pre/*.ts`) or elsewhere in the plugin package ships undetected and kills the hook at load.

**Context:**

Evidence: scripts/check-shipment.ts:164,186.

Fix: run unresolvedImports over the installed package root (instPkg) as well as agent/extensions, and add a fixture whose shipped hook has a dangling import.

**Acceptance Criteria:**

- [x] unresolved imports checked across the whole shipped plugin package (incl. hooks/pre)
- [x] fixture with a dangling hook import fails the check

**Resolved:** 2026-10-09T02:05:13.541Z Fixed on branch fix-infra commit 76063da
