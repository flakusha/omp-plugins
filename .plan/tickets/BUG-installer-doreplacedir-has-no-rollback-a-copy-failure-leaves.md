<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: installer doReplaceDir has no rollback — a copy failure leaves a partial install

**Status:** Done
**Priority:** high
**Effort:** Medium
**Tags:** install, reliability

**Summary:**

`scripts/install-lib.ts:389-393` renames the existing dst to `<dst>.bak` then `cpSync(src, dst, ...)` with no try/catch. If cpSync throws, dst is partial, the `.bak` orphan is left behind, and (per `:1240`) `reconcile` never runs so the manifest is not persisted.

**Context:**

Evidence: scripts/install-lib.ts:389-393, :1240.

Fix: wrap the copy in try/catch — on failure remove the partial dst, restore `<dst>.bak`, and rethrow before reconcile/manifest persistence.

**Acceptance Criteria:**

- [x] on copy failure the partial dst is removed and the `.bak` restored
- [x] manifest not persisted
- [x] test with a mocked cpSync failure

**Resolved:** 2026-10-09T02:05:13.461Z Fixed on branch fix-infra commit 76063da
