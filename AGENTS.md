# Global Agent Instructions (oh-my-pi / omp)

The oh-my-pi-integration plugin carries `<project>/.omp/receipt.toml` into every turn as an invisible footer message — a cross-turn job ledger, so work state survives without re-derivation.

- Keep entries terse; the first key of each `[[job]]`/`[[issue]]` is its id.
- `state` is `finished` (set the moment a job completes), `in progress` (default), or `postponed`; mark blockers with a `# Blocker` comment inside the entry (blocker entries are retained ahead of others when the footer's 30-line cap drops lines).
- Add new `[[job]]`/`[[issue]]` entries as work emerges.
- Plugin chores each carry: bumps `n`, stamps finished jobs with `done_at`, drops finished jobs after 3 receipts, prunes only genuinely empty entries (entries with unrecognized key syntax are preserved, never deleted). Fail-open — a malformed ledger means no footer and no write. Opt out per session with `PI_RECEIPT_DISABLE=1`.

## Concise reporting

- Report with flat or hierarchical lists, tables, and mermaid diagrams; keep prose minimal.
- One fact per line; prefer structure over paragraphs.
