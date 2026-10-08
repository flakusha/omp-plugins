<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: footer truncation can silently drop blocker entries from the receipt

**Status:** Done
**Resolved:** 2026-10-07T22:07:00Z fix(receipt): 30-line budget enforced at combined-footer assembly with one shared TOML+giwt budget; blocker lines retained ahead of non-blockers; …(N more) marker counts dropped entries. Amended 2026-10-08: renderFooter reports its own drops to the join, so the marker counts entries cut by BOTH truncation layers; dropped nested markers fold into it, and section headers drop when no entry line of their section survives.
**Priority:** medium
**Effort:** Small
**Tags:** receipt

**Summary:**

`renderFooter` (`extensions/receipt/receipt-doc.ts:221-233`) caps the artifacts line against `RECEIPT_MAX_LINES` but emits **no cap on the job/issue lines themselves**, and `joinFooterLines` (`extensions/receipt/receipt.ts:124-127`) then hard-slices the combined footer to the first 30 lines. A blocker entry past line 30 is dropped from the turn's only copy of the ledger, with no indication that a blocker was cut.

Reproduced with a 40-job receipt whose `J-38` entry carries `# Blocker: upstream down`:

```
renderFooter lines: 41 (RECEIPT_MAX_LINES=30)
footer tail: ["job (in progress) J-37: work 37", "job (in progress) [blocker] J-38: work 38", "job (in progress) J-39: work 39"]
blocker survives the 30-line slice? false
```

`AGENTS.md:6` makes the blocker comment the documented way to surface a stall ("mark blockers with a `# Blocker` comment inside the entry"), and `renderEntry` already renders the `[blocker]` flag (`receipt-doc.ts:192`) — but nothing protects blocker lines from the cap. Note the footer the plugin actually emits in the field is the *giwt* section, which has its own separate cap at `giwt-bridge.ts:155` (12 entries + a `…(N more)` marker); this ticket is about the TOML side, whose truncation marker `…(truncated)` (`receipt.ts:126`) likewise does not say *what* was cut.

## This is not a display convenience — the drop is silent by construction

`renderFooter` (`receipt-doc.ts:221-233`) loops over EVERY surviving entry and pushes a line each, with no cap on entry lines. The only `RECEIPT_MAX_LINES` check in that function is the artifacts-line guard at `:229`, which drops the lowest-priority line first. So the renderer will happily emit an arbitrarily long footer; the sole thing bounding it is the caller's hard slice in `joinFooterLines` (`receipt.ts:125-126`): `lines.slice(0, RECEIPT_MAX_LINES).join("\n")`.

The budget is SHARED, not TOML-only: `joinFooterLines` is called on `combinedFooter = [...tomlFooter, ...giwtFooter]` (`receipt.ts:200-203`), so a TOML `blocker` line can be pushed past the cut by giwt activity lines that follow it. This ticket is therefore about the combined footer's 30-line cap, not only about the renderer.

The practical consequence for this ticket's severity: truncation is an emergent property of one slicing expression at the call site, not a designed limit inside the renderer. Nothing in `renderFooter` records that entries were omitted, and `…(truncated)` does not name them, so a `blocker` entry past the cut is invisible to the user with no in-band signal. A correct fix must make the drop a deliberate, countable decision at the point where the combined footer is assembled — bounding `renderFooter` to `RECEIPT_MAX_LINES` on its own is INSUFFICIENT, because it neither sees the giwt lines nor reserves budget for them.

**Context:**

The renderer's contract and the caller's contract disagree. `renderFooter` is written as "render the compact footer body lines for all surviving entries" — no bound — while `joinFooterLines` is written as "truncating with a marker when over the line cap" and slices blindly at line 30. `AGENTS.md:6` documents the `# Blocker` comment as the way to surface a stall, so a dropped blocker line removes the only signal the user is told to rely on.

Constraints: the footer is a per-turn user-facing artifact with a hard size budget, so removing the cap outright is not an option — the fix is making the cap visible and prioritized. The giwt ledger section already demonstrates the intended pattern: `giwt-bridge.ts:155` caps at 12 entries and appends a `…(N more)` marker.

Related but independent: `BUG-receipt-carry-silently-deletes-job-entries-whose-first-key-i` covers the same file path but a different defect (entries dropped from the document itself, not from its rendering). Do not conflate the two when fixing either.

**Acceptance Criteria:**

- [x] The 30-line budget is enforced where the combined footer is assembled (`receipt.ts:200-203`), so TOML entries and giwt lines share one accounted budget; bounding `renderFooter` alone is explicitly not sufficient
- [x] Entries flagged `blocker` are retained ahead of non-blocker entries when the cap must drop lines
- [x] The truncation marker states how many entries were dropped, following the existing `…(N more)` pattern at `giwt-bridge.ts:155`
- [x] Test pins a >30-job receipt with a blocker beyond line 30: the blocker line is present in the rendered footer
- [x] Test asserts `renderFooter`'s return length directly (not only via `joinFooterLines`), so a renderer regression is caught even when the caller still slices
- [x] Test covers the shared budget: enough TOML jobs PLUS enough giwt activity lines to exceed 30 combined, asserting a TOML blocker survives rather than being displaced by trailing giwt lines
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
