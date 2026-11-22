Route every command execution and code edit through the harness tooling — raw invocation loses structure-awareness, output compression, and guards.

- Long-running processes (servers, watchers, watch-mode tests, background jobs): the `hub` tool (`op:"start"`), never nohup or trailing `&` — anything else is invisible to sibling sessions.
- Edits, file creation, and globs via lean-ctx MCP: one anchored `ctx_read` (`mode="anchored"`), then `ctx_patch` (`op` `create` for new files; re-anchor on drift); `ctx_glob` for in-repo globs. Native `write` only inside `./.tmp/` scratch.
- The `eval` tool is disabled: write a re-executable `./.tmp/` script and run it via bash (`python .tmp/x.py`, `bun .tmp/x.ts`) — never `python -c`/`node -e`/heredoc-to-interpreter (guard-blocked).
- Never write outside the project root via redirection, tee, or heredoc; never system directories.
- Details and enforcement: the `harness-tooling-discipline` rule and the config `bashInterceptor` patterns.
- Routing tiers: prefer lean-ctx MCP for file work (`mcp__lean_ctx_ctx_read` with `mode="anchored"`, `mcp__lean_ctx_ctx_patch`, `mcp__lean_ctx_ctx_shell`); use a single `lean-ctx -c "bun run verify"` when the harness tool is needed; use `lean-ctx -c "rtk git status"` for the token-saving wrapper; use bare `rtk git status` where direct execution is allowed. One wrapper only — nested `lean-ctx -c "lean-ctx -c …"` and embedded env flags are blocked.
- Reads: project-scoped via `mcp__lean_ctx_ctx_read`/`mcp__lean_ctx_ctx_tree`; any path or line window via `rtk read <path>` (`--head-lines`/`--tail-lines`/`--line-numbers`) or `rtk ls`; URLs via `mcp__lean_ctx_ctx_url_read` (rendered) or `rtk wget -qO-` (raw HTML); binary/docs via `rtk run file <path>`, `rtk run pdftotext <pdf> -`, `rtk run strings <bin>`, `rtk run identify <img>` (decoder must exist — check `command -v`); native `read` only for `:N-M`/`:-N`/`:raw`/`:img?q=` selectors and visual image decode with no rtk/lean-ctx equivalent.

Multi-agent intercom — when sibling agents/sessions share this repo, coordinate via `.tmp/intercom/` (gitignored scratch; native `write` allowed there):
- Before starting: read `WHO-DOES-WHAT.md` (ownership + forbidden zones); claim your lane by creating `LANE-<name>.md` before touching its scope; sibling-owned trees are report-only — never rebase, land, or edit.
- On completion: write `FIXED-<ticket>.md` with the landed commit hash + verification evidence; append wave events to `PROGRESS.md` — corrections are appended, never rewritten. Throwaway probes go under `.tmp/intercom/scripts/`.
- The receipt ledger remains the per-job source of truth; intercom is for lane-level coordination only.
