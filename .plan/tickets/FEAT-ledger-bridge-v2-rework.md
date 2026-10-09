<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# FEAT: ledger bridge v2 rework (local mirror + normalize-on-read)

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Tags:** ledger, receipt

**Summary:**

Evolve the local `LedgerRecord` mirror in `plugins/oh-my-pi-integration/extensions/receipt/giwt-bridge.ts` to read v2 records via normalize-on-read, without changing its public surface. Reader-first migration (Phase 0): the writer still emits v1, so output is unchanged for v1 input. Source of truth: `loop-lore/.tmp/ledger-redesign.md` §§2.2–2.5.

**Context:**

Reader-first migration (Phase 0): the writer still emits v1, so output is unchanged for v1 input. Source of truth: `loop-lore/.tmp/ledger-redesign.md` §§2.2–2.5.

- Extend the local `LedgerRecord` mirror (`giwt-bridge.ts:27-34`) with v2 fields (`agent/state/seq/error?`, no `repo` field — a single-repo reader has no use for it): `LEDGER_SCHEMA_VERSION = 2`, `LedgerState` (`"in-progress" | "finished" | "postponed"`), `LedgerReadState` (adds `"observed"` for v1 records), normalize-on-read (v2 → as-is; v1 → v2 with `state:"observed"`, `agent:pid:${pid}`, `seq:0`; anything else / missing `msg|ts` → skip).
- Replace the `v === 1` guard (`giwt-bridge.ts:74`) with normalize-on-read, so the reader accepts v1+v2; mixed files are valid, existing entries untouched.
- Widen `GiwtLedgerEntry.state` to `LedgerReadState` (v1 → `"observed"`, v2 → record state); add additive `agent?`, `error?` fields (`ts/cmd/branch/pid/summary` unchanged).
- `formatGiwtLedgerFooter` (`giwt-bridge.ts:99-109`) unchanged — footer output is a stable contract.
- `resolveGiwtLedgerPath` (`giwt-bridge.ts:115-121`) stays for its callers/tests.
- `receipt.ts:125` (`[...tomlFooter, ...giwtFooter]`) unchanged — TOML receipt and ledger stay independent sources concatenated only at render time.
- GL-NN newest-first mapping (`giwt-bridge.ts:83-86`) unchanged; missing/corrupt → `[]` contract unchanged. Non-test consumers (`receipt.ts:97`, `commands/receipt-cmd.ts:65`, `find-work/roster-external.ts:115`) only touch the preserved fields.
- Scope: single-repo — reads the own treeDir ledger only; no multi-tree feed; upstream filing already covered by `giwt ticket` (no `[ledger]` section in giwt settings per `giwt/src/utils/settings-schema.ts`).

**Acceptance Criteria:**

- [ ] `giwt-bridge.ts:27-34` local mirror extended with v2 fields (no `repo`); `readGiwtLedger` normalizes v1+v2 (replaces `giwt-bridge.ts:74` guard); GL-NN mapping (`giwt-bridge.ts:83-86`) preserved
- [ ] `GiwtLedgerEntry.state` widened to `LedgerReadState` + additive `agent?`/`error?`; `formatGiwtLedgerFooter` (`giwt-bridge.ts:99-109`) output unchanged; `resolveGiwtLedgerPath` (`giwt-bridge.ts:115-121`) intact; `receipt.ts:125` concat untouched
- [ ] Tests passing (`giwt-bridge.test.ts`: mixed v1+v2 → GL-NN with correct `state`, v2 `error` surfaces, footer unchanged for v1)


git issue: ceaee03
