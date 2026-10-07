<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: receipt carry silently deletes job entries whose first key is quoted or dotted

**Status:** Done
**Resolved:** 2026-10-07T22:55:00Z fix(receipt): quoted/dotted id keys parse (KEY_RE segments); choreFor prunes only genuinely-empty blocks; entryCount-based no-churn guard; bogus future done_at re-stamped in place
**Priority:** high
**Effort:** Small
**Tags:** receipt, ledger

**Summary:**

The line-oriented key regex `KEY_RE` (`extensions/receipt/receipt-doc.ts:59`) only matches bare TOML keys — `/^\s*([A-Za-z0-9_-]+)\s*=\s*(.*?)\s*/$/`. A `[[job]]`/`[[issue]]` entry whose id key is a valid TOML *quoted* key (`"F-02" = "..."`) or *dotted* key (`feat.login = "..."`) therefore leaves `entry.firstKey === undefined`, so `choreFor` (`extensions/receipt/receipt-carry.ts:48`) returns `"prune"` and `applyChores` (`:110-111`) splices the whole block out of `.omp/receipt.toml`.

Reproduction (carry() on the text below drops the entry from BOTH the file and the footer):

```
[[job]]
  "F-02" = "quoted simple"

[[job]]
  F-01 = "real job"
```

IN  : [[job]] / "F-02" = "quoted simple" / [[job]] / F-01 = "real job"
OUT : [carriage] n = 1 / [[job]] F-01 = "real job"      <-- "F-02" block gone
FOOTER: [receipt n=1], job (in progress) F-01: real job

This directly contradicts the documented fail-open contract in `AGENTS.md:8` and `extensions/receipt/receipt.ts:25-26` ("a malformed ledger means no footer and no write"): the parser tolerates the input, so `carry()` never throws, the `catch` at `receipt.ts:106-110` is unreachable for this class of input, and the plugin instead rewrites the user's ledger with their entry deleted.

Note `parseReceipt` is documented as "Malformed input is tolerated" (`receipt-doc.ts:129`) and never throws, so the fail-open catch cannot protect the document — the write path itself must not treat an unrecognized entry as prunable.

## Second, independent failure mode: the corruption is not always observable

`receipt.ts:113` — `if (result.footer.length <= 1) return [];` — is a no-carry guard that runs after the document has already been mutated in memory. A receipt whose entries are ALL unrecognized-key produces an empty footer (every entry was "pruned"), so the guard returns early and `atomicWrite` at `:115` is never reached. Those entries then survive on disk while vanishing entirely from the footer the user sees.

Consequence: line 13's corruption is not the only damage, and the absence of visible footer loss is NOT evidence that no entry was dropped. A fix verified only through the rendered footer can pass while `splice` still deletes user data.

## Minor robustness gap (not data loss): negative `done_at` delta

`receipt-carry.ts:48-51`:

```
48:  if (entry.firstKey === undefined) return "prune"; // empty block
49:  if (entry.table !== "job" || !isFinished(entry)) return "keep";
50:  if (entry.doneAt === undefined) return "stamp";
51:  return n - entry.doneAt >= keep ? "prune" : "keep";
```

A hand-written `done_at` LARGER than the current carriage `n` makes `n - doneAt` negative, which is `< keep`, so line 51 returns `"keep"` — the entry is KEPT, not pruned. Verified against the source above; this is a minor robustness gap only, because a future `n` increment eventually exceeds the bogus value and the entry is then pruned on schedule. It MUST NOT be filed as data loss.

**Context:**

`receipt-doc.ts:59` parses entries line-by-line with a bare-key regex, and `choreFor` (`receipt-carry.ts:48`) treats "no key parsed" as "empty block" — the intent (see the `// empty block` comment) was genuinely-empty entries, not entries whose key syntax the parser does not understand. Because `parseReceipt` is documented to tolerate malformed input and never throws, the fail-open `catch` at `receipt.ts:106-110` cannot protect the document: the only correct fix is for the write path to stop treating an unrecognized entry as prunable.

Two constraints bound the fix. First, `receipt.ts:113` short-circuits before the write, so a footer-only fix would leave the `splice` deletion in place and hide it. Second, the truncation ticket (footer-truncation-can-silently-drop-blocker-entries) covers a different defect on the same path — `renderFooter` emits unbounded entry lines and only `joinFooterLines` slices them — and the two should be fixed and reviewed independently.

Alternatives considered: throwing from `parseReceipt` on an unrecognized key (rejected — it contradicts the documented tolerance contract and would turn a cosmetic key form into a hard failure); widening `KEY_RE` alone (insufficient — `choreFor` would still prune any future syntax the parser misses).

**Acceptance Criteria:**

- [x] `KEY_RE` (or the entry-id extraction) accepts quoted TOML keys and dotted keys, so `firstKey` is populated for them
- [x] `choreFor` prunes ONLY entries that are genuinely empty (no key line at all), never entries whose key line was merely unrecognized
- [x] `receipt.ts:113`'s `footer.length <= 1` early return no longer masks a pruned entry: a receipt consisting solely of unrecognized-key entries is either preserved and shown, or the guard is bypassed so the outcome is observable
- [x] An entry carrying a `# Blocker` comment but an unrecognized key line is preserved, not pruned
- [x] Test pins carry() over a receipt.toml containing a quoted-key and a dotted-key entry: both survive in the file AND appear in the footer (assert on the file text, not the footer alone)
- [x] Test pins a receipt whose entries are all unrecognized-key: the on-disk text is compared to assert no block was removed
- [x] A `done_at` greater than the current `n` is treated as malformed input (clamped/stamped) rather than silently kept forever; negative-delta entries are never pruned early
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
