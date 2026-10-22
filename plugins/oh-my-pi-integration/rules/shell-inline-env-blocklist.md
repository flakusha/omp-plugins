---
name: shell-inline-env-blocklist
description: "When the harness blocks an inline `KEY=value cmd` form (esp. GIT_EDITOR, GIT_SSH, PATH, LD_PRELOAD): the block is upstream policy; route through the tool's `env:` parameter or a re-executable script; do not retry inline forms or chain-prefix to evade"
condition: ["^\\s*(GIT_EDITOR|GIT_SSH|GIT_ASKPASS|GIT_EXTERNAL_DIFF|GIT_SSH_COMMAND|LD_PRELOAD|DYLD_INSERT_LIBRARIES|SSH_ASKPASS|PATH)\\s*=|env[^\\n]{0,40}override"]
scope: ["tool:bash", "tool:mcp__lean_ctx_ctx_shell", "tool:mcp__lean_ctx_ctx_execute"]
---

The bash/ctx_shell tool refuses inline `KEY=value cmd` for variables that can redirect which binary runs or rewrite commit identity. Blocked (verified): `PATH` (shadows binaries), `GIT_EDITOR`/`GIT_EXTERNAL_DIFF` (intercept git editor/diff), `GIT_ASKPASS`/`SSH_ASKPASS`/`GIT_SSH`/`GIT_SSH_COMMAND` (intercept credential/ssh prompting; can steal creds), `LD_PRELOAD`/`DYLD_INSERT_LIBRARIES` (library injection), and on a git reach the commit-identity family: `GIT_AUTHOR_*`/`GIT_COMMITTER_*` (incl. through `export` — an export persists into the session shell and poisons every later commit), `EMAIL`, `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_<n>`/`GIT_CONFIG_VALUE_<n>`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM`. Fires on read and write paths — even `GIT_EDITOR=true git log` is refused. The MCP `ctx_shell`/`ctx_execute` tools are checked too (command text and `env:` parameter) — routing an override through them is the same violation. **Deliberate upstream policy** (see `harness-tooling-discipline`).

SANCTIONED:
- Persist: needs the user (ask) — persistent `git config` writes are prohibited for all agents and subagents (see `git-config-blocklist`); one-shot `git -c` below covers the runtime need.
- One-shot via git's flag: `git -c core.editor=true …` — git's own flag, allowed, not inline env.
- One-shot via env: the tool's `env: {"KEY": "value"}` parameter, not inline.
- Complex sequence: re-executable `./.tmp/<name>.{sh,js,py}` invoked via `env:`.

NEVER EVADE (all still fire): other inline shapes (`env KEY=val cmd`, `KEY=val bash -c '…'` — by-name, not by-form); chain-prefix (`cd /tmp && GIT_EDITOR=true git …`); `command`/`builtin`/`/usr/bin/git` forms (see `harness-evasion-guard`); asking the user to run it (bypasses policy, trains the wrong reflex).

VERIFY BEFORE ROUTING: if the block seems wrong, reproduce locally (`git -c core.editor=true commit --allow-empty -m test` confirmed working). Narrow block: only inline overrides of the listed names.

SCOPE: tool-surface only (`tool:bash` + the lean-ctx MCP shells) — this rule's condition is evaluated on command text, never on agent prose or thinking, so stating a blocked `KEY=value` form in a report is not a violation.
