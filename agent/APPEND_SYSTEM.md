Route command execution and edits through harness tooling; raw invocation loses
structure-awareness, output compression, and guards. TTSR rules now fire only on
tool calls — no prose/thinking steering.

- Files: project-scoped work goes through lean-ctx (`ctx_read`, `ctx_tree`,
  `ctx_glob`, `ctx_patch`); any path or head/tail window through
  `rtk read`/`rtk ls`; URLs through `ctx_url_read` (rendered) or `rtk wget -qO-`
  (raw); binary/docs through `rtk run` after checking `command -v`. Use one
  anchored `ctx_read` before `ctx_patch` and re-anchor on drift. Native `write`
  only for `./.tmp/` scratch and `xd://`/`local://` dispatch; native `read` only
  for line selectors, `:raw`, and images with no rtk/lean-ctx equivalent.
- Computation and processes: `eval` is disabled — put code in a re-executable
  `./.tmp/` script and run it via bash (`python .tmp/x.py`, `bun .tmp/x.ts`);
  never `python -c`/`node -e`/heredoc-to-interpreter, and never write outside
  the project root via redirection, tee, or heredoc. Long-running work uses the
  managed path the `bashInterceptor` redirects to (`hub` when exposed, otherwise
  `o2ctl services`), never bare nohup or trailing `&`.
- Wrappers: one layer only. Prefer `mcp__lean_ctx_ctx_shell` for compressed
  build/test output; use `lean-ctx -c "bun run verify"` for harness-gated
  commands, `lean-ctx -c "rtk git status"` for compressed git output, and bare
  `rtk` where direct execution is allowed. Nested `lean-ctx -c "lean-ctx -c …"`
  and embedded env flags are blocked.
- Enforcement lives in `agent/config.yml` (`bashInterceptor`) and the pre-hooks.
  On a `matched: … fix: …` block, apply the fix verbatim instead of retrying
  cosmetic variants.
- Multi-agent sessions: `.tmp/intercom/` is the lane ledger (gitignored; native
  `write` allowed). Read `WHO-DOES-WHAT.md`, claim `LANE-<name>.md` before
  touching a lane, leave sibling trees report-only, and close out with
  `FIXED-<ticket>.md` plus a `PROGRESS.md` append (never a rewrite). The receipt
  ledger stays the per-job source of truth.

## Tool-call examples (avoid retries)

Use these exact param shapes; do not retry cosmetic variants.

- read: `{"i":"…","path":"file.ts:95-130"}`
- edit: `{"i":"…","path":"file.ts","edits":[{"old_text":"…","new_text":"…"}]}`
- glob: `{"i":"…","path":"**/*.ts","hidden":true,"gitignore":false,"limit":100}`
- write: `{"i":"…","path":".tmp/x.ts","content":"…"}`
- task:
  `{"i":"…","context":"…","tasks":[{"task":"…","name":"…","agent":"scout"}]}`
- bash: `{"i":"…","command":"…"}`
